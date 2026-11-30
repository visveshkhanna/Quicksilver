//! The sample database offered on first run: a small shop in SQLite, made
//! from a script (no data file ships with the app), so anyone can try
//! Quicksilver before connecting to their own databases.

use std::path::Path;

use qs_core::{ConnectionConfig, Engine, Error, Result};
use qs_drivers::Connection;

use crate::edit::exec;

/// The script that builds it: tables with keys and checks, a view, and a
/// few thousand rows, the same every time.
const SHOP: &str = include_str!("sample/shop.sql");

/// Creates the sample shop at `path`, which must not exist yet. A
/// half-made file is removed if the script fails.
pub async fn create(path: &Path) -> Result<()> {
    if path.exists() {
        return Err(Error::config(format!("{} already exists", path.display())));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| {
            Error::storage(format!("could not create {}: {err}", parent.display()))
        })?;
    }
    let mut config = ConnectionConfig::new(Engine::Sqlite);
    config.path = Some(path.to_path_buf());
    config.options.insert("create".into(), "true".into());
    let made = async {
        let connection = Connection::connect(&config).await?;
        exec(&connection, SHOP).await.map(drop)
    }
    .await;
    if made.is_err() {
        let _ = std::fs::remove_file(path);
    }
    made
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Service;

    #[tokio::test(flavor = "multi_thread")]
    async fn the_sample_shop_has_related_tables_full_of_rows() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("sample.db");
        create(&path).await.expect("created");
        assert!(create(&path).await.is_err(), "never overwrites");

        let mut config = ConnectionConfig::new(Engine::Sqlite);
        config.path = Some(path);
        let service = Service::new();
        let session = service.connect(&config).await.expect("connects").id;
        let names: Vec<String> = service
            .objects(session, "main")
            .await
            .expect("objects")
            .into_iter()
            .map(|o| o.name)
            .collect();
        for table in [
            "customers",
            "products",
            "orders",
            "order_items",
            "customer_revenue",
        ] {
            assert!(names.iter().any(|n| n == table), "{table} in {names:?}");
        }
        let fks = service
            .foreign_keys(session, "main")
            .await
            .expect("foreign keys");
        assert!(fks.len() >= 3, "{fks:?}");
    }
}
