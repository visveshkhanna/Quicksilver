//! The Tauri shell. It stays thin: each command forwards to `qs-service` or
//! `qs-store`, which hold the logic and the tests.

mod agents;
mod bridge;
mod chat;
mod commands;
mod import;
mod linked;
mod logs;
mod saved;

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use qs_store::{Channel, DataDir, EncryptedFile, Store};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};

/// Set once the UI has agreed to quit, so the exit it asks for goes through.
static QUITTING: AtomicBool = AtomicBool::new(false);

/// When the last close or quit was asked for, in milliseconds since the epoch.
static ASKED_MS: AtomicU64 = AtomicU64::new(0);

/// Whether to ask the UI before closing. A second request within three
/// seconds goes through regardless, so a UI that cannot answer never traps
/// the window open.
fn ask_first() -> bool {
    if QUITTING.load(Ordering::SeqCst) {
        return false;
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX));
    let before = ASKED_MS.swap(now, Ordering::SeqCst);
    now.saturating_sub(before) > 3_000
}

/// Quits the app. The UI calls this once it has saved what it holds and the
/// user has agreed to lose unsaved row changes.
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Keeps the log writer running until the app exits.
struct LogGuard(
    #[allow(dead_code)] std::sync::Mutex<Option<tracing_appender::non_blocking::WorkerGuard>>,
);

/// Shows the log folder in the OS file manager.
#[tauri::command]
fn open_log_folder(store: tauri::State<'_, Arc<Store>>) -> Result<(), qs_core::Error> {
    logs::reveal(&logs::dir(store.dir().root()))
        .map_err(|err| qs_core::Error::internal(format!("could not open the log folder: {err}")))
}

/// The project's pages the app links to. Only these open: the UI names one,
/// it never passes a URL.
const LINKS: &[(&str, &str)] = &[
    ("repo", "https://github.com/visveshkhanna/Quicksilver"),
    (
        "releases",
        "https://github.com/visveshkhanna/Quicksilver/releases",
    ),
    (
        "issues",
        "https://github.com/visveshkhanna/Quicksilver/issues/new",
    ),
    (
        "license",
        "https://github.com/visveshkhanna/Quicksilver/blob/main/LICENSE",
    ),
];

/// Opens one of [`LINKS`] in the default browser.
#[tauri::command]
fn open_link(which: String) -> Result<(), qs_core::Error> {
    let url = LINKS
        .iter()
        .find(|(name, _)| *name == which)
        .map(|(_, url)| *url)
        .ok_or_else(|| qs_core::Error::config(format!("no link named {which:?}")))?;
    let mut command = if cfg!(target_os = "macos") {
        std::process::Command::new("open")
    } else if cfg!(windows) {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else {
        std::process::Command::new("xdg-open")
    };
    command
        .arg(url)
        .spawn()
        .map(drop)
        .map_err(|err| qs_core::Error::internal(format!("could not open {url}: {err}")))
}

/// The app menu: the platform's usual one, with About opening Quicksilver's
/// own About window (version, updates, links) and Check for Updates beside
/// it. Both are handled in the UI, through the `menu` event.
fn app_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind};
    let menu = Menu::default(app)?;
    if cfg!(target_os = "macos")
        && let Some(MenuItemKind::Submenu(first)) = menu.items()?.into_iter().next()
    {
        // The default app menu starts with the system About item, then a
        // separator, which now follows Check for Updates.
        first.remove_at(0)?;
        first.insert(
            &MenuItem::with_id(app, "about", "About Quicksilver", true, None::<&str>)?,
            0,
        )?;
        first.insert(
            &MenuItem::with_id(
                app,
                "check-updates",
                "Check for Updates…",
                true,
                None::<&str>,
            )?,
            1,
        )?;
    }
    Ok(menu)
}

/// Writes an error the UI showed into the log, so a bug report has it.
#[tauri::command]
fn log_ui_error(message: String) {
    tracing::warn!(target: "ui", "{message}");
}

/// `quicksilver mcp`: the stdio bridge to a running app's MCP server.
pub fn mcp_bridge() -> i32 {
    qs_net::tls::install_default_provider();
    bridge::run()
}

/// Builds and runs the app until its last window closes.
pub fn run() {
    // The updater's HTTP client needs a TLS provider chosen for it.
    qs_net::tls::install_default_provider();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(qs_service::Service::new())
        .menu(app_menu)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if matches!(id, "about" | "check-updates") {
                let _ = tauri::Emitter::emit(app, "menu", id);
            }
        })
        .setup(|app| {
            let channel = Channel::current();
            let dir = DataDir::for_channel(&app.path().app_data_dir()?, channel);
            // Kept for the life of the app; dropping it stops the log writer.
            if let Some(guard) = logs::init(dir.root()) {
                app.manage(LogGuard(std::sync::Mutex::new(Some(guard))));
            }
            let (secrets, password_notices) = EncryptedFile::open(&dir)?;
            let store = Store::open(dir, Box::new(secrets))?.with_notices(password_notices);
            for notice in store.notices() {
                tracing::warn!("{notice:?}");
            }
            let store = Arc::new(store);
            app.manage(Arc::clone(&store));
            // AI agents: the MCP server, started now if the user turned it on.
            let service = app.state::<qs_service::Service>().inner().clone();
            let mcp = Arc::new(agents::Mcp::new(app.handle(), service, Arc::clone(&store)));
            app.manage(Arc::clone(&mcp));
            app.manage(Arc::new(chat::ChatHub::new(mcp.agents(), store)));
            tauri::async_runtime::spawn(async move { mcp.apply().await });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            open_log_folder,
            open_link,
            saved::profile_usage,
            agents::mcp_status,
            agents::mcp_set_enabled,
            agents::mcp_new_token,
            agents::agent_answer,
            agents::mcp_set_rules,
            agents::agent_forget,
            log_ui_error,
            commands::connect,
            commands::column_values,
            commands::disconnect,
            commands::run,
            commands::cancel_run,
            commands::fetch_page,
            commands::result_info,
            commands::close_result,
            commands::sort_result,
            commands::copy_rows,
            commands::edit_target,
            commands::preview_edits,
            commands::apply_edits,
            commands::filter_query,
            commands::list_databases,
            commands::list_schemas,
            commands::list_objects,
            commands::list_columns,
            commands::list_foreign_keys,
            commands::explain,
            commands::object_ddl,
            commands::plan_create,
            commands::create_object,
            commands::create_sqlite_file,
            commands::sample_database,
            commands::statement_at,
            linked::open_linked,
            chat::chat_agents,
            chat::chat_start,
            chat::chat_send,
            chat::chat_interrupt,
            chat::chat_close,
            linked::run_linked,
            linked::explain_linked,
            linked::close_linked,
            saved::store_notices,
            saved::list_profiles,
            saved::create_profile,
            saved::update_profile,
            saved::delete_profile,
            saved::connect_profile,
            saved::refresh_catalog,
            saved::index_database,
            saved::catalog,
            saved::history,
            saved::clear_history,
            saved::saved_queries,
            saved::save_query,
            saved::reorder_queries,
            saved::query_ran,
            saved::delete_query,
            saved::notes,
            saved::chats,
            saved::chat,
            saved::save_chat,
            saved::delete_chat,
            saved::links,
            saved::save_link,
            saved::delete_link,
            saved::save_note,
            saved::keep_note,
            saved::delete_note,
            saved::buffers,
            saved::save_buffer,
            saved::delete_buffer,
            saved::get_layout,
            saved::set_layout,
            saved::test_connection,
            saved::parse_url,
            import::import_sources,
            import::import_scan,
            import::import_connections,
            quit_app,
        ])
        // Closing the window or quitting (Cmd+Q) asks the UI first: it saves
        // tab text still waiting and asks before unsaved row changes are lost,
        // then calls `quit_app`.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && ask_first()
            {
                api.prevent_close();
                let _ = window.emit("quit-requested", ());
            }
        })
        .build(tauri::generate_context!())
        .unwrap_or_else(|err| {
            eprintln!("Quicksilver failed to start: {err}");
            std::process::exit(1);
        })
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, code, .. } = event
                && code.is_none()
                && !app.webview_windows().is_empty()
                && ask_first()
            {
                api.prevent_exit();
                let _ = app.emit("quit-requested", ());
            }
        });
}
