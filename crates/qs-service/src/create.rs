//! Creating databases, schemas and tables from what the user designed.
//!
//! The UI sends the design, never SQL. The statements are generated and
//! gated in `qs_sql::ddl`, shown for review, and generated again from the
//! same design when they run, so what runs is what was reviewed.

use qs_core::{Engine, Error, Result};
use qs_drivers::Connection;
use qs_sql::Dialect;
use qs_sql::ddl::{TableDesign, create_database, create_schema, create_table};
use serde::Deserialize;

use crate::edit::exec;

/// Something to create.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CreateObject {
    /// A database on the server.
    Database {
        /// Its name.
        name: String,
    },
    /// A schema in the session's database.
    Schema {
        /// Its name.
        name: String,
    },
    /// A table in the session's database.
    Table {
        /// What it is.
        design: TableDesign,
    },
}

/// The statements that create `object` on `engine`, in order.
pub fn plan(engine: Engine, object: &CreateObject) -> Result<Vec<String>> {
    let dialect = Dialect::for_engine(engine);
    let refused = |err: qs_sql::gate::Refused| Error::config(err.0);
    match object {
        CreateObject::Database { name } => {
            if !engine.has_databases() {
                return Err(Error::unsupported(format!(
                    "{} has no databases to create",
                    engine.display_name()
                )));
            }
            Ok(vec![create_database(name, dialect).map_err(refused)?])
        }
        CreateObject::Schema { name } => {
            if !engine.has_schemas() {
                return Err(Error::unsupported(format!(
                    "{} has no schemas to create",
                    engine.display_name()
                )));
            }
            Ok(vec![create_schema(name, dialect).map_err(refused)?])
        }
        CreateObject::Table { design } => create_table(design, dialect).map_err(refused),
    }
}

/// Runs `statements`: in one transaction where the engine can roll schema
/// changes back, one by one otherwise. A database is never created inside a
/// transaction, which Postgres refuses.
pub(crate) async fn apply(
    connection: &Connection,
    object: &CreateObject,
    statements: &[String],
) -> Result<()> {
    let engine = connection.engine();
    let atomic = engine.transactional_ddl() && !matches!(object, CreateObject::Database { .. });
    if !atomic {
        for sql in statements {
            exec(connection, sql).await?;
        }
        return Ok(());
    }
    exec(connection, "BEGIN").await?;
    for sql in statements {
        if let Err(err) = exec(connection, sql).await {
            if let Err(rollback) = exec(connection, "ROLLBACK").await {
                tracing::warn!("rolling back a create failed: {rollback}");
            }
            return Err(err);
        }
    }
    exec(connection, "COMMIT").await?;
    Ok(())
}
