//! Linked-query commands: one SQL query across several saved connections.

use std::sync::Arc;

use qs_core::Error;
use qs_service::linked::{LinkedId, LinkedInfo, LinkedPlan, source};
use qs_service::saved::{self, HistoryRecorder};
use qs_service::{ExecuteOptions, RunEvent, RunId, Service};
use qs_store::{LinkedSource, Store};
use tauri::State;
use tauri::ipc::Channel;

type Result<T> = std::result::Result<T, Error>;

/// Opens read-only connections to every source. A source whose password is
/// not saved (and was not typed this run) fails with `PasswordNeeded`,
/// naming the connection.
#[tauri::command]
pub async fn open_linked(
    service: State<'_, Service>,
    store: State<'_, Arc<Store>>,
    sources: Vec<LinkedSource>,
) -> Result<LinkedInfo> {
    let mut resolved = Vec::with_capacity(sources.len());
    for spec in sources {
        let config =
            saved::connection_config(&store, &spec.profile_id, spec.database, None).await?;
        resolved.push(source(spec.alias, config));
    }
    service.open_linked(resolved).await
}

/// Starts a linked query and returns its run id; events arrive on
/// `on_event`. It is added to history without a connection.
#[tauri::command]
pub async fn run_linked(
    service: State<'_, Service>,
    store: State<'_, Arc<Store>>,
    id: LinkedId,
    sql: String,
    row_cap: Option<u64>,
    on_event: Channel<RunEvent>,
) -> Result<RunId> {
    let history = HistoryRecorder::new(Arc::clone(&store), None, None, sql.clone());
    service.start_linked_run(id, sql, ExecuteOptions { row_cap }, move |event| {
        history.observe(&event);
        if let Err(err) = on_event.send(event) {
            tracing::warn!("a run event could not be delivered: {err}");
        }
    })
}

/// A linked query's plan, and what each source would be sent.
#[tauri::command]
pub async fn explain_linked(
    service: State<'_, Service>,
    id: LinkedId,
    sql: String,
) -> Result<LinkedPlan> {
    service.explain_linked(id, &sql).await
}

/// Closes a linked query's connections.
#[tauri::command]
pub async fn close_linked(service: State<'_, Service>, id: LinkedId) -> Result<()> {
    service.close_linked(id);
    Ok(())
}
