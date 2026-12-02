//! Scans: the one statement a linked (cross-database) query sends to each
//! source, and the gate that checks it.
//!
//! A scan reads some columns of one table, optionally narrowed by a
//! condition the federation engine pushed down, and optionally limited. The
//! condition is built only from column names, comparison operators and
//! literals, so a scan can never do more than read that table.

use qs_core::TypeTag;
use sqlparser::ast::{
    BinaryOperator, Expr, InTarget, LimitClause, SelectItem, SetExpr, Statement as Ast,
    UnaryOperator, Value,
};

use crate::edit::{Cell, TableName, literal, qualified, quote_ident};
use crate::gate::{Refused, column, parse_one, refuse, single_table};
use crate::split::Dialect;

/// A comparison operator a scan may push down.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompareOp {
    /// `=`
    Eq,
    /// `<>`
    NotEq,
    /// `<`
    Lt,
    /// `<=`
    LtEq,
    /// `>`
    Gt,
    /// `>=`
    GtEq,
}

impl CompareOp {
    fn sql(self) -> &'static str {
        match self {
            CompareOp::Eq => "=",
            CompareOp::NotEq => "<>",
            CompareOp::Lt => "<",
            CompareOp::LtEq => "<=",
            CompareOp::Gt => ">",
            CompareOp::GtEq => ">=",
        }
    }
}

/// A condition on one table's columns.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Predicate {
    /// `column <op> value`. The cell names the column; its value is never
    /// NULL (that is [`Predicate::IsNull`]).
    Compare {
        /// The column and the value it is compared with.
        cell: Cell,
        /// How they compare.
        op: CompareOp,
    },
    /// `column IS [NOT] NULL`.
    IsNull {
        /// The column.
        column: String,
        /// `IS NOT NULL`.
        negated: bool,
    },
    /// `column [NOT] IN (values)`. Every cell names the same column.
    InList {
        /// The column.
        column: String,
        /// The values, never NULL.
        values: Vec<Cell>,
        /// `NOT IN`.
        negated: bool,
    },
    /// Every one holds.
    And(Vec<Predicate>),
    /// At least one holds.
    Or(Vec<Predicate>),
    /// It does not hold.
    Not(Box<Predicate>),
}

/// What a scan reads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scan {
    /// The table.
    pub table: TableName,
    /// The columns, in order. Empty when only the number of rows matters
    /// (`COUNT(*)`), which selects the literal `1` instead.
    pub columns: Vec<String>,
    /// Conditions that all hold.
    pub filters: Vec<Predicate>,
    /// The most rows to read.
    pub limit: Option<u64>,
}

fn predicate_sql(predicate: &Predicate, dialect: Dialect) -> String {
    match predicate {
        Predicate::Compare { cell, op } => format!(
            "{} {} {}",
            quote_ident(&cell.column, dialect),
            op.sql(),
            literal(cell, dialect)
        ),
        Predicate::IsNull { column, negated } => format!(
            "{} IS {}NULL",
            quote_ident(column, dialect),
            if *negated { "NOT " } else { "" }
        ),
        Predicate::InList {
            column,
            values,
            negated,
        } => format!(
            "{} {}IN ({})",
            quote_ident(column, dialect),
            if *negated { "NOT " } else { "" },
            values
                .iter()
                .map(|cell| literal(cell, dialect))
                .collect::<Vec<_>>()
                .join(", ")
        ),
        Predicate::And(all) => joined(all, " AND ", "TRUE", dialect),
        Predicate::Or(any) => joined(any, " OR ", "FALSE", dialect),
        Predicate::Not(inner) => format!("NOT ({})", predicate_sql(inner, dialect)),
    }
}

fn joined(parts: &[Predicate], separator: &str, empty: &str, dialect: Dialect) -> String {
    if parts.is_empty() {
        // SQLite has no TRUE/FALSE keywords before 3.23; 1 = 1 works anywhere.
        return if empty == "TRUE" { "1 = 1" } else { "1 = 0" }.to_owned();
    }
    parts
        .iter()
        .map(|p| format!("({})", predicate_sql(p, dialect)))
        .collect::<Vec<_>>()
        .join(separator)
}

/// The statement for `scan`.
pub fn generate_scan(scan: &Scan, dialect: Dialect) -> String {
    let columns = if scan.columns.is_empty() {
        "1".to_owned()
    } else {
        scan.columns
            .iter()
            .map(|c| quote_ident(c, dialect))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mut sql = format!("SELECT {columns} FROM {}", qualified(&scan.table, dialect));
    if !scan.filters.is_empty() {
        let condition = scan
            .filters
            .iter()
            .map(|p| format!("({})", predicate_sql(p, dialect)))
            .collect::<Vec<_>>()
            .join(" AND ");
        sql.push_str(" WHERE ");
        sql.push_str(&condition);
    }
    if let Some(limit) = scan.limit {
        sql.push_str(&format!(" LIMIT {limit}"));
    }
    sql
}

/// Checks a scan: one `SELECT` of named columns (or `1`) from `table`
/// alone, with a condition made only of `columns`, comparison operators and
/// literals, and at most a numeric `LIMIT`.
pub fn check_scan(
    sql: &str,
    dialect: Dialect,
    table: &TableName,
    columns: &[String],
) -> Result<(), Refused> {
    let Ast::Query(query) = parse_one(sql, dialect)? else {
        return refuse("a scan must be a SELECT");
    };
    if query.with.is_some()
        || !query.locks.is_empty()
        || query.for_clause.is_some()
        || query.order_by.is_some()
        || query.fetch.is_some()
    {
        return refuse("a scan cannot use WITH, ORDER BY, FETCH or locking");
    }
    match &query.limit_clause {
        None => {}
        Some(LimitClause::LimitOffset {
            limit: Some(limit),
            offset: None,
            limit_by,
        }) if limit_by.is_empty() && is_number(limit) => {}
        Some(_) => return refuse("a scan's LIMIT must be a plain number"),
    }
    let SetExpr::Select(select) = query.body.as_ref() else {
        return refuse("a scan must be a single SELECT");
    };
    if select.into.is_some()
        || select.distinct.is_some()
        || select.top.is_some()
        || select.having.is_some()
        || select.qualify.is_some()
        || !select.named_window.is_empty()
        || !select.lateral_views.is_empty()
        || select.prewhere.is_some()
        || !matches!(
            &select.group_by,
            sqlparser::ast::GroupByExpr::Expressions(e, m) if e.is_empty() && m.is_empty()
        )
    {
        return refuse("a scan only selects, filters and limits");
    }
    let known = |name: &str| -> Result<(), Refused> {
        if columns.iter().any(|c| c == name) {
            Ok(())
        } else {
            refuse(format!("the table has no column {name}"))
        }
    };
    match select.projection.as_slice() {
        [SelectItem::UnnamedExpr(Expr::Value(v))] if matches!(&v.value, Value::Number(n, _) if n == "1") =>
            {}
        items => {
            for item in items {
                let SelectItem::UnnamedExpr(expr) = item else {
                    return refuse("a scan selects plain columns");
                };
                known(column(expr)?)?;
            }
        }
    }
    single_table(&select.from, table, dialect)?;
    if let Some(selection) = &select.selection {
        condition(selection, &known)?;
    }
    Ok(())
}

fn is_number(expr: &Expr) -> bool {
    matches!(expr, Expr::Value(v) if matches!(v.value, Value::Number(..)))
}

fn plain_literal(expr: &Expr) -> Result<(), Refused> {
    match expr {
        Expr::Value(v) => match &v.value {
            Value::Number(..)
            | Value::SingleQuotedString(_)
            | Value::HexStringLiteral(_)
            | Value::Boolean(_) => Ok(()),
            _ => refuse("a scan compares with plain literals"),
        },
        Expr::UnaryOp {
            op: UnaryOperator::Minus,
            expr,
        } if is_number(expr) => Ok(()),
        _ => refuse("a scan compares with plain literals"),
    }
}

fn condition(expr: &Expr, known: &dyn Fn(&str) -> Result<(), Refused>) -> Result<(), Refused> {
    match expr {
        Expr::Nested(inner) => condition(inner, known),
        Expr::UnaryOp {
            op: UnaryOperator::Not,
            expr,
        } => condition(expr, known),
        Expr::BinaryOp {
            left,
            op: BinaryOperator::And | BinaryOperator::Or,
            right,
        } => {
            condition(left, known)?;
            condition(right, known)
        }
        Expr::BinaryOp {
            left,
            op:
                BinaryOperator::Eq
                | BinaryOperator::NotEq
                | BinaryOperator::Lt
                | BinaryOperator::LtEq
                | BinaryOperator::Gt
                | BinaryOperator::GtEq,
            right,
        } => match (left.as_ref(), right.as_ref()) {
            // `1 = 1` and `1 = 0`, for empty AND and OR.
            (l, r) if is_number(l) && is_number(r) => Ok(()),
            (l, r) => {
                known(column(l)?)?;
                plain_literal(r)
            }
        },
        Expr::IsNull(inner) | Expr::IsNotNull(inner) => known(column(inner)?),
        Expr::In {
            expr,
            target: InTarget::List(list),
            global: false,
            ..
        } => {
            known(column(expr)?)?;
            if list.is_empty() {
                return refuse("IN needs at least one value");
            }
            list.iter().try_for_each(plain_literal)
        }
        _ => refuse("a scan's condition may only compare columns with values"),
    }
}

/// The cell to compare `column` with `value`, for building predicates.
pub fn cell(column: &str, value: impl Into<String>, type_tag: TypeTag) -> Cell {
    Cell {
        column: column.to_owned(),
        value: Some(value.into()),
        type_tag,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table() -> TableName {
        TableName {
            schema: Some("sales".to_owned()),
            name: "Order \"Items\"".to_owned(),
        }
    }

    fn columns() -> Vec<String> {
        ["id", "sku", "price", "note"].map(str::to_owned).to_vec()
    }

    fn scans() -> Vec<Scan> {
        let full = Scan {
            table: table(),
            columns: vec!["id".into(), "sku".into()],
            filters: vec![],
            limit: None,
        };
        vec![
            full.clone(),
            Scan {
                columns: vec![],
                ..full.clone()
            },
            Scan {
                filters: vec![
                    Predicate::Compare {
                        cell: cell("price", "-9.5", TypeTag::Decimal),
                        op: CompareOp::GtEq,
                    },
                    Predicate::Or(vec![
                        Predicate::IsNull {
                            column: "note".into(),
                            negated: true,
                        },
                        Predicate::Not(Box::new(Predicate::InList {
                            column: "sku".into(),
                            values: vec![
                                cell("sku", "a'b", TypeTag::Text),
                                cell("sku", "c", TypeTag::Text),
                            ],
                            negated: true,
                        })),
                    ]),
                    Predicate::And(vec![]),
                    Predicate::Or(vec![]),
                ],
                limit: Some(10),
                ..full
            },
        ]
    }

    #[test]
    fn every_generated_scan_passes_its_gate_in_every_dialect() {
        for dialect in [Dialect::Postgres, Dialect::Sqlite, Dialect::MySql] {
            for scan in scans() {
                let sql = generate_scan(&scan, dialect);
                check_scan(&sql, dialect, &table(), &columns())
                    .unwrap_or_else(|err| panic!("{dialect:?}: {sql}: {err}"));
            }
        }
    }

    #[test]
    fn scans_read_as_expected() {
        let sql: Vec<String> = scans()
            .iter()
            .map(|s| generate_scan(s, Dialect::Postgres))
            .collect();
        insta::assert_snapshot!(sql.join("\n"));
    }

    #[test]
    fn the_gate_refuses_anything_but_a_plain_scan() {
        let t = "\"sales\".\"Order \"\"Items\"\"\"";
        for sql in [
            format!("DELETE FROM {t}"),
            format!("SELECT * FROM {t}"),
            format!("SELECT id FROM {t}; DROP TABLE x"),
            format!("SELECT secret FROM {t}"),
            format!("SELECT id FROM {t} JOIN other ON true"),
            "SELECT id FROM other".to_owned(),
            format!("SELECT id FROM {t} WHERE id = (SELECT 1)"),
            format!("SELECT id FROM {t} WHERE pg_sleep(10) IS NULL"),
            format!("SELECT id FROM {t} WHERE id = sku"),
            format!("SELECT id FROM {t} ORDER BY id"),
            format!("SELECT id FROM {t} FOR UPDATE"),
            format!("SELECT id FROM {t} LIMIT (SELECT 1)"),
            format!("SELECT count(*) FROM {t}"),
            format!("SELECT id FROM {t} GROUP BY id"),
            format!("WITH x AS (SELECT 1) SELECT id FROM {t}"),
        ] {
            assert!(
                check_scan(&sql, Dialect::Postgres, &table(), &columns()).is_err(),
                "{sql}"
            );
        }
    }
}
