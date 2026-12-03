//! AI agents in the app: the MCP server's settings (`mcp.json` in the data
//! directory, readable only by the user), starting and stopping it, and
//! passing what agents do to the UI as events.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use qs_core::Error;
use qs_mcp::{Activity, Agents, App, Approval, Rules, SeenClient, Show};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

/// The port the server listens on unless told otherwise.
pub const DEFAULT_PORT: u16 = 47_817;

/// What `mcp.json` holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    /// Whether the server runs.
    pub enabled: bool,
    /// The loopback port.
    pub port: u16,
    /// The bearer token clients send.
    pub token: String,
    /// What agents may do.
    #[serde(default)]
    pub rules: Rules,
}

impl Settings {
    fn path(root: &Path) -> PathBuf {
        root.join("mcp.json")
    }

    /// The saved settings, or new ones (off, with a fresh token).
    pub fn load(root: &Path) -> Settings {
        std::fs::read(Self::path(root))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_else(|| Settings {
                enabled: false,
                port: DEFAULT_PORT,
                token: new_token(),
                rules: Rules::default(),
            })
    }

    fn save(&self, root: &Path) -> Result<(), Error> {
        let path = Self::path(root);
        let text = serde_json::to_vec_pretty(self).map_err(|e| Error::internal(e.to_string()))?;
        std::fs::write(&path, text)
            .map_err(|e| Error::storage(format!("could not write {}: {e}", path.display())))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }
}

pub(crate) fn new_token() -> String {
    let mut bytes = [0u8; 24];
    if getrandom::fill(&mut bytes).is_err() {
        // A token from the clock is weak, but the server is loopback only.
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        return format!("qs-{now:x}");
    }
    format!(
        "qs-{}",
        bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
    )
}

/// The server's state, managed by Tauri.
pub struct Mcp {
    root: PathBuf,
    agents: Arc<Agents>,
    settings: Mutex<Settings>,
    running: tokio::sync::Mutex<Option<qs_mcp::server::Running>>,
    error: Mutex<Option<String>>,
}

/// What the UI shows in the Agents dialog.
#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    /// Whether the server should run.
    pub enabled: bool,
    /// Whether it does.
    pub running: bool,
    /// Its address, for HTTP clients.
    pub url: String,
    /// The bearer token.
    pub token: String,
    /// This executable, for clients that start a command (`quicksilver mcp`).
    pub command: String,
    /// Why it is not running, when it should be.
    pub error: Option<String>,
    /// What agents may do.
    pub rules: Rules,
    /// The agents that have connected, most recent first.
    pub clients: Vec<SeenClient>,
}

/// Sends what agents do to the UI as events.
struct Events(AppHandle);

impl App for Events {
    fn activity(&self, activity: Activity) {
        let _ = self.0.emit("agent-activity", activity);
    }
    fn show(&self, show: Show) {
        let _ = self.0.emit("agent-show", show);
    }
    fn ask(&self, approval: Approval) {
        let _ = self.0.emit("agent-approval", approval);
    }
    fn clients(&self, clients: Vec<SeenClient>) {
        let _ = self.0.emit("agent-clients", clients);
    }
    fn note(&self, note: qs_store::Note) {
        let _ = self.0.emit("agent-note", note);
    }
}

impl Mcp {
    /// The agents over the app's service and store, with the saved settings.
    pub fn new(app: &AppHandle, service: qs_service::Service, store: Arc<qs_store::Store>) -> Mcp {
        let root = store.dir().root().to_path_buf();
        let agents = Agents::new(service, store, Arc::new(Events(app.clone())));
        let settings = Settings::load(&root);
        agents.set_rules(settings.rules.clone());
        agents.remember_clients_in(root.join("agents.json"));
        Mcp {
            settings: Mutex::new(settings),
            root,
            agents,
            running: tokio::sync::Mutex::new(None),
            error: Mutex::new(None),
        }
    }

    /// The agents, for the chat's own server.
    pub fn agents(&self) -> Arc<Agents> {
        self.agents.clone()
    }

    fn settings(&self) -> Settings {
        self.settings
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    /// Starts or stops the server to match the settings.
    pub async fn apply(&self) {
        let settings = self.settings();
        let mut running = self.running.lock().await;
        if let Some(server) = running.take() {
            server.stop();
        }
        *self.error.lock().unwrap_or_else(|p| p.into_inner()) = None;
        if !settings.enabled {
            return;
        }
        match qs_mcp::server::serve(self.agents.clone(), settings.port, settings.token).await {
            Ok(server) => *running = Some(server),
            Err(err) => {
                let message = if err.kind() == std::io::ErrorKind::AddrInUse {
                    format!("port {} is in use by another program", settings.port)
                } else {
                    err.to_string()
                };
                tracing::warn!("the MCP server could not start: {message}");
                *self.error.lock().unwrap_or_else(|p| p.into_inner()) = Some(message);
            }
        }
    }

    async fn status(&self) -> McpStatus {
        let settings = self.settings();
        McpStatus {
            enabled: settings.enabled,
            running: self.running.lock().await.is_some(),
            url: format!("http://127.0.0.1:{}/mcp", settings.port),
            token: settings.token,
            command: std::env::current_exe()
                .map(|p| p.display().to_string())
                .unwrap_or_default(),
            error: self.error.lock().unwrap_or_else(|p| p.into_inner()).clone(),
            rules: settings.rules,
            clients: self.agents.clients(),
        }
    }

    fn update(&self, change: impl FnOnce(&mut Settings)) -> Result<(), Error> {
        let mut settings = self.settings.lock().unwrap_or_else(|p| p.into_inner());
        change(&mut settings);
        settings.save(&self.root)
    }
}

/// The server's settings and state.
#[tauri::command]
pub async fn mcp_status(mcp: State<'_, Arc<Mcp>>) -> Result<McpStatus, Error> {
    Ok(mcp.status().await)
}

/// Turns the server on or off.
#[tauri::command]
pub async fn mcp_set_enabled(mcp: State<'_, Arc<Mcp>>, enabled: bool) -> Result<McpStatus, Error> {
    mcp.update(|s| s.enabled = enabled)?;
    mcp.apply().await;
    Ok(mcp.status().await)
}

/// Replaces the token, so clients set up with the old one stop working.
#[tauri::command]
pub async fn mcp_new_token(mcp: State<'_, Arc<Mcp>>) -> Result<McpStatus, Error> {
    mcp.update(|s| s.token = new_token())?;
    mcp.apply().await;
    Ok(mcp.status().await)
}

/// Replaces what agents may do; it applies to their next call.
#[tauri::command]
pub async fn mcp_set_rules(mcp: State<'_, Arc<Mcp>>, rules: Rules) -> Result<McpStatus, Error> {
    mcp.update(|s| s.rules = rules.clone())?;
    mcp.agents.set_rules(rules);
    Ok(mcp.status().await)
}

/// Forgets an agent from the list of those seen.
#[tauri::command]
pub async fn agent_forget(mcp: State<'_, Arc<Mcp>>, id: String) -> Result<McpStatus, Error> {
    mcp.agents.forget_client(&id);
    Ok(mcp.status().await)
}

/// The user's answer to an agent's proposed write.
#[tauri::command]
pub async fn agent_answer(mcp: State<'_, Arc<Mcp>>, id: u64, approved: bool) -> Result<(), Error> {
    mcp.agents.answer(id, approved);
    Ok(())
}
