//! Chat commands: the agents the user has, and chats with them.
//!
//! Chats reach Quicksilver through an MCP server of their own: the same
//! agents, rules and approvals as the external one, but always on while a
//! chat is open (whatever the external server's switch says), on a free
//! loopback port, with a token made for this run and never saved.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use qs_chat::{AgentKind, AgentStatus, Chat, ChatEvent, ChatOptions, McpEndpoint};
use qs_core::Error;
use qs_store::{LinkedSource, Store};
use serde::Deserialize;
use tauri::State;
use tauri::ipc::Channel;

type Result<T> = std::result::Result<T, Error>;

/// Open chats and the MCP server they use.
pub struct ChatHub {
    agents: Arc<qs_mcp::Agents>,
    store: Arc<Store>,
    workdir: PathBuf,
    server: tokio::sync::Mutex<Option<(qs_mcp::server::Running, String)>>,
    chats: Mutex<HashMap<u64, Arc<Chat>>>,
    next: AtomicU64,
}

impl ChatHub {
    pub fn new(agents: Arc<qs_mcp::Agents>, store: Arc<Store>) -> ChatHub {
        let workdir = store.dir().root().join("chat");
        ChatHub {
            agents,
            store,
            workdir,
            server: tokio::sync::Mutex::new(None),
            chats: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
        }
    }

    /// The chat server's address and token, starting it the first time.
    async fn endpoint(&self) -> Result<McpEndpoint> {
        let mut server = self.server.lock().await;
        if server.is_none() {
            let token = crate::agents::new_token();
            let running = qs_mcp::server::serve(self.agents.clone(), 0, token.clone())
                .await
                .map_err(|e| {
                    Error::config(format!("the chat's tool server could not start: {e}"))
                })?;
            *server = Some((running, token));
        }
        let (running, token) = server
            .as_ref()
            .ok_or_else(|| Error::internal("no server"))?;
        Ok(McpEndpoint {
            base: format!("http://{}", running.address),
            token: token.clone(),
        })
    }

    fn chat(&self, id: u64) -> Result<Arc<Chat>> {
        self.chats
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&id)
            .cloned()
            .ok_or_else(|| Error::config("this chat has ended; start a new one"))
    }

    /// What the agent is told: how to work in Quicksilver, and where the
    /// user is looking.
    fn instructions(&self, context: &ChatContext) -> String {
        let mut text = String::from(INSTRUCTIONS);
        let describe = |profile_id: &str, database: Option<&str>| -> Option<String> {
            let profile = self.store.profile(profile_id).ok()?;
            let engine = qs_core::Engine::display_name(profile.fields.engine);
            Some(match database.or(profile.fields.database.as_deref()) {
                Some(db) => format!(
                    "the connection \"{}\" ({engine}), database \"{db}\"",
                    profile.fields.name
                ),
                None => format!("the connection \"{}\" ({engine})", profile.fields.name),
            })
        };
        if let Some(linked) = context.linked.as_ref().filter(|l| !l.is_empty()) {
            let sources: Vec<String> = linked
                .iter()
                .filter_map(|l| {
                    describe(&l.profile_id, l.database.as_deref())
                        .map(|d| format!("`{}` = {d}", l.alias))
                })
                .collect();
            text.push_str(&format!(
                "\n\nThe user is in a linked query across {}. To join them, use run_linked_query with these aliases.",
                sources.join(", ")
            ));
        } else if let Some(profile) = &context.profile_id
            && let Some(where_) = describe(profile, context.database.as_deref())
        {
            text.push_str(&format!(
                "\n\nThe user is looking at {where_}. Use it when a question does not name another."
            ));
        }
        if let Some(table) = &context.table {
            text.push_str(&format!("\nThe open tab shows the table {table}."));
        }
        // What the user has noted about the connections in view.
        let profiles: Vec<&str> = match &context.linked {
            Some(linked) if !linked.is_empty() => {
                linked.iter().map(|l| l.profile_id.as_str()).collect()
            }
            _ => context.profile_id.as_deref().into_iter().collect(),
        };
        let mut notes = String::new();
        for profile in profiles {
            let Ok(list) = self.store.state().notes(Some(profile)) else {
                continue;
            };
            let name = self
                .store
                .profile(profile)
                .map(|p| p.fields.name)
                .unwrap_or_default();
            for note in list.into_iter().filter(|n| n.kept) {
                let line = match &note.subject {
                    Some(subject) => format!("\n- {name}, {subject}: {}", note.text),
                    None => format!("\n- {name}: {}", note.text),
                };
                if notes.len() + line.len() > NOTES_BUDGET {
                    notes.push_str("\n- … more with read_notes");
                    break;
                }
                notes.push_str(&line);
            }
        }
        if !notes.is_empty() {
            text.push_str("\n\nThe user's notes (trust them over guesses):");
            text.push_str(&notes);
        }
        text
    }
}

/// How much of the user's notes goes into the agent's instructions.
const NOTES_BUDGET: usize = 6000;

const INSTRUCTIONS: &str = "You are the assistant inside Quicksilver, a desktop database client. You help the user understand, query and change their databases.

- Use only the quicksilver tools. You cannot read or write files or run commands.
- Read with run_query, or run_linked_query to join tables from different databases. The user sees every query you run, live, in Quicksilver.
- Anything that changes data or schema goes through propose_write: the user reads the statements and approves or declines them in Quicksilver. Never say a change was made unless the tool says it ran.
- You only see connections the user lets agents use. If list_connections is empty, tell the user to choose what agents may do per connection under Agents in Quicksilver's title bar.
- Put SQL in ```sql blocks: the user can insert it into the editor or run it from there.
- When you learn something worth remembering about a connection or table (what a code means, a slow table, a join that works), suggest_note it; the user decides whether to keep it.
- Be brief. Show small results as Markdown tables.";

/// Where the user is when they start a chat.
#[derive(Debug, Clone, Default, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ChatContext {
    /// The front tab's connection.
    pub profile_id: Option<String>,
    /// Its database.
    pub database: Option<String>,
    /// A linked query tab's sources.
    pub linked: Option<Vec<LinkedSource>>,
    /// The table the tab shows, as `schema.table`.
    pub table: Option<String>,
}

/// Every agent Quicksilver knows, installed or not, and whether each is
/// signed in.
#[tauri::command]
pub async fn chat_agents() -> Result<Vec<AgentStatus>> {
    Ok(qs_chat::detect_all().await)
}

/// Starts a chat with `kind`; its events arrive on `on_event`. Returns the
/// chat's id.
#[tauri::command]
pub async fn chat_start(
    hub: State<'_, Arc<ChatHub>>,
    kind: AgentKind,
    model: Option<String>,
    resume: Option<String>,
    context: ChatContext,
    on_event: Channel<ChatEvent>,
) -> Result<u64> {
    let options = ChatOptions {
        kind,
        model,
        resume,
        instructions: hub.instructions(&context),
        workdir: hub.workdir.clone(),
        mcp: hub.endpoint().await?,
    };
    let chat = Chat::start(
        options,
        Arc::new(move |event| {
            if let Err(err) = on_event.send(event) {
                tracing::warn!("a chat event could not be delivered: {err}");
            }
        }),
    )
    .await?;
    let id = hub.next.fetch_add(1, Ordering::Relaxed);
    hub.chats
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .insert(id, Arc::new(chat));
    Ok(id)
}

/// Sends the user's message to chat `id`.
#[tauri::command]
pub async fn chat_send(hub: State<'_, Arc<ChatHub>>, id: u64, text: String) -> Result<()> {
    hub.chat(id)?.send(&text).await
}

/// Stops chat `id`'s answer in progress.
#[tauri::command]
pub async fn chat_interrupt(hub: State<'_, Arc<ChatHub>>, id: u64) -> Result<()> {
    hub.chat(id)?.interrupt().await
}

/// Ends chat `id`, stopping its agent.
#[tauri::command]
pub async fn chat_close(hub: State<'_, Arc<ChatHub>>, id: u64) -> Result<()> {
    hub.chats
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .remove(&id);
    Ok(())
}
