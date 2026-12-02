//! Linked queries: one SQL query across several databases.
//!
//! Each *source* (a connection, under an alias) is a DataFusion catalog, so
//! its tables are `alias.schema.table`. A table is read by a *scan*: a
//! `SELECT` of the columns the query needs, with the conditions that can be
//! pushed down, written by qs-sql and checked by its gate before it runs on
//! a read-only connection of the source's own. Joins, aggregates and sorts
//! across sources run here.
//!
//! Rows arrive from the drivers as rendered text with a [`TypeTag`]; they
//! become Arrow arrays of the matching type, and results go back out the
//! same way, so everything above sees ordinary rows.

use std::collections::HashMap;
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use datafusion::arrow::array::{ArrayRef, RecordBatch, RecordBatchOptions, StringBuilder};
use datafusion::arrow::compute::{CastOptions, cast_with_options};
use datafusion::arrow::datatypes::{DataType, Field, Schema, SchemaRef, TimeUnit};
use datafusion::arrow::util::display::{ArrayFormatter, FormatOptions};
use datafusion::catalog::{CatalogProvider, SchemaProvider, Session, TableProvider};
use datafusion::common::{DataFusionError, ScalarValue};
use datafusion::datasource::TableType;
use datafusion::execution::TaskContext;
use datafusion::execution::context::SQLOptions;
use datafusion::logical_expr::{BinaryExpr, Expr, Operator, TableProviderFilterPushDown};
use datafusion::physical_plan::stream::RecordBatchStreamAdapter;
use datafusion::physical_plan::streaming::{PartitionStream, StreamingTableExec};
use datafusion::physical_plan::{ExecutionPlan, SendableRecordBatchStream};
use datafusion::prelude::{SessionConfig, SessionContext};
use futures::StreamExt;
use qs_core::{Column, ConnectionConfig, Engine, Error, Result, TypeTag};
use qs_drivers::{
    CancellationToken, Connection, ExecuteOptions, ResultSink, RowView, Span, StatementOutcome,
};
use qs_sql::Dialect;
use qs_sql::edit::{Cell, TableName};
use qs_sql::scan::{CompareOp, Predicate, Scan, check_scan, generate_scan};

/// Rows per Arrow batch read from a source.
const BATCH_ROWS: usize = 4096;

/// One database a linked query reads, under the name the query uses for it.
#[derive(Debug, Clone)]
pub struct Source {
    /// The catalog name in the query: `alias.schema.table`.
    pub alias: String,
    /// How to connect. Every connection made from it is read-only.
    pub config: ConnectionConfig,
}

/// What one run read from one source.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SourceRead {
    /// The source's alias.
    pub alias: String,
    /// Rows read.
    pub rows: u64,
    /// The scans sent, in order.
    pub statements: Vec<String>,
}

/// A source's read-only connections, opened as scans need them.
struct Pool {
    source: Source,
    engine: Engine,
    idle: Mutex<Vec<Connection>>,
    rows: AtomicU64,
    /// Every scan planned this run, in order, for EXPLAIN and the run's
    /// summary.
    sent: Mutex<Vec<String>>,
}

impl fmt::Debug for Pool {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Pool")
            .field("alias", &self.source.alias)
            .finish()
    }
}

impl Pool {
    fn idle(&self) -> std::sync::MutexGuard<'_, Vec<Connection>> {
        self.idle.lock().unwrap_or_else(|p| p.into_inner())
    }

    async fn take(&self) -> Result<Connection> {
        if let Some(connection) = self.idle().pop() {
            return Ok(connection);
        }
        let mut config = self.source.config.clone();
        config.read_only = true;
        Connection::connect(&config).await
    }

    fn give_back(&self, connection: Connection) {
        self.idle().push(connection);
    }

    fn dialect(&self) -> Dialect {
        dialect(self.engine)
    }
}

fn dialect(engine: Engine) -> Dialect {
    Dialect::for_engine(engine)
}

/// Several sources, ready for queries.
pub struct Federation {
    context: SessionContext,
    pools: Vec<Arc<Pool>>,
    /// One run at a time, so each run's [`SourceRead`]s are its own.
    running: tokio::sync::Mutex<()>,
}

impl Federation {
    /// Connects to every source and reads its schemas and tables.
    pub async fn open(sources: Vec<Source>) -> Result<Federation> {
        let config = SessionConfig::new()
            .with_information_schema(true)
            .with_default_catalog_and_schema("quicksilver", "public")
            .with_create_default_catalog_and_schema(false);
        let context = SessionContext::new_with_config(config);
        let mut pools = Vec::new();
        for source in sources {
            if source.alias.is_empty() {
                return Err(Error::config("every source needs a name"));
            }
            let mut config = source.config.clone();
            config.read_only = true;
            let connection = Connection::connect(&config).await?;
            let engine = connection.engine();
            let mut schemas = HashMap::new();
            for schema in connection.schemas().await? {
                let tables = connection
                    .objects(&schema)
                    .await?
                    .into_iter()
                    .filter(|o| {
                        use qs_drivers::ObjectKind::*;
                        matches!(o.kind, Table | View | MaterializedView | ForeignTable)
                    })
                    .map(|o| o.name)
                    .collect::<Vec<_>>();
                schemas.insert(schema, tables);
            }
            let pool = Arc::new(Pool {
                source: source.clone(),
                engine,
                idle: Mutex::new(vec![connection]),
                rows: AtomicU64::new(0),
                sent: Mutex::new(Vec::new()),
            });
            let catalog = Arc::new(SourceCatalog {
                schemas: schemas
                    .into_iter()
                    .map(|(name, tables)| {
                        let schema = Arc::new(SourceSchema {
                            pool: pool.clone(),
                            name: name.clone(),
                            tables,
                        });
                        (name, schema)
                    })
                    .collect(),
            });
            if context
                .register_catalog(source.alias.clone(), catalog)
                .is_some()
            {
                return Err(Error::config(format!(
                    "two sources are named {}",
                    source.alias
                )));
            }
            pools.push(pool);
        }
        Ok(Federation {
            context,
            pools,
            running: tokio::sync::Mutex::new(()),
        })
    }

    /// Runs one query, streaming its result into `sink` as statement 0, and
    /// says what it read from each source. Rows past `options.row_cap` are
    /// not read: the result says it was capped, and the sources' reads stop.
    pub async fn run(
        &self,
        sql: &str,
        options: ExecuteOptions,
        sink: &mut dyn ResultSink,
        cancel: &CancellationToken,
    ) -> Result<Vec<SourceRead>> {
        let _running = self.running.lock().await;
        self.forget_reads();
        self.stream(sql, options, sink, cancel).await?;
        Ok(self.reads())
    }

    fn forget_reads(&self) {
        for pool in &self.pools {
            pool.rows.store(0, Ordering::Relaxed);
            pool.sent.lock().unwrap_or_else(|e| e.into_inner()).clear();
        }
    }

    async fn stream(
        &self,
        sql: &str,
        execute: ExecuteOptions,
        sink: &mut dyn ResultSink,
        cancel: &CancellationToken,
    ) -> Result<()> {
        sink.statement_started(
            0,
            Span {
                start: 0,
                end: sql.len(),
            },
        );
        let started = std::time::Instant::now();
        let frame = tokio::select! {
            frame = self.context.sql_with_options(sql, read_only()) => frame.map_err(query_error)?,
            () = cancel.cancelled() => return Err(Error::Cancelled),
        };
        let schema = frame.schema().as_arrow().clone();
        sink.columns(schema.fields().iter().map(|f| column_of(f)).collect());
        let mut stream = frame.execute_stream().await.map_err(query_error)?;
        // Dates and times read as the servers write them.
        let options = FormatOptions::new()
            .with_null("")
            .with_date_format(Some("%Y-%m-%d"))
            .with_timestamp_format(Some("%Y-%m-%d %H:%M:%S%.f"))
            .with_timestamp_tz_format(Some("%Y-%m-%d %H:%M:%S%.f%:z"));
        let mut rows = 0u64;
        let mut capped = false;
        'batches: loop {
            let batch = tokio::select! {
                batch = stream.next() => batch,
                () = cancel.cancelled() => return Err(Error::Cancelled),
            };
            let Some(batch) = batch else { break };
            let batch = batch.map_err(query_error)?;
            let formatters = batch
                .columns()
                .iter()
                .map(|a| ArrayFormatter::try_new(a.as_ref(), &options))
                .collect::<std::result::Result<Vec<_>, _>>()
                .map_err(|e| Error::query(e.to_string()))?;
            let mut row = TextRow::default();
            for index in 0..batch.num_rows() {
                if execute.row_cap.is_some_and(|cap| rows >= cap) {
                    // Dropping the stream stops every source's read.
                    capped = true;
                    break 'batches;
                }
                row.cells.clear();
                for (formatter, array) in formatters.iter().zip(batch.columns()) {
                    row.cells.push(if array.is_null(index) {
                        None
                    } else {
                        Some(formatter.value(index).to_string())
                    });
                }
                sink.row(&row);
                rows += 1;
            }
        }
        sink.statement_finished(StatementOutcome {
            rows_affected: None,
            rows_returned: rows,
            capped,
            elapsed: started.elapsed(),
        });
        Ok(())
    }

    /// The plan for `sql` without running it: the query engine's physical
    /// plan as text, and the statements each source would be sent.
    pub async fn explain(&self, sql: &str) -> Result<(String, Vec<SourceRead>)> {
        let _running = self.running.lock().await;
        self.forget_reads();
        let frame = self
            .context
            .sql_with_options(&format!("EXPLAIN {sql}"), read_only())
            .await
            .map_err(query_error)?;
        let batches = frame.collect().await.map_err(query_error)?;
        let mut plan = String::new();
        for batch in &batches {
            let (Some(kinds), Some(plans)) = (
                batch.column_by_name("plan_type"),
                batch.column_by_name("plan"),
            ) else {
                continue;
            };
            let options = FormatOptions::new();
            let kinds = ArrayFormatter::try_new(kinds.as_ref(), &options)
                .map_err(|e| Error::query(e.to_string()))?;
            let plans = ArrayFormatter::try_new(plans.as_ref(), &options)
                .map_err(|e| Error::query(e.to_string()))?;
            for row in 0..batch.num_rows() {
                if kinds.value(row).to_string() == "physical_plan" {
                    plan.push_str(&plans.value(row).to_string());
                }
            }
        }
        Ok((plan, self.reads()))
    }

    fn reads(&self) -> Vec<SourceRead> {
        self.pools
            .iter()
            .map(|p| SourceRead {
                alias: p.source.alias.clone(),
                rows: p.rows.load(Ordering::Relaxed),
                statements: p.sent.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            })
            .collect()
    }
}

/// Linked queries only read: no tables or views made here, no changes
/// sent anywhere, no settings changed.
fn read_only() -> SQLOptions {
    SQLOptions::new()
        .with_allow_ddl(false)
        .with_allow_dml(false)
        .with_allow_statements(false)
}

fn query_error(error: DataFusionError) -> Error {
    match error {
        DataFusionError::External(inner) => match inner.downcast::<Error>() {
            Ok(ours) => *ours,
            Err(other) => Error::query(other.to_string()),
        },
        DataFusionError::Context(_, inner) => query_error(*inner),
        other => Error::query(other.message().to_string()),
    }
}

#[derive(Default)]
struct TextRow {
    cells: Vec<Option<String>>,
}

impl RowView for TextRow {
    fn len(&self) -> usize {
        self.cells.len()
    }
    fn get(&self, index: usize) -> Option<&str> {
        self.cells.get(index).and_then(|c| c.as_deref())
    }
}

/// The Arrow type a source column becomes.
fn arrow_type(column: &Column) -> DataType {
    match column.type_tag {
        TypeTag::Bool => DataType::Boolean,
        TypeTag::Integer => DataType::Int64,
        TypeTag::Float => DataType::Float64,
        TypeTag::Decimal => match decimal_scale(&column.db_type) {
            Some(scale) => DataType::Decimal128(38, scale),
            None => DataType::Float64,
        },
        TypeTag::Date => DataType::Date32,
        TypeTag::Timestamp => DataType::Timestamp(TimeUnit::Microsecond, None),
        TypeTag::TimestampTz => DataType::Timestamp(TimeUnit::Microsecond, Some("+00:00".into())),
        _ => DataType::Utf8,
    }
}

/// The scale of `numeric(p, s)` / `DECIMAL(p,s)`, if it is spelled out.
fn decimal_scale(db_type: &str) -> Option<i8> {
    let inside = db_type.split_once('(')?.1.split_once(')')?.0;
    let (_, scale) = inside.split_once(',')?;
    scale.trim().parse().ok().filter(|s| (0..=38).contains(s))
}

/// The column a result field is shown as.
fn column_of(field: &Field) -> Column {
    let type_tag = match field.data_type() {
        DataType::Boolean => TypeTag::Bool,
        DataType::Int8
        | DataType::Int16
        | DataType::Int32
        | DataType::Int64
        | DataType::UInt8
        | DataType::UInt16
        | DataType::UInt32
        | DataType::UInt64 => TypeTag::Integer,
        DataType::Float16 | DataType::Float32 | DataType::Float64 => TypeTag::Float,
        DataType::Decimal32(..)
        | DataType::Decimal64(..)
        | DataType::Decimal128(..)
        | DataType::Decimal256(..) => TypeTag::Decimal,
        DataType::Date32 | DataType::Date64 => TypeTag::Date,
        DataType::Timestamp(_, None) => TypeTag::Timestamp,
        DataType::Timestamp(_, Some(_)) => TypeTag::TimestampTz,
        DataType::Time32(_) | DataType::Time64(_) => TypeTag::Time,
        DataType::Interval(_) | DataType::Duration(_) => TypeTag::Interval,
        DataType::Binary | DataType::LargeBinary | DataType::BinaryView => TypeTag::Bytes,
        DataType::Utf8 | DataType::LargeUtf8 | DataType::Utf8View => TypeTag::Text,
        DataType::List(_) | DataType::LargeList(_) => TypeTag::Array,
        _ => TypeTag::Other,
    };
    Column {
        name: field.name().clone(),
        type_tag,
        db_type: field.data_type().to_string(),
        source: None,
    }
}

#[derive(Debug)]
struct SourceCatalog {
    schemas: HashMap<String, Arc<SourceSchema>>,
}

impl CatalogProvider for SourceCatalog {
    fn schema_names(&self) -> Vec<String> {
        self.schemas.keys().cloned().collect()
    }

    fn schema(&self, name: &str) -> Option<Arc<dyn SchemaProvider>> {
        self.schemas
            .get(name)
            .map(|s| s.clone() as Arc<dyn SchemaProvider>)
    }
}

#[derive(Debug)]
struct SourceSchema {
    pool: Arc<Pool>,
    name: String,
    tables: Vec<String>,
}

#[async_trait]
impl SchemaProvider for SourceSchema {
    fn table_names(&self) -> Vec<String> {
        self.tables.clone()
    }

    async fn table(
        &self,
        name: &str,
    ) -> std::result::Result<Option<Arc<dyn TableProvider>>, DataFusionError> {
        if !self.table_exist(name) {
            return Ok(None);
        }
        let table = TableName {
            schema: Some(self.name.clone()),
            name: name.to_owned(),
        };
        let connection = self.pool.take().await.map_err(external)?;
        // A connection that failed is dropped rather than pooled.
        let columns = describe(&connection, &table, self.pool.dialect())
            .await
            .map_err(external)?;
        self.pool.give_back(connection);
        let schema = Arc::new(Schema::new(
            columns
                .iter()
                .map(|c| Field::new(&c.name, arrow_type(c), true))
                .collect::<Vec<_>>(),
        ));
        Ok(Some(Arc::new(SourceTable {
            pool: self.pool.clone(),
            table,
            columns,
            schema,
        })))
    }

    fn table_exist(&self, name: &str) -> bool {
        self.tables.iter().any(|t| t == name)
    }
}

fn external(error: Error) -> DataFusionError {
    DataFusionError::External(Box::new(error))
}

/// A table's columns, from an empty scan of every column.
async fn describe(
    connection: &Connection,
    table: &TableName,
    dialect: Dialect,
) -> Result<Vec<Column>> {
    let catalog = connection
        .columns(table.schema.as_deref().unwrap_or("main"), &table.name)
        .await?;
    let names: Vec<String> = catalog.iter().map(|c| c.name.clone()).collect();
    let scan = Scan {
        table: table.clone(),
        columns: names.clone(),
        filters: Vec::new(),
        limit: Some(0),
    };
    let sql = generate_scan(&scan, dialect);
    check_scan(&sql, dialect, table, &names).map_err(|r| Error::query(r.0))?;
    let mut sink = Collect::default();
    connection
        .execute(
            &sql,
            ExecuteOptions { row_cap: Some(0) },
            &mut sink,
            &CancellationToken::new(),
        )
        .await?;
    // A result's type names drop modifiers (`numeric`, not `numeric(12,2)`);
    // the catalog keeps them, and a decimal's scale is one.
    for (column, info) in sink.columns.iter_mut().zip(&catalog) {
        if column.name == info.name && info.db_type.contains('(') {
            column.db_type.clone_from(&info.db_type);
        }
    }
    Ok(sink.columns)
}

#[derive(Default)]
struct Collect {
    columns: Vec<Column>,
}

impl ResultSink for Collect {
    fn statement_started(&mut self, _: usize, _: Span) {}
    fn columns(&mut self, columns: Vec<Column>) {
        self.columns = columns;
    }
    fn row(&mut self, _: &dyn RowView) {}
    fn statement_finished(&mut self, _: StatementOutcome) {}
}

#[derive(Debug)]
struct SourceTable {
    pool: Arc<Pool>,
    table: TableName,
    columns: Vec<Column>,
    schema: SchemaRef,
}

impl SourceTable {
    fn column(&self, name: &str) -> Option<&Column> {
        self.columns.iter().find(|c| c.name == name)
    }

    /// `expr` as a condition the source can check the same way DataFusion
    /// would, or `None`.
    fn predicate(&self, expr: &Expr) -> Option<Predicate> {
        match expr {
            Expr::BinaryExpr(BinaryExpr { left, op, right }) => match op {
                Operator::And | Operator::Or => {
                    let parts = vec![self.predicate(left)?, self.predicate(right)?];
                    Some(if *op == Operator::And {
                        Predicate::And(parts)
                    } else {
                        Predicate::Or(parts)
                    })
                }
                _ => {
                    let (name, value, op) = match (left.as_ref(), right.as_ref()) {
                        (Expr::Column(c), Expr::Literal(v, _)) => (&c.name, v, *op),
                        (Expr::Literal(v, _), Expr::Column(c)) => (&c.name, v, op.swap()?),
                        _ => return None,
                    };
                    let column = self.column(name)?;
                    let op = compare_op(op)?;
                    // Text order depends on collation, which may differ from
                    // DataFusion's byte order: only equality is pushed.
                    if !matches!(op, CompareOp::Eq | CompareOp::NotEq)
                        && !orderable(column.type_tag)
                    {
                        return None;
                    }
                    Some(Predicate::Compare {
                        cell: self.cell(column, value)?,
                        op,
                    })
                }
            },
            Expr::IsNull(inner) | Expr::IsNotNull(inner) => match inner.as_ref() {
                Expr::Column(c) => Some(Predicate::IsNull {
                    column: self.column(&c.name)?.name.clone(),
                    negated: matches!(expr, Expr::IsNotNull(_)),
                }),
                _ => None,
            },
            Expr::InList(list) => {
                let Expr::Column(c) = list.expr.as_ref() else {
                    return None;
                };
                let column = self.column(&c.name)?;
                let values = list
                    .list
                    .iter()
                    .map(|e| match e {
                        Expr::Literal(v, _) => self.cell(column, v),
                        _ => None,
                    })
                    .collect::<Option<Vec<_>>>()?;
                (!values.is_empty()).then(|| Predicate::InList {
                    column: column.name.clone(),
                    values,
                    negated: list.negated,
                })
            }
            Expr::Not(inner) => Some(Predicate::Not(Box::new(self.predicate(inner)?))),
            _ => None,
        }
    }

    /// `value` as a literal for `column`, if it can be written exactly.
    fn cell(&self, column: &Column, value: &ScalarValue) -> Option<Cell> {
        if value.is_null() {
            return None;
        }
        let text = match (column.type_tag, value) {
            (TypeTag::Integer, v) if v.data_type().is_integer() => v.to_string(),
            (TypeTag::Float | TypeTag::Decimal, v) if v.data_type().is_numeric() => v.to_string(),
            (TypeTag::Bool, ScalarValue::Boolean(Some(b))) => b.to_string(),
            (
                TypeTag::Text | TypeTag::Uuid,
                ScalarValue::Utf8(Some(s))
                | ScalarValue::Utf8View(Some(s))
                | ScalarValue::LargeUtf8(Some(s)),
            ) => s.clone(),
            _ => return None,
        };
        Some(Cell {
            column: column.name.clone(),
            value: Some(text),
            type_tag: column.type_tag,
        })
    }
}

fn orderable(tag: TypeTag) -> bool {
    matches!(tag, TypeTag::Integer | TypeTag::Float | TypeTag::Decimal)
}

fn compare_op(op: Operator) -> Option<CompareOp> {
    Some(match op {
        Operator::Eq => CompareOp::Eq,
        Operator::NotEq => CompareOp::NotEq,
        Operator::Lt => CompareOp::Lt,
        Operator::LtEq => CompareOp::LtEq,
        Operator::Gt => CompareOp::Gt,
        Operator::GtEq => CompareOp::GtEq,
        _ => return None,
    })
}

#[async_trait]
impl TableProvider for SourceTable {
    fn schema(&self) -> SchemaRef {
        self.schema.clone()
    }

    fn table_type(&self) -> TableType {
        TableType::Base
    }

    fn supports_filters_pushdown(
        &self,
        filters: &[&Expr],
    ) -> std::result::Result<Vec<TableProviderFilterPushDown>, DataFusionError> {
        // Inexact: DataFusion checks every row again, so a source that
        // compares a little differently can only return extra rows, which
        // are then dropped.
        Ok(filters
            .iter()
            .map(|f| match self.predicate(f) {
                Some(_) => TableProviderFilterPushDown::Inexact,
                None => TableProviderFilterPushDown::Unsupported,
            })
            .collect())
    }

    async fn scan(
        &self,
        _state: &dyn Session,
        projection: Option<&[usize]>,
        filters: &[Expr],
        limit: Option<usize>,
    ) -> std::result::Result<Arc<dyn ExecutionPlan>, DataFusionError> {
        let indices: Vec<usize> = match projection {
            Some(p) => p.to_vec(),
            None => (0..self.columns.len()).collect(),
        };
        let predicates: Vec<Predicate> = filters.iter().filter_map(|f| self.predicate(f)).collect();
        // A limit is only safe to send when every filter went with it.
        let limit = limit.filter(|_| predicates.len() == filters.len());
        let scan = Scan {
            table: self.table.clone(),
            columns: indices
                .iter()
                .map(|&i| self.columns[i].name.clone())
                .collect(),
            filters: predicates,
            limit: limit.map(|l| l as u64),
        };
        let sql = generate_scan(&scan, self.pool.dialect());
        let names: Vec<String> = self.columns.iter().map(|c| c.name.clone()).collect();
        check_scan(&sql, self.pool.dialect(), &self.table, &names)
            .map_err(|r| external(Error::query(format!("refused scan {sql}: {r}"))))?;
        // Recorded when planned, so EXPLAIN can say what each source would
        // be sent.
        self.pool
            .sent
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(sql.clone());
        let schema = Arc::new(self.schema.project(&indices)?);
        let partition = Arc::new(ScanStream {
            pool: self.pool.clone(),
            sql,
            schema: schema.clone(),
            columns: indices.iter().map(|&i| self.columns[i].clone()).collect(),
        });
        Ok(Arc::new(StreamingTableExec::try_new(
            schema,
            vec![partition],
            None,
            Vec::new(),
            false,
            None,
        )?))
    }
}

/// One scan, run when DataFusion pulls its rows.
struct ScanStream {
    pool: Arc<Pool>,
    sql: String,
    schema: SchemaRef,
    columns: Vec<Column>,
}

impl fmt::Debug for ScanStream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.pool.source.alias, self.sql)
    }
}

impl PartitionStream for ScanStream {
    fn schema(&self) -> &SchemaRef {
        &self.schema
    }

    fn execute(&self, _ctx: Arc<TaskContext>) -> SendableRecordBatchStream {
        // Batches go straight to whoever reads this stream. The driver's
        // sink is synchronous, so a full channel parks its thread (see
        // `BatchSink::send`), never this runtime's other tasks.
        let (batches, mut receiver) = tokio::sync::mpsc::channel(2);
        let pool = self.pool.clone();
        let sql = self.sql.clone();
        let schema = self.schema.clone();
        let columns = self.columns.clone();
        tokio::spawn(async move {
            let connection = match pool.take().await {
                Ok(c) => c,
                Err(e) => {
                    let _ = batches.send(Err(external(e))).await;
                    return;
                }
            };
            let cancel = CancellationToken::new();
            let mut sink = BatchSink {
                schema,
                columns,
                builders: Vec::new(),
                rows: 0,
                pending: 0,
                batches: batches.clone(),
                cancel: cancel.clone(),
                error: None,
            };
            let result = connection
                .execute(&sql, ExecuteOptions { row_cap: None }, &mut sink, &cancel)
                .await
                .and_then(|()| sink.flush());
            pool.rows.fetch_add(sink.total(), Ordering::Relaxed);
            match result {
                Ok(()) => pool.give_back(connection),
                // Nobody wanted more rows (a LIMIT was met, or the query was
                // dropped).
                Err(Error::Cancelled) => {}
                Err(e) => {
                    let _ = batches.send(Err(external(e))).await;
                }
            }
        });
        let stream = futures::stream::poll_fn(move |cx| receiver.poll_recv(cx));
        Box::pin(RecordBatchStreamAdapter::new(self.schema.clone(), stream))
    }
}

/// Collects a scan's text rows into Arrow batches of the scan's types.
struct BatchSink {
    schema: SchemaRef,
    columns: Vec<Column>,
    builders: Vec<StringBuilder>,
    /// Rows read, and rows not yet sent on.
    rows: usize,
    pending: usize,
    batches: tokio::sync::mpsc::Sender<std::result::Result<RecordBatch, DataFusionError>>,
    /// Fired when the reader goes away, to stop the source's query.
    cancel: CancellationToken,
    error: Option<Error>,
}

impl BatchSink {
    fn total(&self) -> u64 {
        self.rows as u64
    }

    fn flush(&mut self) -> Result<()> {
        if let Some(error) = self.error.take() {
            return Err(error);
        }
        let count = std::mem::take(&mut self.pending);
        if count == 0 {
            return Ok(());
        }
        let options = CastOptions {
            safe: false,
            ..CastOptions::default()
        };
        let mut arrays: Vec<ArrayRef> = Vec::new();
        for ((builder, field), column) in self
            .builders
            .iter_mut()
            .zip(self.schema.fields())
            .zip(&self.columns)
        {
            let text: ArrayRef = Arc::new(builder.finish());
            let array = cast_with_options(&text, field.data_type(), &options).map_err(|e| {
                Error::query(format!(
                    "could not read column {} ({}) as {}: {e}",
                    column.name,
                    column.db_type,
                    field.data_type()
                ))
            })?;
            arrays.push(array);
        }
        let batch = RecordBatch::try_new_with_options(
            self.schema.clone(),
            arrays,
            &RecordBatchOptions::new().with_row_count(Some(count)),
        )
        .map_err(|e| Error::query(e.to_string()))?;
        self.send(batch)
    }

    /// Hands `batch` on, waiting while the reader is behind. The reader runs
    /// in another task, so waiting here cannot block it.
    fn send(&self, batch: RecordBatch) -> Result<()> {
        use tokio::sync::mpsc::error::TrySendError;
        let sent = match self.batches.try_send(Ok(batch)) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(batch)) => {
                tokio::task::block_in_place(|| self.batches.blocking_send(batch)).map_err(drop)
            }
            Err(TrySendError::Closed(_)) => Err(()),
        };
        sent.map_err(|()| {
            self.cancel.cancel();
            Error::Cancelled
        })
    }
}

impl ResultSink for BatchSink {
    fn statement_started(&mut self, _: usize, _: Span) {}

    fn columns(&mut self, _: Vec<Column>) {
        self.builders = (0..self.columns.len())
            .map(|_| StringBuilder::new())
            .collect();
    }

    fn row(&mut self, row: &dyn RowView) {
        if self.error.is_some() {
            return;
        }
        // With no columns (`SELECT 1`) only the count matters.
        for (index, (builder, column)) in self.builders.iter_mut().zip(&self.columns).enumerate() {
            builder.append_option(row.get(index).map(|text| normalise(text, column.type_tag)));
        }
        self.rows += 1;
        self.pending += 1;
        if self.pending >= BATCH_ROWS
            && let Err(e) = self.flush()
        {
            self.error = Some(e);
        }
    }

    fn statement_finished(&mut self, _: StatementOutcome) {}
}

/// Spellings Arrow's parser does not take, rewritten: Postgres booleans
/// (`t`/`f`) and short offsets (`+05`).
fn normalise(text: &str, tag: TypeTag) -> String {
    match (tag, text) {
        (TypeTag::Bool, "t") => "true".to_owned(),
        (TypeTag::Bool, "f") => "false".to_owned(),
        (TypeTag::TimestampTz, _) => {
            let bytes = text.as_bytes();
            let n = bytes.len();
            if n > 3
                && matches!(bytes[n - 3], b'+' | b'-')
                && bytes[n - 2].is_ascii_digit()
                && bytes[n - 1].is_ascii_digit()
                && text.contains(':')
            {
                format!("{text}:00")
            } else {
                text.to_owned()
            }
        }
        _ => text.to_owned(),
    }
}
