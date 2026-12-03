//! Quicksilver's MCP server: what AI agents (Claude Code, Cursor and the
//! like) may see and do through Quicksilver, and how they are kept safe.
//!
//! - **Off until turned on.** A connection is invisible to agents unless its
//!   profile says [`AgentAccess::ReadOnly`] or [`AgentAccess::AskForWrites`].
//! - **Reads on a read-only session.** Every agent query runs on a session of
//!   its own that the database itself keeps read-only (SQLite opens the file
//!   read-only, Postgres starts every transaction read-only), whatever the
//!   statement claims to be.
//! - **Writes only with the user.** With [`AgentAccess::AskForWrites`], an
//!   agent may propose a write: Quicksilver shows the statements and runs
//!   them only if the user approves.
//! - **Budgets.** Agents see at most [`MAX_ROWS`] rows a query, after a
//!   statement timeout; values from columns that look personal are masked
//!   unless the connection allows them.
//! - **In plain sight.** Every query an agent runs is shown live in the app
//!   (its rows in the grid, from the same result) and kept in history under
//!   the agent's name.
//!
//! [`Agents`] holds the logic; [`server`] serves it over Streamable HTTP.

pub mod server;
mod tools;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use qs_core::{Error, Result};
use qs_service::{ResultId, Service, SessionId};
use qs_store::{AgentAccess, Profile, Store};
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

pub use tools::{TOOLS, ToolSpec};

/// Now, in Unix milliseconds.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// The most rows an agent receives from one query, whatever the rules say.
pub const MAX_ROWS: u64 = 1000;
/// Rows an agent receives when it does not say.
pub const DEFAULT_ROWS: u64 = 200;
/// How long an agent's query may run before it is cancelled.
pub const QUERY_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a proposed write waits for the user.
pub const APPROVAL_TIMEOUT: Duration = Duration::from_secs(300);
/// Rows kept in the app's result for an agent's query (it shows more than
/// the agent is sent).
const APP_ROWS: u64 = 10_000;

/// An agent's query, for the app to show live: its rows are in the results
/// named here, kept by the [`Service`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, rename = "AgentActivity")]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    /// The agent, as its client names itself (`Claude Code`).
    pub agent: String,
    /// What the agent said the query is for, if anything.
    pub title: Option<String>,
    /// The connection.
    pub profile_id: String,
    /// The database it ran in.
    pub database: Option<String>,
    /// The script, as run.
    pub sql: String,
    /// The results it produced, one per statement that returned rows.
    #[ts(type = "number[]")]
    pub result_ids: Vec<ResultId>,
    /// Rows returned, or changed by an approved write.
    #[ts(type = "number")]
    pub rows: u64,
    /// How long it took.
    #[ts(type = "number")]
    pub elapsed_ms: u64,
    /// Why it failed, if it did.
    pub error: Option<String>,
    /// Set for a linked query: the sources it read. `profile_id` is then the
    /// first source's, and `database` is unused.
    pub linked: Option<Vec<qs_store::LinkedSource>>,
}

/// An agent asking to show something in the app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, rename = "AgentShow")]
#[serde(rename_all = "camelCase")]
pub struct Show {
    /// The agent.
    pub agent: String,
    /// The tab's title.
    pub title: Option<String>,
    /// The connection.
    pub profile_id: String,
    /// The database.
    pub database: Option<String>,
    /// The SQL to put in the tab.
    pub sql: String,
    /// Whether the app may run it: only when it only reads.
    pub run: bool,
}

/// An agent proposing a write, for the user to approve or decline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export, rename = "AgentApproval")]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    /// Answer with [`Agents::answer`] and this id.
    #[ts(type = "number")]
    pub id: u64,
    /// The agent.
    pub agent: String,
    /// The connection.
    pub profile_id: String,
    /// The database.
    pub database: Option<String>,
    /// The statements that would run, in order.
    pub statements: Vec<String>,
    /// Why, in the agent's words.
    pub reason: Option<String>,
}

/// One of the user's rules: a kind of thing agents may do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rule {
    /// Always allowed (listing the connections agents may use).
    Always,
    /// Search tables, describe them and follow their foreign keys.
    Schema,
    /// Run read-only queries and explain them.
    Queries,
    /// Read the query history.
    History,
    /// Read and run favourites.
    Favourites,
    /// Save favourites for the user.
    SaveFavourites,
    /// Open tabs in the app.
    OpenTabs,
    /// Propose writes for the user to approve.
    ProposeWrites,
    /// Read the user's notes.
    Notes,
    /// Suggest notes for the user to keep.
    SuggestNotes,
}

impl Rule {
    /// What it allows, after "the user does not let agents".
    pub fn what(self) -> &'static str {
        match self {
            Rule::Always => "list connections",
            Rule::Schema => "read the schema",
            Rule::Queries => "run queries",
            Rule::History => "read the query history",
            Rule::Favourites => "use favourites",
            Rule::SaveFavourites => "save favourites",
            Rule::OpenTabs => "open tabs in Quicksilver",
            Rule::ProposeWrites => "propose changes",
            Rule::Notes => "read notes",
            Rule::SuggestNotes => "suggest notes",
        }
    }
}

/// What the user lets agents do, on every connection open to them. Each
/// connection then says whether agents may use it at all, and whether they
/// may propose writes there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, rename = "AgentRules")]
#[serde(rename_all = "camelCase", default)]
pub struct Rules {
    /// Search tables, describe them and follow their foreign keys.
    pub schema: bool,
    /// Run read-only queries and explain them.
    pub queries: bool,
    /// Read the query history.
    pub history: bool,
    /// Read and run favourites.
    pub favourites: bool,
    /// Save favourites for the user.
    pub save_favourites: bool,
    /// Open tabs in Quicksilver.
    pub open_tabs: bool,
    /// Propose writes, on connections that ask for them.
    pub propose_writes: bool,
    /// Read the user's notes about connections and tables.
    pub notes: bool,
    /// Suggest notes, which the user keeps or dismisses.
    pub suggest_notes: bool,
    /// The most rows an agent receives from one query (at most [`MAX_ROWS`]).
    #[ts(type = "number")]
    pub max_rows: u64,
}

impl Default for Rules {
    fn default() -> Rules {
        Rules {
            schema: true,
            queries: true,
            history: true,
            favourites: true,
            save_favourites: true,
            open_tabs: true,
            propose_writes: true,
            notes: true,
            suggest_notes: true,
            max_rows: MAX_ROWS,
        }
    }
}

impl Rules {
    /// Whether `rule` is allowed.
    pub fn allows(&self, rule: Rule) -> bool {
        match rule {
            Rule::Always => true,
            Rule::Schema => self.schema,
            Rule::Queries => self.queries,
            Rule::History => self.history,
            Rule::Favourites => self.favourites,
            Rule::SaveFavourites => self.save_favourites,
            Rule::OpenTabs => self.open_tabs,
            Rule::ProposeWrites => self.propose_writes,
            Rule::Notes => self.notes,
            Rule::SuggestNotes => self.suggest_notes,
        }
    }
}

/// The MCP clients Quicksilver gives a setup for, by the id in their URL
/// (`/c/<id>/mcp`), so each is named exactly however it describes itself.
pub const KNOWN_CLIENTS: &[(&str, &str)] = &[
    ("claude-code", "Claude Code"),
    ("cursor", "Cursor"),
    ("vscode", "VS Code"),
    ("windsurf", "Windsurf"),
    ("codex", "Codex"),
    ("gemini-cli", "Gemini CLI"),
    ("claude-desktop", "Claude Desktop"),
];

/// An agent that has connected.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export, rename = "AgentClient")]
#[serde(rename_all = "camelCase")]
pub struct SeenClient {
    /// Its id: from its URL when set up from Quicksilver, else from its name.
    pub id: String,
    /// The name it is shown under.
    pub name: String,
    /// The MCP client it says it is (`claude-code 2.1.4`).
    pub client: Option<String>,
    /// When it first connected, in Unix milliseconds.
    #[ts(type = "number")]
    pub first_seen_ms: i64,
    /// When it last called a tool.
    #[ts(type = "number")]
    pub last_seen_ms: i64,
    /// Tool calls, all told.
    #[ts(type = "number")]
    pub calls: u64,
    /// The last tool it called.
    pub last_tool: Option<String>,
}

/// Who is calling: the id from the URL, if any, and what the MCP client
/// said it is.
#[derive(Debug, Clone, Default)]
pub struct Caller {
    /// The `/c/<id>/mcp` id.
    pub id: Option<String>,
    /// `clientInfo.title`, else `clientInfo.name`.
    pub name: Option<String>,
    /// `clientInfo.version`.
    pub version: Option<String>,
}

impl Caller {
    /// The id it is kept under, and the name it is shown under.
    pub fn identify(&self) -> (String, String) {
        if let Some(id) = &self.id
            && let Some((_, name)) = KNOWN_CLIENTS.iter().find(|(known, _)| known == id)
        {
            return (id.clone(), (*name).to_owned());
        }
        let name = agent_name(self.name.as_deref());
        let id = self.id.clone().unwrap_or_else(|| slug(&name));
        (id, name)
    }
}

/// `Claude Code` → `claude-code`.
pub fn slug(name: &str) -> String {
    let mut id = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            id.push(c);
        } else if !id.is_empty() && !id.ends_with('-') {
            id.push('-');
        }
        if id.len() >= 48 {
            break;
        }
    }
    let id = id.trim_end_matches('-').to_owned();
    if id.is_empty() { "agent".into() } else { id }
}

/// What the agents need from the app: somewhere to show things, and the
/// user to ask.
pub trait App: Send + Sync {
    /// An agent ran a query (shown live in the app).
    fn activity(&self, activity: Activity);
    /// An agent asks to open something in a tab.
    fn show(&self, show: Show);
    /// An agent proposes a write; the answer comes through [`Agents::answer`].
    fn ask(&self, approval: Approval);
    /// The agents seen changed (one connected, or called a tool).
    fn clients(&self, _clients: Vec<SeenClient>) {}
    /// An agent suggested a note, for the user to keep or dismiss.
    fn note(&self, _note: qs_store::Note) {}
}

/// Sessions are opened per connection, database and kind.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct SessionKey {
    profile: String,
    database: Option<String>,
    writes: bool,
}

/// What agents may do, and the sessions they do it on.
pub struct Agents {
    service: Service,
    store: Arc<Store>,
    app: Arc<dyn App>,
    sessions: Mutex<HashMap<SessionKey, SessionId>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<bool>>>,
    next_id: AtomicU64,
    rules: Mutex<Rules>,
    seen: Mutex<Vec<SeenClient>>,
    seen_file: Mutex<Option<std::path::PathBuf>>,
}

/// Agents remembered, at most.
const MAX_SEEN: usize = 50;

/// The connection an agent named, and what it may do with it.
#[derive(Debug, Clone)]
pub(crate) struct Allowed {
    pub(crate) profile: Profile,
    pub(crate) access: AgentAccess,
}

impl Agents {
    /// Agents over `service` and `store`, telling `app` what they do.
    pub fn new(service: Service, store: Arc<Store>, app: Arc<dyn App>) -> Arc<Agents> {
        Arc::new(Agents {
            service,
            store,
            app,
            sessions: Mutex::new(HashMap::new()),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            rules: Mutex::new(Rules::default()),
            seen: Mutex::new(Vec::new()),
            seen_file: Mutex::new(None),
        })
    }

    /// The user's rules.
    pub fn rules(&self) -> Rules {
        lock(&self.rules).clone()
    }

    /// Replaces the user's rules.
    pub fn set_rules(&self, rules: Rules) {
        *lock(&self.rules) = rules;
    }

    /// The most rows an agent may receive from one query.
    pub(crate) fn max_rows(&self) -> u64 {
        lock(&self.rules).max_rows.clamp(1, MAX_ROWS)
    }

    /// Keeps the agents seen in `path` (JSON), reading those kept before.
    pub fn remember_clients_in(&self, path: std::path::PathBuf) {
        if let Some(saved) = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Vec<SeenClient>>(&bytes).ok())
        {
            *lock(&self.seen) = saved;
        }
        *lock(&self.seen_file) = Some(path);
    }

    /// The agents seen, most recent first.
    pub fn clients(&self) -> Vec<SeenClient> {
        lock(&self.seen).clone()
    }

    /// Forgets agent `id` from the list (it is listed again if it returns).
    pub fn forget_client(&self, id: &str) {
        lock(&self.seen).retain(|c| c.id != id);
        self.clients_changed();
    }

    /// Notes that `caller` connected (`tool` is `None`) or called `tool`,
    /// returning the name it is shown under.
    pub fn saw(&self, caller: &Caller, tool: Option<&str>, now_ms: i64) -> String {
        let (id, name) = caller.identify();
        let client = caller.name.as_ref().map(|n| match &caller.version {
            Some(v) => format!("{n} {v}"),
            None => n.clone(),
        });
        {
            let mut seen = lock(&self.seen);
            let previous = seen.iter().position(|c| c.id == id).map(|i| seen.remove(i));
            let calls = previous.as_ref().map_or(0, |c| c.calls) + u64::from(tool.is_some());
            seen.insert(
                0,
                SeenClient {
                    id,
                    name: name.clone(),
                    client: client.or_else(|| previous.as_ref().and_then(|c| c.client.clone())),
                    first_seen_ms: previous.as_ref().map_or(now_ms, |c| c.first_seen_ms),
                    last_seen_ms: now_ms,
                    calls,
                    last_tool: tool
                        .map(str::to_owned)
                        .or_else(|| previous.and_then(|c| c.last_tool)),
                },
            );
            seen.truncate(MAX_SEEN);
        }
        self.clients_changed();
        name
    }

    fn clients_changed(&self) {
        let clients = self.clients();
        if let Some(path) = lock(&self.seen_file).as_ref()
            && let Ok(text) = serde_json::to_vec_pretty(&clients)
        {
            let _ = std::fs::write(path, text);
        }
        self.app.clients(clients);
    }

    /// The user's answer to [`Approval`] `id`. Unknown or late ids are
    /// ignored.
    pub fn answer(&self, id: u64, approved: bool) {
        if let Some(reply) = lock(&self.pending).remove(&id) {
            let _ = reply.send(approved);
        }
    }

    /// Profiles agents may use, in name order.
    pub(crate) fn allowed(&self) -> Vec<Allowed> {
        let mut list: Vec<Allowed> = self
            .store
            .profiles()
            .into_iter()
            .filter(|p| p.fields.agents != AgentAccess::Off)
            .map(|profile| Allowed {
                access: profile.fields.agents,
                profile,
            })
            .collect();
        list.sort_by_key(|a| a.profile.fields.name.to_lowercase());
        list
    }

    /// The connection named `name` (its name, or its id), if agents may use
    /// it; otherwise why not, in words an agent can pass on.
    pub(crate) fn connection(&self, name: &str) -> Result<Allowed> {
        let profiles = self.store.profiles();
        let wanted = name.trim();
        let mut found = profiles.iter().find(|p| p.id == wanted).or_else(|| {
            profiles
                .iter()
                .find(|p| p.fields.name.eq_ignore_ascii_case(wanted))
        });
        if found.is_none() {
            // By where it points: `host`, `host:port`, `user@host` or
            // `user@host:port`, among the connections agents may use.
            let by_host: Vec<&Profile> = profiles
                .iter()
                .filter(|p| p.fields.agents != AgentAccess::Off && points_at(p, wanted))
                .collect();
            match by_host.as_slice() {
                [one] => found = Some(*one),
                [] => {}
                many => {
                    return Err(Error::config(format!(
                        "{wanted:?} matches {} connections: {}; name one of them",
                        many.len(),
                        many.iter()
                            .map(|p| p.fields.name.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    )));
                }
            }
        }
        let Some(profile) = found else {
            let names: Vec<_> = self
                .allowed()
                .into_iter()
                .map(|a| {
                    let f = a.profile.fields;
                    match (&f.user, &f.host) {
                        (Some(user), Some(host)) => format!("{} ({user}@{host})", f.name),
                        (None, Some(host)) => format!("{} ({host})", f.name),
                        _ => f.name,
                    }
                })
                .collect();
            return Err(Error::config(format!(
                "there is no connection named {wanted:?}; the ones agents may use are: {}",
                if names.is_empty() {
                    "none (turn agents on for a connection in Quicksilver: AI agents)".into()
                } else {
                    names.join(", ")
                }
            )));
        };
        if profile.fields.agents == AgentAccess::Off {
            return Err(Error::config(format!(
                "agents are off for {}; the user can turn them on in Quicksilver (AI agents)",
                profile.fields.name
            )));
        }
        Ok(Allowed {
            access: profile.fields.agents,
            profile: profile.clone(),
        })
    }

    /// A session for agents on `allowed` in `database`: read-only unless
    /// `writes`, which only an approved write asks for.
    pub(crate) async fn session(
        &self,
        allowed: &Allowed,
        database: Option<String>,
        writes: bool,
    ) -> Result<SessionId> {
        let key = SessionKey {
            profile: allowed.profile.id.clone(),
            database: database.clone(),
            writes,
        };
        if let Some(id) = lock(&self.sessions).get(&key) {
            return Ok(*id);
        }
        let mut config = qs_service::saved::connection_config(&self.store, &allowed.profile.id, database, None)
            .await
            .map_err(|err| match err {
                Error::PasswordNeeded { .. } => Error::config(format!(
                    "{} needs a password Quicksilver has not saved; connect to it in Quicksilver once, then try again",
                    allowed.profile.fields.name
                )),
                other => other,
            })?;
        // Reads happen on a session the database keeps read-only, whatever
        // the connection's own mode.
        if !writes {
            config.read_only = true;
        }
        let info = self
            .service
            .connect_with(&config, qs_service::SessionPolicy::default())
            .await?;
        lock(&self.sessions).insert(key, info.id);
        Ok(info.id)
    }

    /// Forgets a session that failed (closed by the server), so the next
    /// call opens a new one.
    pub(crate) fn drop_session(&self, session: SessionId) {
        lock(&self.sessions).retain(|_, id| *id != session);
        self.service.disconnect(session);
    }

    pub(crate) fn service(&self) -> &Service {
        &self.service
    }

    pub(crate) fn store(&self) -> &Store {
        &self.store
    }

    pub(crate) fn store_arc(&self) -> Arc<Store> {
        Arc::clone(&self.store)
    }

    pub(crate) fn app(&self) -> &dyn App {
        self.app.as_ref()
    }

    /// Asks the user to approve `statements`, waiting at most
    /// [`APPROVAL_TIMEOUT`]. A timeout or a closed app is a no.
    pub(crate) async fn approve(
        &self,
        agent: &str,
        allowed: &Allowed,
        database: Option<String>,
        statements: Vec<String>,
        reason: Option<String>,
    ) -> bool {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (reply, answer) = oneshot::channel();
        lock(&self.pending).insert(id, reply);
        self.app.ask(Approval {
            id,
            agent: agent.to_owned(),
            profile_id: allowed.profile.id.clone(),
            database,
            statements,
            reason,
        });
        let approved = tokio::time::timeout(APPROVAL_TIMEOUT, answer)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or(false);
        lock(&self.pending).remove(&id);
        approved
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Whether `wanted` names where `profile` points: its host, with the port
/// and user when given (`user@host:port`). Case does not matter.
fn points_at(profile: &Profile, wanted: &str) -> bool {
    let f = &profile.fields;
    let Some(host) = f.host.as_deref() else {
        return false;
    };
    let (user, rest) = match wanted.rsplit_once('@') {
        Some((user, rest)) => (Some(user), rest),
        None => (None, wanted),
    };
    let (name, port) = match rest.rsplit_once(':') {
        Some((name, port)) if port.parse::<u16>().is_ok() => (name, port.parse::<u16>().ok()),
        _ => (rest, None),
    };
    let default_port = qs_core::Engine::default_port(f.engine);
    name.eq_ignore_ascii_case(host)
        && port.is_none_or(|p| Some(p) == f.port.or(default_port))
        && user.is_none_or(|u| f.user.as_deref() == Some(u))
}

/// A client's name as people know it: `claude-code` → `Claude Code`.
pub fn agent_name(client: Option<&str>) -> String {
    let raw = client
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or("An agent");
    if raw.contains(' ') || raw.chars().any(|c| c.is_uppercase()) {
        return raw.to_owned();
    }
    raw.split(['-', '_'])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            c.next()
                .map(|f| f.to_uppercase().collect::<String>() + c.as_str())
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Tool arguments, as agents send them.
#[derive(Debug, Default, Deserialize)]
pub(crate) struct Args(pub(crate) serde_json::Map<String, serde_json::Value>);

impl Args {
    pub(crate) fn text(&self, key: &str) -> Option<String> {
        self.0
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    }

    pub(crate) fn required(&self, key: &str) -> Result<String> {
        self.text(key)
            .ok_or_else(|| Error::config(format!("{key} is required")))
    }

    pub(crate) fn number(&self, key: &str) -> Option<u64> {
        self.0.get(key).and_then(serde_json::Value::as_u64)
    }
}

#[cfg(test)]
mod tests;
