//! The one API the desktop shell exposes to the UI.
//!
//! The Tauri commands in `apps/desktop/src-tauri` are thin wrappers over
//! [`Service`], so everything the app can do is testable without a window.
//!
//! A run executes a script on a session and reports what happens as
//! [`RunEvent`]s. Each statement that returns rows gets a result, held in a
//! [`store::ResultStore`] until the UI closes it; the UI reads it a page at a
//! time with [`Service::page`].

pub mod create;
pub mod edit;
pub mod linked;
pub mod sample;
pub mod saved;
pub mod store;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use qs_core::{Column, ConnectionConfig, Engine, Error, QuoteStyle, Result};
pub use qs_drivers::{
    CancellationToken, ColumnInfo, DbObject, ExecuteOptions, ForeignKey, ObjectKind, Plan,
    PlanDetail, PlanNode, Span, StatementOutcome,
};
use qs_drivers::{Connection, ResultSink, RowView};
pub use qs_io::rows::Format as CopyFormat;
use serde::Serialize;

pub use crate::create::CreateObject;
pub use crate::edit::{CellValue, EditTarget, RowEdit, column_values_query, filter_query};
use crate::store::ResultStore;
pub use crate::store::{SortDirection, SpillPolicy};

/// The most rows one page may hold, so a single fetch stays small.
pub const MAX_PAGE_ROWS: u32 = 10_000;

/// The most text one copy may produce; past it the UI suggests exporting.
pub const MAX_COPY_BYTES: usize = 64 * 1024 * 1024;

/// How often a run reports how many rows have arrived.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

/// Identifies an open session.
pub type SessionId = u64;
/// Identifies a run, for cancelling it.
pub type RunId = u64;
/// Identifies a statement's result, for paging through it.
pub type ResultId = u64;

/// What the app reports about itself.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    /// The product name.
    pub name: &'static str,
    /// The version, shared by every crate and package in the repository.
    pub version: &'static str,
    /// The engines this build knows about.
    pub engines: Vec<EngineInfo>,
}

/// One engine, as the UI lists it and writes SQL for it. The UI asks this
/// instead of branching on the engine, so a new engine is described here
/// once.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    /// The stable identifier, as it is stored in profiles.
    pub id: Engine,
    /// The name shown to people.
    pub name: &'static str,
    /// The default port, if the engine has one.
    pub default_port: Option<u16>,
    /// Whether it opens a local file rather than reaching a server.
    pub file_based: bool,
    /// Whether this build can connect to it.
    pub available: bool,
    /// The editor's SQL dialect: `postgres`, `mysql`, `mariadb`, `sqlite`,
    /// `mssql` or `standard`.
    pub highlight: &'static str,
    /// The formatter's language (a `sql-formatter` language name).
    pub formatter: &'static str,
    /// How identifiers are quoted.
    pub quote: QuoteStyle,
    /// The schema bare names resolve to, if the engine has schemas.
    pub default_schema: Option<&'static str>,
    /// A schema never written in names (SQLite's `main`).
    pub implicit_schema: Option<&'static str>,
    /// Whether a server holds several databases.
    pub databases: bool,
    /// Whether a database holds schemas that can be created.
    pub schemas: bool,
    /// Whether schema changes can be rolled back in a transaction.
    pub transactional_ddl: bool,
}

impl EngineInfo {
    /// What the UI is told about `id`.
    pub fn of(id: Engine) -> EngineInfo {
        let (highlight, formatter) = match id {
            Engine::Postgres => ("postgres", "postgresql"),
            Engine::Mysql => ("mysql", "mysql"),
            Engine::Mariadb => ("mariadb", "mariadb"),
            Engine::Sqlite | Engine::Turso => ("sqlite", "sqlite"),
            Engine::Duckdb => ("postgres", "duckdb"),
            Engine::Mssql => ("mssql", "transactsql"),
            Engine::Clickhouse => ("mysql", "clickhouse"),
            Engine::Snowflake => ("standard", "snowflake"),
            Engine::Mongodb | Engine::Redis => ("standard", "sql"),
        };
        EngineInfo {
            id,
            name: id.display_name(),
            default_port: id.default_port(),
            file_based: id.is_file_based(),
            available: qs_drivers::has_driver(id),
            highlight,
            formatter,
            quote: id.quote_style(),
            default_schema: id.default_schema(),
            implicit_schema: id.implicit_schema(),
            databases: id.has_databases(),
            schemas: id.has_schemas(),
            transactional_ddl: id.transactional_ddl(),
        }
    }
}

/// The app's name, version and known engines.
pub fn app_info() -> AppInfo {
    AppInfo {
        name: "Quicksilver",
        version: env!("CARGO_PKG_VERSION"),
        engines: Engine::ALL.iter().map(|&id| EngineInfo::of(id)).collect(),
    }
}

/// An open session, as the UI sees it.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    /// Its id.
    pub id: SessionId,
    /// The engine it speaks.
    pub engine: Engine,
    /// The database it is connected to, when that is known without asking
    /// the server: the configured one, Postgres's default (the user name),
    /// or `main` for SQLite.
    pub database: Option<String>,
    /// Whether writes are refused.
    pub read_only: bool,
    /// Whether a script that changes the schema must be confirmed first.
    pub confirm_schema_changes: bool,
}

/// How a session treats what it runs, from the connection's mode.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SessionPolicy {
    /// Refuse a script that changes the schema until it is confirmed
    /// (read-write mode).
    pub confirm_schema_changes: bool,
}

/// What happens during a run, in order.
#[derive(Debug, Clone, Serialize, PartialEq, ts_rs::TS)]
#[ts(export)]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RunEvent {
    /// A statement is about to run.
    StatementStarted {
        /// Its position in the script, from 0.
        index: usize,
        /// Its byte range in the script.
        span: Span,
    },
    /// The statement returns rows; page through them with this result id.
    ResultStarted {
        /// The statement's position in the script.
        index: usize,
        /// The result to page through.
        result_id: ResultId,
        /// Its columns.
        columns: Vec<Column>,
    },
    /// More rows have arrived.
    Progress {
        /// The result they belong to.
        result_id: ResultId,
        /// Rows stored so far.
        rows: u64,
    },
    /// The statement finished.
    StatementFinished {
        /// Its position in the script.
        index: usize,
        /// Its result, if it returned rows.
        result_id: Option<ResultId>,
        /// How it went.
        outcome: StatementOutcome,
    },
    /// Every statement ran.
    Finished {
        /// Time for the whole script. Sent to the UI as `elapsedMs`.
        #[ts(type = "number")]
        #[serde(
            rename = "elapsedMs",
            serialize_with = "qs_core::serde_millis::serialize"
        )]
        elapsed: Duration,
    },
    /// What a linked query read from each source; just before `Finished`.
    SourcesRead {
        /// One entry per source, in the order they were added.
        sources: Vec<linked::SourceRead>,
    },
    /// A statement failed, or the run was cancelled. Nothing after it ran.
    Failed {
        /// The statement that failed, if one had started.
        index: Option<usize>,
        /// Why.
        error: Error,
    },
}

/// What a result holds right now.
#[derive(Debug, Clone, Serialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ResultInfo {
    /// Its columns.
    pub columns: Vec<Column>,
    /// Rows stored so far.
    pub rows: u64,
    /// Approximate memory held, in bytes.
    pub bytes: u64,
    /// Cell text moved to a temporary file, in bytes.
    pub spilled_bytes: u64,
}

/// The database a connection made with `config` lands in.
pub(crate) fn effective_database(config: &ConnectionConfig) -> Option<String> {
    config.database.clone().or_else(|| match config.engine {
        Engine::Postgres => config.user.clone(),
        Engine::Sqlite => Some("main".to_owned()),
        _ => None,
    })
}

/// A statement's place in the editor, in UTF-16 code units (JavaScript
/// string offsets).
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct StatementRange {
    /// Where it starts.
    pub start: usize,
    /// Just past where it ends.
    pub end: usize,
}

/// The statement the editor cursor is in (see [`qs_sql::statement_at`]).
/// `cursor` and the result are UTF-16 offsets, as the editor counts.
pub fn statement_at(script: &str, engine: Engine, cursor: usize) -> Option<StatementRange> {
    let byte = utf16_to_byte(script, cursor);
    let statement = qs_sql::statement_at(script, qs_sql::Dialect::for_engine(engine), byte)?;
    Some(StatementRange {
        start: byte_to_utf16(script, statement.start),
        end: byte_to_utf16(script, statement.end),
    })
}

fn utf16_to_byte(text: &str, offset: usize) -> usize {
    let mut units = 0;
    for (byte, c) in text.char_indices() {
        if units >= offset {
            return byte;
        }
        units += c.len_utf16();
    }
    text.len()
}

fn byte_to_utf16(text: &str, byte: usize) -> usize {
    text[..byte.min(text.len())].encode_utf16().count()
}

struct Session {
    connection: Connection,
    /// How it connected, to open short-lived siblings in other databases.
    config: ConnectionConfig,
    read_only: bool,
    policy: SessionPolicy,
    /// One script at a time per session: statements on one connection run in
    /// order anyway, and interleaving two scripts would mix their effects.
    running: tokio::sync::Mutex<()>,
}

#[derive(Default)]
struct State {
    sessions: HashMap<SessionId, Arc<Session>>,
    runs: HashMap<RunId, CancellationToken>,
    results: HashMap<ResultId, Arc<ResultStore>>,
    /// The session each result came from, for editing it.
    origins: HashMap<ResultId, SessionId>,
    /// Open linked queries' sources.
    linked: HashMap<linked::LinkedId, Arc<qs_federate::Federation>>,
}

/// Sessions, runs and results. Cheap to clone; clones share everything.
#[derive(Clone, Default)]
pub struct Service {
    state: Arc<Mutex<State>>,
    next_id: Arc<AtomicU64>,
    spill: Arc<SpillPolicy>,
}

impl Service {
    /// An empty service, spilling large results by the default policy.
    pub fn new() -> Self {
        Service::default()
    }

    /// An empty service that spills large results by `policy`.
    pub fn with_spill(policy: SpillPolicy) -> Self {
        Service {
            spill: Arc::new(policy),
            ..Service::default()
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        // A panic while holding this lock leaves plain maps behind, which
        // are still consistent, so the poison flag is safe to ignore.
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed) + 1
    }

    fn session(&self, id: SessionId) -> Result<Arc<Session>> {
        self.state()
            .sessions
            .get(&id)
            .cloned()
            .ok_or_else(|| Error::config(format!("no open session {id}")))
    }

    /// Opens a session that runs anything it is given.
    pub async fn connect(&self, config: &ConnectionConfig) -> Result<SessionInfo> {
        self.connect_with(config, SessionPolicy::default()).await
    }

    /// Opens a session with a policy from the connection's mode.
    pub async fn connect_with(
        &self,
        config: &ConnectionConfig,
        policy: SessionPolicy,
    ) -> Result<SessionInfo> {
        let connection = Connection::connect(config).await?;
        let engine = connection.engine();
        let id = self.id();
        self.state().sessions.insert(
            id,
            Arc::new(Session {
                connection,
                config: config.clone(),
                read_only: config.read_only,
                policy,
                running: tokio::sync::Mutex::new(()),
            }),
        );
        Ok(SessionInfo {
            id,
            engine,
            database: effective_database(config),
            read_only: config.read_only,
            confirm_schema_changes: policy.confirm_schema_changes,
        })
    }

    /// Refuses `script` on a confirm-first session until it is confirmed,
    /// naming the statements that change the schema.
    fn check_mode(session: &Session, script: &str, confirmed: bool) -> Result<()> {
        if confirmed || !session.policy.confirm_schema_changes {
            return Ok(());
        }
        let statements = edit::needing_confirmation(script, session.connection.engine());
        if statements.is_empty() {
            return Ok(());
        }
        Err(Error::ConfirmationNeeded {
            message: format!(
                "{} statement{} may change the schema; run {} anyway?",
                statements.len(),
                if statements.len() == 1 { "" } else { "s" },
                if statements.len() == 1 { "it" } else { "them" },
            ),
            statements,
        })
    }

    /// Connects and disconnects at once, to check that `config` works.
    pub async fn test(&self, config: &ConnectionConfig) -> Result<()> {
        Connection::connect(config).await.map(drop)
    }

    /// Closes a session. Results it produced stay readable until closed.
    pub fn disconnect(&self, id: SessionId) {
        self.state().sessions.remove(&id);
    }

    /// Starts running `script` in the background and returns its id at once.
    /// `events` receives every [`RunEvent`], ending with `Finished` or
    /// `Failed`. On a confirm-first session a script that changes the schema
    /// is refused with [`Error::ConfirmationNeeded`] unless `confirmed`.
    pub fn start_run(
        &self,
        session_id: SessionId,
        script: String,
        options: ExecuteOptions,
        confirmed: bool,
        events: impl Fn(RunEvent) + Send + Sync + 'static,
    ) -> Result<RunId> {
        let session = self.session(session_id)?;
        Self::check_mode(&session, &script, confirmed)?;
        let run = self.id();
        let cancel = CancellationToken::new();
        self.state().runs.insert(run, cancel.clone());
        let service = self.clone();
        tokio::spawn(async move {
            service
                .execute(session_id, &session, &script, options, &cancel, events)
                .await;
            service.state().runs.remove(&run);
        });
        Ok(run)
    }

    /// Runs `script` to completion, reporting through `events`. A
    /// confirm-first session refuses a script that changes the schema.
    pub async fn run(
        &self,
        session_id: SessionId,
        script: &str,
        options: ExecuteOptions,
        cancel: &CancellationToken,
        events: impl Fn(RunEvent) + Send + Sync,
    ) -> Result<()> {
        let session = self.session(session_id)?;
        Self::check_mode(&session, script, false)?;
        self.execute(session_id, &session, script, options, cancel, events)
            .await;
        Ok(())
    }

    async fn execute(
        &self,
        session_id: SessionId,
        session: &Session,
        script: &str,
        options: ExecuteOptions,
        cancel: &CancellationToken,
        events: impl Fn(RunEvent) + Send + Sync,
    ) {
        let _running = session.running.lock().await;
        let started = Instant::now();
        let mut sink = ServiceSink {
            service: self,
            session: Some(session_id),
            events: &events,
            index: None,
            current: None,
            last_progress: Instant::now(),
            failed: None,
        };
        let result = session
            .connection
            .execute(script, options, &mut sink, cancel)
            .await;
        // A failed or cancelled statement's rows are complete too: nothing
        // more will arrive, so they can be sorted.
        if let Some((_, store)) = &sink.current {
            store.finish();
        }
        let (index, failed) = (sink.index, sink.failed.take());
        match failed.map_or(result, Err) {
            Ok(()) => events(RunEvent::Finished {
                elapsed: started.elapsed(),
            }),
            Err(error) => events(RunEvent::Failed { index, error }),
        }
    }

    /// Cancels a run. Unknown or finished runs are ignored.
    pub fn cancel(&self, run: RunId) {
        if let Some(token) = self.state().runs.get(&run) {
            token.cancel();
        }
    }

    fn result(&self, id: ResultId) -> Result<Arc<ResultStore>> {
        self.state()
            .results
            .get(&id)
            .cloned()
            .ok_or_else(|| Error::config(format!("no result {id}")))
    }

    /// Up to `count` rows of a result from `offset`, as a binary page (see
    /// [`ResultStore::page`]). `count` is limited to [`MAX_PAGE_ROWS`].
    pub fn page(&self, result: ResultId, offset: u64, count: u32) -> Result<Vec<u8>> {
        self.result(result)?.page(offset, count.min(MAX_PAGE_ROWS))
    }

    /// A result's columns, row count and size.
    pub fn result_info(&self, result: ResultId) -> Result<ResultInfo> {
        let store = self.result(result)?;
        Ok(ResultInfo {
            columns: store.columns().to_vec(),
            rows: store.row_count(),
            bytes: store.bytes(),
            spilled_bytes: store.spilled_bytes(),
        })
    }

    /// Sorts what a finished result's pages return by `column`, or restores
    /// arrival order with `None`.
    pub fn sort_result(&self, result: ResultId, by: Option<(usize, SortDirection)>) -> Result<()> {
        self.result(result)?.sort(by)
    }

    /// Frees a result.
    pub fn close_result(&self, result: ResultId) {
        let mut state = self.state();
        state.results.remove(&result);
        state.origins.remove(&result);
    }

    /// The result, the session it came from, and whether its rows can be
    /// edited.
    async fn edit_context(
        &self,
        result: ResultId,
    ) -> Result<(
        Arc<ResultStore>,
        Arc<Session>,
        std::result::Result<edit::Target, String>,
    )> {
        let store = self.result(result)?;
        let origin = self.state().origins.get(&result).copied();
        let session = match origin.and_then(|id| self.session(id).ok()) {
            Some(session) => session,
            None => {
                return Err(Error::config(
                    "the connection these rows came from is closed; run the query again",
                ));
            }
        };
        let target = edit::target(&session.connection, store.columns(), session.read_only).await?;
        Ok((store, session, target))
    }

    /// Whether a result's rows can be edited, and how rows are named.
    pub async fn edit_target(&self, result: ResultId) -> Result<EditTarget> {
        Ok(match self.edit_context(result).await?.2 {
            Ok(target) => target.describe(),
            Err(reason) => EditTarget::refused_because(reason),
        })
    }

    /// The statements `edits` would run, each checked by its gate, without
    /// running anything.
    pub async fn preview_edits(&self, result: ResultId, edits: &[RowEdit]) -> Result<Vec<String>> {
        let (store, session, target) = self.edit_context(result).await?;
        let target = target.map_err(Error::unsupported)?;
        target.plan(
            &store,
            edits,
            qs_sql::Dialect::for_engine(session.connection.engine()),
        )
    }

    /// Runs `edits` in one transaction, committed only if every statement
    /// changed exactly one row. Returns the statements that ran.
    pub async fn apply_edits(&self, result: ResultId, edits: &[RowEdit]) -> Result<Vec<String>> {
        let (store, session, target) = self.edit_context(result).await?;
        let target = target.map_err(Error::unsupported)?;
        let statements = target.plan(
            &store,
            edits,
            qs_sql::Dialect::for_engine(session.connection.engine()),
        )?;
        if statements.is_empty() {
            return Ok(statements);
        }
        let _running = session.running.lock().await;
        edit::apply(&session.connection, &statements).await?;
        Ok(statements)
    }

    /// The most frequent values of `column` in the first rows of `table`, as
    /// text, for suggesting values in a filter. Gives up quietly (no values)
    /// after a couple of seconds, or when the query fails.
    pub async fn column_values(
        &self,
        session_id: SessionId,
        schema: Option<&str>,
        table: &str,
        column: &str,
    ) -> Result<Vec<String>> {
        let session = self.session(session_id)?;
        let sql = column_values_query(session.config.engine, schema, table, column);
        let results: std::sync::Mutex<Vec<ResultId>> = std::sync::Mutex::new(Vec::new());
        let cancel = CancellationToken::new();
        let run = self.run(
            session_id,
            &sql,
            ExecuteOptions {
                row_cap: Some(edit::MAX_VALUES),
            },
            &cancel,
            |event| {
                if let RunEvent::ResultStarted { result_id, .. } = event {
                    results
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .push(result_id);
                }
            },
        );
        let finished = tokio::time::timeout(std::time::Duration::from_secs(2), run).await;
        if finished.is_err() {
            cancel.cancel();
        }
        let ids = results.lock().unwrap_or_else(|p| p.into_inner()).clone();
        let mut values = Vec::new();
        for id in ids {
            if finished.is_ok()
                && let Ok(store) = self.result(id)
            {
                let _ = store.rows(0, edit::MAX_VALUES, &[0], |row| {
                    if let Some(v) = row.get(0) {
                        values.push(v.to_owned());
                    }
                });
            }
            self.close_result(id);
        }
        Ok(values)
    }

    /// Displayed rows `offset .. offset + count` of a result, restricted to
    /// `columns` in that order, as text in `format`. Fails past
    /// [`MAX_COPY_BYTES`].
    pub fn copy_rows(
        &self,
        result: ResultId,
        offset: u64,
        count: u64,
        columns: &[usize],
        format: CopyFormat,
    ) -> Result<String> {
        let store = self.result(result)?;
        let fields = columns
            .iter()
            .map(|&c| {
                store
                    .columns()
                    .get(c)
                    .map(|column| qs_io::rows::Field {
                        name: column.name.clone(),
                        type_tag: column.type_tag,
                    })
                    .ok_or_else(|| Error::config(format!("no column {c}")))
            })
            .collect::<Result<Vec<_>>>()?;
        let mut writer = qs_io::rows::RowWriter::new(format, fields, MAX_COPY_BYTES);
        let mut failed = None;
        let mut cells: Vec<Option<String>> = Vec::new();
        store.rows(offset, count, columns, |row| {
            if failed.is_some() {
                return;
            }
            cells.clear();
            cells.extend((0..row.len()).map(|i| row.get(i).map(str::to_owned)));
            let borrowed: Vec<Option<&str>> = cells.iter().map(Option::as_deref).collect();
            if let Err(err) = writer.row(&borrowed) {
                failed = Some(err);
            }
        })?;
        match failed {
            Some(err) => Err(err),
            None => Ok(writer.finish()),
        }
    }

    /// The databases on the session's server.
    pub async fn databases(&self, session: SessionId) -> Result<Vec<String>> {
        self.session(session)?.connection.databases().await
    }

    /// The schemas in the session's database.
    pub async fn schemas(&self, session: SessionId) -> Result<Vec<String>> {
        self.session(session)?.connection.schemas().await
    }

    /// The objects in a schema.
    pub async fn objects(&self, session: SessionId, schema: &str) -> Result<Vec<DbObject>> {
        self.session(session)?.connection.objects(schema).await
    }

    /// The schemas of `database` and the objects in each, for the catalog
    /// cache. A server is read over a connection with the session's settings
    /// that is closed once read, even for the session's own database: the
    /// reads then never wait behind a query the user is running, or hold one
    /// up, and indexing never leaves sessions behind. A file engine is read
    /// over the session, since a second connection to an in-memory database
    /// would see a different, empty one.
    pub async fn catalog_of(
        &self,
        session: SessionId,
        database: &str,
    ) -> Result<Vec<(String, Vec<DbObject>)>> {
        let session = self.session(session)?;
        let sibling;
        let connection = if session.config.engine.is_file_based() {
            &session.connection
        } else {
            let mut config = session.config.clone();
            config.database = Some(database.to_owned());
            sibling = Connection::connect(&config).await?;
            &sibling
        };
        let mut catalog = Vec::new();
        for schema in connection.schemas().await? {
            let objects = connection.objects(&schema).await?;
            catalog.push((schema, objects));
        }
        Ok(catalog)
    }

    /// The columns of a table or view.
    pub async fn columns(
        &self,
        session: SessionId,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ColumnInfo>> {
        self.session(session)?
            .connection
            .columns(schema, table)
            .await
    }

    /// The foreign keys starting or ending in a schema.
    pub async fn foreign_keys(&self, session: SessionId, schema: &str) -> Result<Vec<ForeignKey>> {
        self.session(session)?.connection.foreign_keys(schema).await
    }

    /// How the server would run one statement, without running it. Waits for
    /// a running script on the session to finish first.
    pub async fn explain(&self, session: SessionId, statement: &str) -> Result<Plan> {
        let session = self.session(session)?;
        let _running = session.running.lock().await;
        session.connection.explain(statement).await
    }

    /// The statements that would create `object` in a session, without
    /// running them.
    pub fn plan_create(&self, session: SessionId, object: &CreateObject) -> Result<Vec<String>> {
        create::plan(self.session(session)?.connection.engine(), object)
    }

    /// Creates `object` in a session, from statements generated again from
    /// it. Returns the statements that ran. Refused on read-only sessions.
    pub async fn create(&self, session: SessionId, object: &CreateObject) -> Result<Vec<String>> {
        let session = self.session(session)?;
        if session.read_only {
            return Err(Error::unsupported(
                "this connection is read-only, so nothing can be created on it",
            ));
        }
        let statements = create::plan(session.connection.engine(), object)?;
        let _running = session.running.lock().await;
        create::apply(&session.connection, object, &statements).await?;
        Ok(statements)
    }

    /// The SQL that creates an object.
    pub async fn ddl(
        &self,
        session: SessionId,
        schema: &str,
        name: &str,
        kind: ObjectKind,
    ) -> Result<String> {
        self.session(session)?
            .connection
            .ddl(schema, name, kind)
            .await
    }
}

/// Stores rows and turns driver callbacks into [`RunEvent`]s.
struct ServiceSink<'a, F> {
    service: &'a Service,
    /// The session rows come from; `None` for a linked query, whose rows
    /// cannot be edited.
    session: Option<SessionId>,
    events: &'a F,
    index: Option<usize>,
    current: Option<(ResultId, Arc<ResultStore>)>,
    last_progress: Instant,
    /// A storage failure, reported in place of the driver's result.
    failed: Option<Error>,
}

impl<F: Fn(RunEvent) + Send + Sync> ResultSink for ServiceSink<'_, F> {
    fn statement_started(&mut self, index: usize, span: Span) {
        self.index = Some(index);
        self.current = None;
        (self.events)(RunEvent::StatementStarted { index, span });
    }

    fn columns(&mut self, columns: Vec<Column>) {
        let id = self.service.id();
        let store = Arc::new(ResultStore::with_policy(
            columns.clone(),
            SpillPolicy::clone(&self.service.spill),
        ));
        {
            let mut state = self.service.state();
            state.results.insert(id, store.clone());
            if let Some(session) = self.session {
                state.origins.insert(id, session);
            }
        }
        self.current = Some((id, store));
        self.last_progress = Instant::now();
        (self.events)(RunEvent::ResultStarted {
            index: self.index.unwrap_or_default(),
            result_id: id,
            columns,
        });
    }

    fn row(&mut self, row: &dyn RowView) {
        let Some((id, store)) = &self.current else {
            return;
        };
        if self.failed.is_some() {
            return;
        }
        if let Err(err) = store.push(row) {
            self.failed = Some(err);
            return;
        }
        if self.last_progress.elapsed() >= PROGRESS_INTERVAL {
            self.last_progress = Instant::now();
            (self.events)(RunEvent::Progress {
                result_id: *id,
                rows: store.row_count(),
            });
        }
    }

    fn statement_finished(&mut self, outcome: StatementOutcome) {
        if let Some((_, store)) = &self.current {
            store.finish();
        }
        (self.events)(RunEvent::StatementFinished {
            index: self.index.unwrap_or_default(),
            result_id: self.current.as_ref().map(|(id, _)| *id),
            outcome,
        });
    }
}

#[cfg(test)]
mod tests;
