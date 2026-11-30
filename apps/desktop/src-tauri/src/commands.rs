//! Commands the UI can invoke. Each one forwards to `qs-service`; none holds
//! logic of its own.
//!
//! Every command is `async`, so it runs on Tauri's tokio runtime rather than
//! the main thread: the service spawns tasks and the SQLite driver blocks a
//! worker, and neither may happen on the thread that draws the window.

use std::sync::Arc;

use qs_core::{ConnectionConfig, Error};
use qs_service::saved::HistoryRecorder;
use qs_service::{
    AppInfo, ColumnInfo, CopyFormat, CreateObject, DbObject, EditTarget, ExecuteOptions,
    ForeignKey, ObjectKind, Plan, ResultId, ResultInfo, RowEdit, RunEvent, RunId, Service,
    SessionId, SessionInfo, SortDirection,
};
use qs_store::Store;
use tauri::State;
use tauri::ipc::{Channel, Response};

type Result<T> = std::result::Result<T, Error>;

/// The app's name, version and known engines.
#[tauri::command]
pub fn app_info() -> AppInfo {
    qs_service::app_info()
}

/// Opens a session from a connection URL. A `password` given separately
/// replaces any in the URL, so it never has to be typed into one.
#[tauri::command]
pub async fn connect(
    service: State<'_, Service>,
    url: String,
    password: Option<String>,
) -> Result<SessionInfo> {
    let mut config = ConnectionConfig::from_url(&url)?;
    if password.is_some() {
        config.password = password;
    }
    service.connect(&config).await
}

/// Closes a session.
#[tauri::command]
pub async fn disconnect(service: State<'_, Service>, session: SessionId) -> Result<()> {
    service.disconnect(session);
    Ok(())
}

/// Starts running a script and returns its id. Events arrive on `on_event`.
/// The run is added to history, under `profile_id` and `database` when the
/// tab has them.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn run(
    service: State<'_, Service>,
    store: State<'_, Arc<Store>>,
    session: SessionId,
    script: String,
    row_cap: Option<u64>,
    profile_id: Option<String>,
    database: Option<String>,
    confirmed: Option<bool>,
    on_event: Channel<RunEvent>,
) -> Result<RunId> {
    let confirmed = confirmed.unwrap_or(false);
    let history = HistoryRecorder::new(Arc::clone(&store), profile_id, database, script.clone());
    service.start_run(
        session,
        script,
        ExecuteOptions { row_cap },
        confirmed,
        move |event| {
            history.observe(&event);
            if let Err(err) = on_event.send(event) {
                tracing::warn!("a run event could not be delivered: {err}");
            }
        },
    )
}

/// Cancels a run.
#[tauri::command]
pub async fn cancel_run(service: State<'_, Service>, run: RunId) -> Result<()> {
    service.cancel(run);
    Ok(())
}

/// A page of rows, as raw bytes the UI decodes (`src/ipc/page.ts`).
#[tauri::command]
pub async fn fetch_page(
    service: State<'_, Service>,
    result: ResultId,
    offset: u64,
    count: u32,
) -> Result<Response> {
    service.page(result, offset, count).map(Response::new)
}

/// A result's columns, row count and size.
#[tauri::command]
pub async fn result_info(service: State<'_, Service>, result: ResultId) -> Result<ResultInfo> {
    service.result_info(result)
}

/// Sorts a finished result by a column, or restores arrival order when
/// `column` is null.
#[tauri::command]
pub async fn sort_result(
    service: State<'_, Service>,
    result: ResultId,
    column: Option<usize>,
    direction: Option<SortDirection>,
) -> Result<()> {
    let by = column.map(|c| (c, direction.unwrap_or(SortDirection::Ascending)));
    service.sort_result(result, by)
}

/// Rows of a result as text, for the clipboard.
#[tauri::command]
pub async fn copy_rows(
    service: State<'_, Service>,
    result: ResultId,
    offset: u64,
    count: u64,
    columns: Vec<usize>,
    format: CopyFormat,
) -> Result<String> {
    service.copy_rows(result, offset, count, &columns, format)
}

/// Whether a result's rows can be edited, and how rows are named.
#[tauri::command]
pub async fn edit_target(service: State<'_, Service>, result: ResultId) -> Result<EditTarget> {
    service.edit_target(result).await
}

/// The statements edits would run, without running them.
#[tauri::command]
pub async fn preview_edits(
    service: State<'_, Service>,
    result: ResultId,
    edits: Vec<RowEdit>,
) -> Result<Vec<String>> {
    service.preview_edits(result, &edits).await
}

/// Runs edits in one transaction; nothing is saved unless every change hits
/// exactly one row.
#[tauri::command]
pub async fn apply_edits(
    service: State<'_, Service>,
    result: ResultId,
    edits: Vec<RowEdit>,
) -> Result<Vec<String>> {
    service.apply_edits(result, &edits).await
}

/// The filter bar's query for a table, checked by the filter gate.
#[tauri::command]
pub async fn filter_query(
    engine: qs_core::Engine,
    schema: Option<String>,
    table: String,
    filter: String,
) -> Result<String> {
    qs_service::filter_query(engine, schema.as_deref(), &table, &filter)
}

/// The most frequent values of a column (from its first rows), for
/// suggesting values while a condition is typed.
#[tauri::command]
pub async fn column_values(
    service: State<'_, Service>,
    session: SessionId,
    schema: Option<String>,
    table: String,
    column: String,
) -> Result<Vec<String>> {
    service
        .column_values(session, schema.as_deref(), &table, &column)
        .await
}

/// Frees a result.
#[tauri::command]
pub async fn close_result(service: State<'_, Service>, result: ResultId) -> Result<()> {
    service.close_result(result);
    Ok(())
}

/// The databases on a session's server.
#[tauri::command]
pub async fn list_databases(
    service: State<'_, Service>,
    session: SessionId,
) -> Result<Vec<String>> {
    service.databases(session).await
}

/// The schemas in a session's database.
#[tauri::command]
pub async fn list_schemas(service: State<'_, Service>, session: SessionId) -> Result<Vec<String>> {
    service.schemas(session).await
}

/// The objects in a schema.
#[tauri::command]
pub async fn list_objects(
    service: State<'_, Service>,
    session: SessionId,
    schema: String,
) -> Result<Vec<DbObject>> {
    service.objects(session, &schema).await
}

/// The columns of a table or view.
#[tauri::command]
pub async fn list_columns(
    service: State<'_, Service>,
    session: SessionId,
    schema: String,
    table: String,
) -> Result<Vec<ColumnInfo>> {
    service.columns(session, &schema, &table).await
}

/// The foreign keys starting or ending in a schema.
#[tauri::command]
pub async fn list_foreign_keys(
    service: State<'_, Service>,
    session: SessionId,
    schema: String,
) -> Result<Vec<ForeignKey>> {
    service.foreign_keys(session, &schema).await
}

/// How the server would run a statement, without running it.
#[tauri::command]
pub async fn explain(
    service: State<'_, Service>,
    session: SessionId,
    statement: String,
) -> Result<Plan> {
    service.explain(session, &statement).await
}

/// The statements that would create `object`, for review. Nothing runs.
#[tauri::command]
pub async fn plan_create(
    service: State<'_, Service>,
    session: SessionId,
    object: CreateObject,
) -> Result<Vec<String>> {
    service.plan_create(session, &object)
}

/// Creates `object` from statements generated again from it, and returns
/// them.
#[tauri::command]
pub async fn create_object(
    service: State<'_, Service>,
    session: SessionId,
    object: CreateObject,
) -> Result<Vec<String>> {
    service.create(session, &object).await
}

/// The sample shop database, made in the data directory the first time it
/// is asked for, and its path.
#[tauri::command]
pub async fn sample_database(store: State<'_, Arc<Store>>) -> Result<std::path::PathBuf> {
    let path = store.dir().root().join("sample").join("shop.db");
    if !path.exists() {
        qs_service::sample::create(&path).await?;
    }
    Ok(path)
}

/// Creates an empty SQLite database file at `path`, which must not exist.
/// An empty file is a valid empty database.
#[tauri::command]
pub async fn create_sqlite_file(path: std::path::PathBuf) -> Result<()> {
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map(drop)
        .map_err(|err| match err.kind() {
            std::io::ErrorKind::AlreadyExists => {
                Error::config(format!("{} already exists", path.display()))
            }
            _ => Error::storage(format!("cannot create {}: {err}", path.display())),
        })
}

/// The SQL that creates an object.
#[tauri::command]
pub async fn object_ddl(
    service: State<'_, Service>,
    session: SessionId,
    schema: String,
    name: String,
    kind: ObjectKind,
) -> Result<String> {
    service.ddl(session, &schema, &name, kind).await
}

/// Where the statement under the editor cursor starts and ends, in UTF-16
/// offsets.
#[tauri::command]
pub async fn statement_at(
    script: String,
    engine: qs_core::Engine,
    cursor: usize,
) -> Result<Option<qs_service::StatementRange>> {
    Ok(qs_service::statement_at(&script, engine, cursor))
}
