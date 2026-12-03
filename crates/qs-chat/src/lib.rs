//! Chat with the coding agent the user already has.
//!
//! Quicksilver never holds a provider login or API key. It starts the agent
//! program the user installed and signed in to (Claude Code, Codex, Gemini
//! CLI, Cursor), attaches Quicksilver's MCP server to it, and lets it use
//! nothing else: no files, no shell, no other MCP servers. Everything the
//! agent does to a database goes through the same tools, rules and
//! approvals as any external agent, and shows in the app.
//!
//! Each agent speaks its own protocol; an adapter turns it into
//! [`ChatEvent`]s.

mod claude;
pub mod path;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use qs_core::{Error, Result};
use serde::{Deserialize, Serialize};

/// An agent Quicksilver can chat through.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub enum AgentKind {
    /// Anthropic's Claude Code (`claude`).
    ClaudeCode,
    /// OpenAI's Codex CLI (`codex`).
    Codex,
    /// Google's Gemini CLI (`gemini`).
    Gemini,
    /// Cursor's agent CLI (`cursor-agent`).
    Cursor,
}

impl AgentKind {
    /// Every agent, in the order they are offered.
    pub const ALL: [AgentKind; 4] = [
        AgentKind::ClaudeCode,
        AgentKind::Codex,
        AgentKind::Gemini,
        AgentKind::Cursor,
    ];

    /// Its name, as people know it.
    pub fn name(self) -> &'static str {
        match self {
            AgentKind::ClaudeCode => "Claude Code",
            AgentKind::Codex => "Codex",
            AgentKind::Gemini => "Gemini CLI",
            AgentKind::Cursor => "Cursor",
        }
    }

    /// The id it connects to Quicksilver's MCP server as (`/c/<id>/mcp`).
    pub fn client_id(self) -> &'static str {
        match self {
            AgentKind::ClaudeCode => "chat-claude-code",
            AgentKind::Codex => "chat-codex",
            AgentKind::Gemini => "chat-gemini-cli",
            AgentKind::Cursor => "chat-cursor",
        }
    }

    /// The programs it may be installed as, most likely first.
    fn programs(self) -> &'static [&'static str] {
        match self {
            AgentKind::ClaudeCode => &["claude"],
            AgentKind::Codex => &["codex"],
            AgentKind::Gemini => &["gemini"],
            AgentKind::Cursor => &["cursor-agent", "agent"],
        }
    }

    /// The command that signs in, for the user to run in a terminal.
    pub fn login_command(self) -> &'static str {
        match self {
            AgentKind::ClaudeCode => "claude auth login",
            AgentKind::Codex => "codex login",
            AgentKind::Gemini => "gemini",
            AgentKind::Cursor => "cursor-agent login",
        }
    }

    /// Where to read how to install it.
    pub fn install_url(self) -> &'static str {
        match self {
            AgentKind::ClaudeCode => "https://docs.claude.com/en/docs/claude-code/setup",
            AgentKind::Codex => "https://github.com/openai/codex",
            AgentKind::Gemini => "https://github.com/google-gemini/gemini-cli",
            AgentKind::Cursor => "https://cursor.com/cli",
        }
    }

    /// Whether Quicksilver can chat through it yet.
    pub fn supported(self) -> bool {
        matches!(self, AgentKind::ClaudeCode)
    }
}

/// What Quicksilver knows about an agent on this computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    /// Which agent.
    pub kind: AgentKind,
    /// Its name.
    pub name: String,
    /// Where its program is, when it is installed.
    pub path: Option<String>,
    /// Its version, as it reports it.
    pub version: Option<String>,
    /// Whether it is signed in; `None` when it cannot say without a chat.
    pub signed_in: Option<bool>,
    /// The command that signs in.
    pub login_command: String,
    /// Where to read how to install it.
    pub install_url: String,
    /// Whether Quicksilver can chat through it yet.
    pub supported: bool,
}

/// Looks for `kind`'s program and asks it whether it is signed in.
pub async fn detect(kind: AgentKind) -> AgentStatus {
    let program = tokio::task::spawn_blocking(move || {
        kind.programs().iter().find_map(|name| path::find(name))
    })
    .await
    .ok()
    .flatten();
    let (version, signed_in) = match &program {
        Some(program) => (
            output(program, &["--version"])
                .await
                .map(|v| v.lines().next().unwrap_or_default().trim().to_owned()),
            signed_in(kind, program).await,
        ),
        None => (None, None),
    };
    AgentStatus {
        kind,
        name: kind.name().to_owned(),
        path: program.map(|p| p.display().to_string()),
        version,
        signed_in,
        login_command: kind.login_command().to_owned(),
        install_url: kind.install_url().to_owned(),
        supported: kind.supported(),
    }
}

/// Every agent's status.
pub async fn detect_all() -> Vec<AgentStatus> {
    let mut all = Vec::new();
    for kind in AgentKind::ALL {
        all.push(detect(kind).await);
    }
    all
}

async fn signed_in(kind: AgentKind, program: &Path) -> Option<bool> {
    match kind {
        AgentKind::ClaudeCode => {
            let text = output(program, &["auth", "status"]).await?;
            let status: serde_json::Value = serde_json::from_str(&text).ok()?;
            status.get("loggedIn").and_then(serde_json::Value::as_bool)
        }
        AgentKind::Codex => Some(succeeds(program, &["login", "status"]).await),
        AgentKind::Cursor => {
            let text = output(program, &["status"]).await?.to_lowercase();
            if text.contains("not logged in") || text.contains("not authenticated") {
                Some(false)
            } else if text.contains("logged in") {
                Some(true)
            } else {
                None
            }
        }
        // Gemini signs in on its first run; it keeps its Google sign-in in
        // ~/.gemini, or uses an API key from the environment.
        AgentKind::Gemini => {
            let home = std::env::var_os("HOME").map(PathBuf::from)?;
            let signed = home.join(".gemini/oauth_creds.json").exists()
                || std::env::var_os("GEMINI_API_KEY").is_some();
            signed.then_some(true)
        }
    }
}

/// A command for an agent's program, with the search path.
fn command(program: &Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    command
        .env("PATH", path::path_value())
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    command
}

async fn output(program: &Path, args: &[&str]) -> Option<String> {
    let run = command(program).args(args).output();
    let out = tokio::time::timeout(std::time::Duration::from_secs(10), run)
        .await
        .ok()?
        .ok()?;
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

async fn succeeds(program: &Path, args: &[&str]) -> bool {
    let run = command(program).args(args).output();
    matches!(
        tokio::time::timeout(std::time::Duration::from_secs(10), run).await,
        Ok(Ok(out)) if out.status.success()
    )
}

/// Something that happened in a chat, in order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export)]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ChatEvent {
    /// The agent is ready; `session` resumes this conversation later.
    Started {
        /// The agent's own id for the conversation.
        session: Option<String>,
        /// The model it uses.
        model: Option<String>,
    },
    /// More of the answer.
    Text {
        /// The new text.
        text: String,
    },
    /// More of the agent's reasoning.
    Thinking {
        /// The new text.
        text: String,
    },
    /// The agent called a tool.
    ToolStarted {
        /// Its id within the turn.
        id: String,
        /// The tool, as Quicksilver names it (`run_query`).
        name: String,
    },
    /// The tool's input, once complete, as JSON.
    ToolInput {
        /// The tool call.
        id: String,
        /// Its arguments.
        input: String,
    },
    /// The tool answered.
    ToolFinished {
        /// The tool call.
        id: String,
        /// Whether it worked.
        ok: bool,
        /// What it returned, shortened.
        output: String,
    },
    /// The agent finished its answer.
    TurnFinished {
        /// Why the turn ended badly, if it did.
        error: Option<String>,
    },
    /// The agent stopped working; the chat must be started again.
    Ended {
        /// Why, in words.
        message: String,
    },
}

/// Where the agent reaches Quicksilver's MCP server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpEndpoint {
    /// `http://127.0.0.1:<port>`.
    pub base: String,
    /// The bearer token.
    pub token: String,
}

impl McpEndpoint {
    /// The URL `kind` connects to, which names it to Quicksilver.
    pub fn url(&self, kind: AgentKind) -> String {
        format!("{}/c/{}/mcp", self.base, kind.client_id())
    }
}

/// How to start a chat.
#[derive(Debug, Clone)]
pub struct ChatOptions {
    /// Which agent.
    pub kind: AgentKind,
    /// The model, or the agent's default.
    pub model: Option<String>,
    /// A conversation to carry on, by the agent's session id.
    pub resume: Option<String>,
    /// What the agent is told about Quicksilver and the user's context.
    pub instructions: String,
    /// An empty folder of the app's own to run in, never a project.
    pub workdir: PathBuf,
    /// Quicksilver's MCP server.
    pub mcp: McpEndpoint,
}

/// Receives a chat's events, from another task.
pub type Events = Arc<dyn Fn(ChatEvent) + Send + Sync>;

/// A running chat with one agent.
pub struct Chat {
    backend: Backend,
}

enum Backend {
    Claude(claude::Claude),
}

impl Chat {
    /// Starts `options.kind`, ready for messages. Events go to `events`.
    pub async fn start(options: ChatOptions, events: Events) -> Result<Chat> {
        std::fs::create_dir_all(&options.workdir)
            .map_err(|e| Error::config(format!("the chat folder could not be made: {e}")))?;
        let backend = match options.kind {
            AgentKind::ClaudeCode => Backend::Claude(claude::Claude::start(&options, events)?),
            other => {
                return Err(Error::unsupported(format!(
                    "chatting through {} is not supported yet",
                    other.name()
                )));
            }
        };
        Ok(Chat { backend })
    }

    /// Sends the user's message; the answer arrives as events.
    pub async fn send(&self, text: &str) -> Result<()> {
        match &self.backend {
            Backend::Claude(c) => c.send(text).await,
        }
    }

    /// Stops the answer in progress. The chat carries on.
    pub async fn interrupt(&self) -> Result<()> {
        match &self.backend {
            Backend::Claude(c) => c.interrupt().await,
        }
    }
}

/// The MCP tool's name without the agent's prefix (`mcp__quicksilver__x`).
pub(crate) fn tool_name(raw: &str) -> String {
    raw.strip_prefix("mcp__quicksilver__")
        .unwrap_or(raw)
        .to_owned()
}

/// `text`, cut to at most `max` characters.
pub(crate) fn shorten(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

/// Writes `contents` to `path`, readable only by the user.
pub(crate) fn write_private(path: &Path, contents: &str) -> Result<()> {
    std::fs::write(path, contents)
        .map_err(|e| Error::config(format!("{} could not be written: {e}", path.display())))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).map_err(|e| {
            Error::config(format!("{} could not be protected: {e}", path.display()))
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
