//! The statements Quicksilver writes to create a database, a schema or a
//! table from what the user filled in.
//!
//! Names are always quoted, so any name works and none can end a statement.
//! Column types, defaults and check expressions are the user's own SQL; a
//! type is held to the characters a type can have, and every statement is
//! parsed back and must be exactly the one `CREATE` it was meant to be, with
//! exactly the columns designed, before it is shown or run.

use serde::{Deserialize, Serialize};
use sqlparser::ast::{ObjectName, ObjectNamePart, SchemaName, Statement as Ast};
use sqlparser::parser::Parser;

use crate::classify::parser_dialect;
use crate::edit::{TableName, qualified, quote_ident};
use crate::gate::Refused;
use crate::split::Dialect;

/// One column of a table being designed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ColumnDesign {
    /// Its name.
    pub name: String,
    /// Its type, as the engine spells it (`text`, `numeric(10, 2)`).
    pub data_type: String,
    /// Whether it may hold NULL.
    pub nullable: bool,
    /// Its default, as an SQL expression; `None` for none.
    pub default: Option<String>,
    /// Whether it is part of the primary key.
    pub primary_key: bool,
}

/// An index on the table, unique or not.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct IndexDesign {
    /// Its name; `None` names it after the table and columns.
    pub name: Option<String>,
    /// The columns, in order.
    pub columns: Vec<String>,
    /// Whether no two rows may have the same values.
    pub unique: bool,
}

/// What happens to a row when the row it refers to is deleted.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum OnDelete {
    /// The delete is refused (the engine's default).
    #[default]
    NoAction,
    /// The referring rows are deleted too.
    Cascade,
    /// The referring columns are set to NULL.
    SetNull,
    /// The delete is refused at once, even inside a deferred check.
    Restrict,
}

/// A foreign key from the table to another.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKeyDesign {
    /// Its name; `None` lets the engine name it.
    pub name: Option<String>,
    /// The table's columns that refer.
    pub columns: Vec<String>,
    /// The referred table's schema.
    pub ref_schema: Option<String>,
    /// The referred table.
    pub ref_table: String,
    /// The referred columns, one per column.
    pub ref_columns: Vec<String>,
    /// What deleting a referred row does.
    #[serde(default)]
    pub on_delete: OnDelete,
}

/// A check every row must pass.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct CheckDesign {
    /// Its name; `None` lets the engine name it.
    pub name: Option<String>,
    /// The condition, as an SQL expression.
    pub expression: String,
}

/// A table to create.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct TableDesign {
    /// The schema it goes in, where the engine has schemas.
    pub schema: Option<String>,
    /// Its name.
    pub name: String,
    /// Its columns, in order.
    pub columns: Vec<ColumnDesign>,
    /// Indexes created with it.
    #[serde(default)]
    pub indexes: Vec<IndexDesign>,
    /// Its foreign keys.
    #[serde(default)]
    pub foreign_keys: Vec<ForeignKeyDesign>,
    /// Its checks.
    #[serde(default)]
    pub checks: Vec<CheckDesign>,
}

fn refuse<T>(why: impl Into<String>) -> Result<T, Refused> {
    Err(Refused(why.into()))
}

fn named(what: &str, name: &str) -> Result<(), Refused> {
    if name.trim().is_empty() {
        return refuse(format!("{what} needs a name"));
    }
    if name.contains('\0') {
        return refuse(format!("{what} name cannot contain a NUL character"));
    }
    Ok(())
}

/// Whether `text` can be a column type: words, numbers, and the
/// punctuation types use (`numeric(10, 2)`, `int[]`, `double precision`),
/// with balanced parentheses. No quotes, comments or statement ends.
fn check_type(column: &str, text: &str) -> Result<(), Refused> {
    let text = text.trim();
    if text.is_empty() {
        return refuse(format!("column {column} needs a type"));
    }
    let mut depth = 0i32;
    for c in text.chars() {
        match c {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth < 0 {
                    break;
                }
            }
            c if c.is_ascii_alphanumeric() || matches!(c, '_' | ' ' | ',' | '.' | '[' | ']') => {}
            _ => return refuse(format!("the type of {column} cannot contain {c:?}")),
        }
    }
    if depth != 0 {
        return refuse(format!("the type of {column} has unbalanced parentheses"));
    }
    if !text.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') {
        return refuse(format!("the type of {column} must start with a letter"));
    }
    Ok(())
}

fn expression(what: &str, text: &str) -> Result<String, Refused> {
    let text = text.trim();
    if text.is_empty() {
        return refuse(format!("{what} is empty"));
    }
    if text.contains(';') || text.contains("--") || text.contains("/*") {
        return refuse(format!("{what} cannot contain a semicolon or a comment"));
    }
    Ok(text.to_owned())
}

fn list(names: &[String], dialect: Dialect) -> String {
    names
        .iter()
        .map(|n| quote_ident(n, dialect))
        .collect::<Vec<_>>()
        .join(", ")
}

fn on_delete(action: OnDelete) -> &'static str {
    match action {
        OnDelete::NoAction => "",
        OnDelete::Cascade => " ON DELETE CASCADE",
        OnDelete::SetNull => " ON DELETE SET NULL",
        OnDelete::Restrict => " ON DELETE RESTRICT",
    }
}

/// The table a design creates, as the statements name it.
fn table_name(design: &TableDesign) -> TableName {
    TableName {
        schema: design.schema.clone().filter(|s| !s.is_empty()),
        name: design.name.clone(),
    }
}

/// A name for an index the user did not name: `orders_customer_id_idx`.
fn index_name(table: &str, index: &IndexDesign) -> String {
    let suffix = if index.unique { "key" } else { "idx" };
    format!("{table}_{}_{suffix}", index.columns.join("_"))
}

/// The statements that create the table: `CREATE TABLE`, then one
/// `CREATE INDEX` per index. Each is checked before it is returned.
pub fn create_table(design: &TableDesign, dialect: Dialect) -> Result<Vec<String>, Refused> {
    named("the table", &design.name)?;
    if let Some(schema) = &design.schema {
        named("the schema", schema)?;
    }
    if design.columns.is_empty() {
        return refuse("a table needs at least one column");
    }
    let mut seen = std::collections::HashSet::new();
    for column in &design.columns {
        named("every column", &column.name)?;
        if !seen.insert(column.name.as_str()) {
            return refuse(format!("there are two columns named {}", column.name));
        }
        check_type(&column.name, &column.data_type)?;
    }
    let known = |what: &str, names: &[String]| -> Result<(), Refused> {
        if names.is_empty() {
            return refuse(format!("{what} needs at least one column"));
        }
        for name in names {
            if !seen.contains(name.as_str()) {
                return refuse(format!("{what} names {name}, which is not a column"));
            }
        }
        Ok(())
    };

    let table = table_name(design);
    let mut lines = Vec::new();
    for column in &design.columns {
        let mut line = format!(
            "{} {}",
            quote_ident(&column.name, dialect),
            column.data_type.trim()
        );
        if !column.nullable || column.primary_key {
            line.push_str(" NOT NULL");
        }
        if let Some(default) = column.default.as_deref().filter(|d| !d.trim().is_empty()) {
            line.push_str(" DEFAULT ");
            line.push_str(&expression(
                &format!("the default of {}", column.name),
                default,
            )?);
        }
        lines.push(line);
    }
    let key: Vec<String> = design
        .columns
        .iter()
        .filter(|c| c.primary_key)
        .map(|c| c.name.clone())
        .collect();
    if !key.is_empty() {
        lines.push(format!("PRIMARY KEY ({})", list(&key, dialect)));
    }
    for fk in &design.foreign_keys {
        known("a foreign key", &fk.columns)?;
        named("a foreign key's table", &fk.ref_table)?;
        if fk.ref_columns.len() != fk.columns.len() {
            return refuse(format!(
                "the foreign key to {} needs one referred column per column",
                fk.ref_table
            ));
        }
        let referred = TableName {
            // SQLite refers to tables in the same file only, unqualified.
            schema: fk
                .ref_schema
                .clone()
                .filter(|s| !s.is_empty() && dialect != Dialect::Sqlite),
            name: fk.ref_table.clone(),
        };
        let mut line = String::new();
        if let Some(name) = fk.name.as_deref().filter(|n| !n.trim().is_empty()) {
            line.push_str(&format!("CONSTRAINT {} ", quote_ident(name, dialect)));
        }
        line.push_str(&format!(
            "FOREIGN KEY ({}) REFERENCES {} ({}){}",
            list(&fk.columns, dialect),
            qualified(&referred, dialect),
            list(&fk.ref_columns, dialect),
            on_delete(fk.on_delete)
        ));
        lines.push(line);
    }
    for check in &design.checks {
        let mut line = String::new();
        if let Some(name) = check.name.as_deref().filter(|n| !n.trim().is_empty()) {
            line.push_str(&format!("CONSTRAINT {} ", quote_ident(name, dialect)));
        }
        line.push_str(&format!(
            "CHECK ({})",
            expression("a check", &check.expression)?
        ));
        lines.push(line);
    }
    let create = format!(
        "CREATE TABLE {} (\n  {}\n)",
        qualified(&table, dialect),
        lines.join(",\n  ")
    );
    check_create_table(&create, &table, &design.columns, dialect)?;

    let mut statements = vec![create];
    let mut index_names = std::collections::HashSet::new();
    for index in &design.indexes {
        known("an index", &index.columns)?;
        let name = index
            .name
            .clone()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| index_name(&design.name, index));
        if !index_names.insert(name.clone()) {
            return refuse(format!("there are two indexes named {name}"));
        }
        let sql = format!(
            "CREATE {}INDEX {} ON {} ({})",
            if index.unique { "UNIQUE " } else { "" },
            quote_ident(&name, dialect),
            qualified(&table, dialect),
            list(&index.columns, dialect)
        );
        check_create_index(&sql, &table, dialect)?;
        statements.push(sql);
    }
    Ok(statements)
}

/// `CREATE SCHEMA`, checked.
pub fn create_schema(name: &str, dialect: Dialect) -> Result<String, Refused> {
    named("the schema", name)?;
    let sql = format!("CREATE SCHEMA {}", quote_ident(name, dialect));
    match parse_one(&sql, dialect)? {
        Ast::CreateSchema {
            schema_name: SchemaName::Simple(got),
            ..
        } if is_name(&got, &[name]) => Ok(sql),
        _ => refuse("the statement must create exactly that schema"),
    }
}

/// `CREATE DATABASE`, checked. SQLite has no such statement: a database
/// there is a new file.
pub fn create_database(name: &str, dialect: Dialect) -> Result<String, Refused> {
    named("the database", name)?;
    if dialect == Dialect::Sqlite {
        return refuse("an SQLite database is a file; create a new file instead");
    }
    let sql = format!("CREATE DATABASE {}", quote_ident(name, dialect));
    match parse_one(&sql, dialect)? {
        Ast::CreateDatabase { db_name, .. } if is_name(&db_name, &[name]) => Ok(sql),
        _ => refuse("the statement must create exactly that database"),
    }
}

fn parse_one(sql: &str, dialect: Dialect) -> Result<Ast, Refused> {
    let statements = Parser::parse_sql(parser_dialect(dialect).as_ref(), sql)
        .map_err(|err| Refused(format!("the statement does not parse: {err}")))?;
    match <[Ast; 1]>::try_from(statements) {
        Ok([one]) => Ok(one),
        Err(_) => refuse("exactly one statement is allowed"),
    }
}

fn is_name(got: &ObjectName, want: &[&str]) -> bool {
    got.0.len() == want.len()
        && got.0.iter().zip(want).all(|(part, want)| match part {
            ObjectNamePart::Identifier(ident) => ident.value == *want,
            ObjectNamePart::Function(_) => false,
        })
}

fn is_table(got: &ObjectName, table: &TableName, dialect: Dialect) -> bool {
    match &table.schema {
        Some(schema) if !(dialect == Dialect::Sqlite && schema == "main") => {
            is_name(got, &[schema, &table.name])
        }
        _ => is_name(got, &[&table.name]),
    }
}

fn check_create_table(
    sql: &str,
    table: &TableName,
    columns: &[ColumnDesign],
    dialect: Dialect,
) -> Result<(), Refused> {
    let Ast::CreateTable(create) = parse_one(sql, dialect)? else {
        return refuse("the statement must be a CREATE TABLE");
    };
    if !is_table(&create.name, table, dialect) {
        return refuse(format!(
            "the statement must create the table {}",
            table.name
        ));
    }
    if create.query.is_some() {
        return refuse("a table is created from its columns, not a query");
    }
    let got: Vec<&str> = create
        .columns
        .iter()
        .map(|c| c.name.value.as_str())
        .collect();
    let want: Vec<&str> = columns.iter().map(|c| c.name.as_str()).collect();
    if got != want {
        // A default or check that closed the column list early would show here.
        return refuse("the statement's columns are not the ones designed");
    }
    Ok(())
}

fn check_create_index(sql: &str, table: &TableName, dialect: Dialect) -> Result<(), Refused> {
    match parse_one(sql, dialect)? {
        Ast::CreateIndex(index) if is_table(&index.table_name, table, dialect) => Ok(()),
        _ => refuse("the statement must create an index on the new table"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(name: &str, data_type: &str) -> ColumnDesign {
        ColumnDesign {
            name: name.into(),
            data_type: data_type.into(),
            nullable: true,
            default: None,
            primary_key: false,
        }
    }

    fn orders(schema: Option<&str>) -> TableDesign {
        TableDesign {
            schema: schema.map(str::to_owned),
            name: "orders".into(),
            columns: vec![
                ColumnDesign {
                    primary_key: true,
                    nullable: false,
                    ..column("id", "bigint")
                },
                ColumnDesign {
                    nullable: false,
                    ..column("customer_id", "bigint")
                },
                ColumnDesign {
                    default: Some("0".into()),
                    ..column("total", "numeric(10, 2)")
                },
                ColumnDesign {
                    default: Some("CURRENT_TIMESTAMP".into()),
                    ..column("placed at", "timestamp")
                },
            ],
            indexes: vec![
                IndexDesign {
                    name: None,
                    columns: vec!["customer_id".into()],
                    unique: false,
                },
                IndexDesign {
                    name: Some("one order per moment".into()),
                    columns: vec!["customer_id".into(), "placed at".into()],
                    unique: true,
                },
            ],
            foreign_keys: vec![ForeignKeyDesign {
                name: Some("orders_customer_fk".into()),
                columns: vec!["customer_id".into()],
                ref_schema: schema.map(str::to_owned),
                ref_table: "customers".into(),
                ref_columns: vec!["id".into()],
                on_delete: OnDelete::Cascade,
            }],
            checks: vec![CheckDesign {
                name: None,
                expression: "total >= 0".into(),
            }],
        }
    }

    fn all(design: &TableDesign, dialect: Dialect) -> String {
        match create_table(design, dialect) {
            Ok(statements) => statements.join(";\n\n"),
            Err(err) => panic!("{err}"),
        }
    }

    #[test]
    fn postgres_table() {
        insta::assert_snapshot!(all(&orders(Some("sales")), Dialect::Postgres));
    }

    #[test]
    fn mysql_table() {
        insta::assert_snapshot!(all(&orders(None), Dialect::MySql));
    }

    #[test]
    fn sqlite_table() {
        insta::assert_snapshot!(all(&orders(Some("main")), Dialect::Sqlite));
    }

    #[test]
    fn databases_and_schemas() {
        assert_eq!(
            create_database("my \"app\"", Dialect::Postgres)
                .ok()
                .as_deref(),
            Some("CREATE DATABASE \"my \"\"app\"\"\"")
        );
        assert_eq!(
            create_database("shop", Dialect::MySql).ok().as_deref(),
            Some("CREATE DATABASE `shop`")
        );
        assert!(create_database("x", Dialect::Sqlite).is_err());
        assert_eq!(
            create_schema("sales", Dialect::Postgres).ok().as_deref(),
            Some("CREATE SCHEMA \"sales\"")
        );
        assert!(create_schema(" ", Dialect::Postgres).is_err());
    }

    #[test]
    fn what_the_user_types_cannot_escape_the_statement() {
        let attempt = |change: &dyn Fn(&mut TableDesign)| {
            let mut design = orders(Some("sales"));
            change(&mut design);
            create_table(&design, Dialect::Postgres)
        };
        assert!(attempt(&|d| d.columns[1].data_type = "int); drop table x; --".into()).is_err());
        assert!(attempt(&|d| d.columns[1].data_type = "text'".into()).is_err());
        assert!(attempt(&|d| d.columns[1].data_type = "numeric(10".into()).is_err());
        assert!(attempt(&|d| d.columns[2].default = Some("0); drop table x".into())).is_err());
        assert!(attempt(&|d| d.columns[2].default = Some("0, evil int".into())).is_err());
        assert!(attempt(&|d| d.checks[0].expression = "true) --".into()).is_err());
        // Names are quoted, so anything goes there.
        assert!(attempt(&|d| d.name = "x\"; drop table y; --".into()).is_ok());
    }

    #[test]
    fn mistakes_are_refused_by_name() {
        let attempt = |change: &dyn Fn(&mut TableDesign)| {
            let mut design = orders(Some("sales"));
            change(&mut design);
            create_table(&design, Dialect::Postgres)
                .err()
                .map(|e| e.0)
                .unwrap_or_default()
        };
        assert!(attempt(&|d| d.name = String::new()).contains("table needs a name"));
        assert!(attempt(&|d| d.columns.clear()).contains("at least one column"));
        assert!(attempt(&|d| d.columns[1].name = "id".into()).contains("two columns named id"));
        assert!(attempt(&|d| d.columns[1].data_type = String::new()).contains("needs a type"));
        assert!(
            attempt(&|d| d.indexes[0].columns = vec!["nope".into()])
                .contains("nope, which is not a column")
        );
        assert!(
            attempt(&|d| d.foreign_keys[0].ref_columns.clear()).contains("one referred column")
        );
        assert!(
            attempt(&|d| d.indexes[1].name = Some("orders_customer_id_idx".into()))
                .contains("two indexes")
        );
    }
}
