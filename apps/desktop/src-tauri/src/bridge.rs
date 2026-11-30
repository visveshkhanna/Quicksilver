//! `quicksilver mcp`: MCP over stdin and stdout, for clients that start a
//! command rather than call a URL. It forwards each message to the running
//! app's server (address and token from `mcp.json`) and writes the replies
//! back, one JSON message a line. The app holds the connections and the
//! sessions; this only carries messages.

use std::io::{BufRead, Write};
use std::path::PathBuf;

use crate::agents::Settings;

/// The data directory the app uses, found without Tauri: the OS's app data
/// folder for the app's identifier, and `dev/` for development builds.
fn data_root() -> Option<PathBuf> {
    const ID: &str = "dev.visvesh.quicksilver";
    let env = |k: &str| {
        std::env::var_os(k)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    let base = if cfg!(target_os = "macos") {
        env("HOME").map(|h| h.join("Library/Application Support").join(ID))
    } else if cfg!(windows) {
        env("APPDATA").map(|a| a.join(ID))
    } else {
        env("XDG_DATA_HOME")
            .or_else(|| env("HOME").map(|h| h.join(".local/share")))
            .map(|d| d.join(ID))
    }?;
    Some(
        qs_store::DataDir::for_channel(&base, qs_store::Channel::current())
            .root()
            .to_path_buf(),
    )
}

fn reply_error(out: &mut impl Write, id: Option<&serde_json::Value>, message: &str) {
    if let Some(id) = id {
        let error = serde_json::json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } });
        let _ = writeln!(out, "{error}");
        let _ = out.flush();
    }
}

/// The client named by `--client <id>`, if any: the bridge then calls the
/// client's own URL, so Quicksilver knows which agent it carries.
fn client_arg() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter()
        .position(|a| a == "--client")
        .and_then(|i| args.get(i + 1))
        .map(|id| qs_mcp::slug(id))
}

/// Runs the bridge until stdin closes. Returns the process exit code.
pub fn run() -> i32 {
    let path = match client_arg() {
        Some(id) => format!("c/{id}/mcp"),
        None => "mcp".to_owned(),
    };
    let Some(root) = data_root() else {
        eprintln!("quicksilver mcp: no home directory to find Quicksilver's data in");
        return 1;
    };
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(err) => {
            eprintln!("quicksilver mcp: {err}");
            return 1;
        }
    };
    let client = reqwest::Client::new();
    let mut session: Option<String> = None;
    let stdin = std::io::stdin();
    let mut out = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let message: serde_json::Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let id = message.get("id").cloned();
        // Read each time: the app may have been started, or the token changed.
        let settings = Settings::load(&root);
        if !settings.enabled {
            reply_error(
                &mut out,
                id.as_ref(),
                "Quicksilver's agent access is off: open Quicksilver, then AI agents, and turn it on.",
            );
            continue;
        }
        let url = format!("http://127.0.0.1:{}/{path}", settings.port);
        let mut request = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .bearer_auth(&settings.token)
            .body(line.clone());
        if let Some(s) = &session {
            request = request.header("Mcp-Session-Id", s);
        }
        let response = runtime.block_on(async {
            let response = request.send().await?;
            let new_session = response
                .headers()
                .get("mcp-session-id")
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned);
            let status = response.status();
            let text = response.text().await?;
            Ok::<_, reqwest::Error>((status, new_session, text))
        });
        let (status, new_session, text) = match response {
            Ok(r) => r,
            Err(_) => {
                reply_error(
                    &mut out,
                    id.as_ref(),
                    "Quicksilver is not running: open it, and agents can connect.",
                );
                continue;
            }
        };
        if new_session.is_some() {
            session = new_session;
        }
        if !status.is_success() {
            if status.as_u16() == 404 {
                // The app restarted and forgot the session: start again.
                session = None;
            }
            reply_error(
                &mut out,
                id.as_ref(),
                &format!("Quicksilver answered {status}: {}", text.trim()),
            );
            continue;
        }
        // JSON, or Server-Sent Events: one message per `data:` line.
        let messages: Vec<&str> = if text.trim_start().starts_with('{') {
            vec![text.trim()]
        } else {
            text.lines()
                .filter_map(|l| l.strip_prefix("data:"))
                .map(str::trim)
                .filter(|d| d.starts_with('{'))
                .collect()
        };
        for m in messages {
            let _ = writeln!(out, "{m}");
        }
        let _ = out.flush();
    }
    0
}
