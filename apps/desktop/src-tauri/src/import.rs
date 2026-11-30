//! Commands for importing connections saved by other clients. Each forwards
//! to `qs-io`, which reads the files and saves profiles through `qs-store`.

use std::sync::Arc;

use qs_core::Error;
use qs_io::import::{self, Imported, Scan, Source, SourceInfo};
use qs_store::Store;
use tauri::State;

type Result<T> = std::result::Result<T, Error>;

fn supported(engine: qs_core::Engine) -> bool {
    qs_service::EngineInfo::of(engine).available
}

/// The clients Quicksilver can import from, and which are on this machine.
#[tauri::command]
pub async fn import_sources() -> Result<Vec<SourceInfo>> {
    Ok(import::sources())
}

/// The connections `source` has saved on this machine, for the user to pick
/// from. It never includes a password.
#[tauri::command]
pub async fn import_scan(store: State<'_, Arc<Store>>, source: Source) -> Result<Scan> {
    Ok(import::scan(source, &store.profiles(), &supported))
}

/// Imports the connections of `source` named by `keys` (from
/// [`import_scan`]), with their saved passwords when `passwords` is set.
/// The files are read again here, so passwords never pass through the UI.
#[tauri::command]
pub async fn import_connections(
    store: State<'_, Arc<Store>>,
    source: Source,
    keys: Vec<String>,
    passwords: bool,
) -> Result<Imported> {
    Ok(import::import(&store, source, &keys, passwords, &supported))
}
