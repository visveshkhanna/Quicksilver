//! Claude Code, in its print mode with JSON lines both ways.
//!
//! One `claude -p --input-format stream-json` process serves the whole
//! chat: each user message is a line on its stdin, and its stdout streams
//! the session, the answer as it is written, tool calls and their results,
//! and a `result` line when the turn ends.
//!
//! It runs with no built-in tools (`--tools ""`), only Quicksilver's MCP
//! server (`--strict-mcp-config`), none of the user's settings or hooks
//! (`--setting-sources ""`), in the app's own empty folder.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use qs_core::{Error, Result};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};

use crate::{AgentKind, ChatEvent, ChatOptions, Events, shorten, tool_name, write_private};

/// The most a tool's output shown in the chat may hold.
const TOOL_OUTPUT: usize = 2000;

pub(crate) struct Claude {
    stdin: tokio::sync::Mutex<ChildStdin>,
    child: Mutex<Child>,
    requests: AtomicU64,
}

impl Drop for Claude {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.start_kill();
        }
    }
}

/// The program's arguments for `options`, with the MCP config at `mcp`.
pub(crate) fn arguments(options: &ChatOptions, mcp: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
        "--tools",
        "",
        "--strict-mcp-config",
        "--mcp-config",
        mcp,
        "--allowedTools",
        "mcp__quicksilver",
        "--setting-sources",
        "",
        "--append-system-prompt",
        &options.instructions,
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    if let Some(model) = &options.model {
        args.extend(["--model".to_owned(), model.clone()]);
    }
    if let Some(session) = &options.resume {
        args.extend(["--resume".to_owned(), session.clone()]);
    }
    args
}

impl Claude {
    pub(crate) fn start(options: &ChatOptions, events: Events) -> Result<Claude> {
        let program = crate::path::find("claude").ok_or_else(|| {
            Error::config("Claude Code is not installed: the claude program was not found")
        })?;
        let mcp = options.workdir.join("mcp-claude-code.json");
        let config = json!({
            "mcpServers": {
                "quicksilver": {
                    "type": "http",
                    "url": options.mcp.url(AgentKind::ClaudeCode),
                    "headers": { "Authorization": format!("Bearer {}", options.mcp.token) },
                }
            }
        });
        write_private(&mcp, &config.to_string())?;
        let mut child = crate::command(&program)
            .args(arguments(options, &mcp.to_string_lossy()))
            .current_dir(&options.workdir)
            // Not the connectors of the user's claude.ai account either.
            .env("ENABLE_CLAUDEAI_MCP_SERVERS", "false")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| Error::config(format!("Claude Code could not start: {e}")))?;
        let (Some(stdin), Some(stdout), Some(mut stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err(Error::internal("Claude Code's pipes were not opened"));
        };
        // The last lines it wrote to stderr, to say why it stopped.
        let tail: Arc<Mutex<VecDeque<String>>> = Arc::default();
        let errors = tail.clone();
        tokio::spawn(async move {
            let mut text = String::new();
            let _ = stderr.read_to_string(&mut text).await;
            let mut kept = errors.lock().unwrap_or_else(|p| p.into_inner());
            for line in text.lines().filter(|l| !l.trim().is_empty()) {
                kept.push_back(line.to_owned());
                if kept.len() > 5 {
                    kept.pop_front();
                }
            }
        });
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            let mut turn = Turn::default();
            while let Ok(Some(line)) = lines.next_line().await {
                for event in turn.parse(&line) {
                    events(event);
                }
            }
            // Give stderr a moment to be read before saying why.
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            let why = tail
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .iter()
                .cloned()
                .collect::<Vec<_>>()
                .join("\n");
            events(ChatEvent::Ended {
                message: if why.is_empty() {
                    "Claude Code stopped.".to_owned()
                } else {
                    format!("Claude Code stopped: {why}")
                },
            });
        });
        Ok(Claude {
            stdin: tokio::sync::Mutex::new(stdin),
            child: Mutex::new(child),
            requests: AtomicU64::new(0),
        })
    }

    async fn write(&self, message: &Value) -> Result<()> {
        let mut line = message.to_string();
        line.push('\n');
        let mut stdin = self.stdin.lock().await;
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|_| Error::config("Claude Code has stopped; start a new chat"))?;
        stdin
            .flush()
            .await
            .map_err(|_| Error::config("Claude Code has stopped; start a new chat"))
    }

    pub(crate) async fn send(&self, text: &str) -> Result<()> {
        self.write(&json!({
            "type": "user",
            "message": { "role": "user", "content": text },
        }))
        .await
    }

    pub(crate) async fn interrupt(&self) -> Result<()> {
        let id = self.requests.fetch_add(1, Ordering::Relaxed);
        self.write(&json!({
            "type": "control_request",
            "request_id": format!("qs-{id}"),
            "request": { "subtype": "interrupt" },
        }))
        .await
    }
}

/// Reads Claude Code's lines into events, remembering what a turn needs.
#[derive(Default)]
pub(crate) struct Turn {
    started: bool,
}

impl Turn {
    pub(crate) fn parse(&mut self, line: &str) -> Vec<ChatEvent> {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            return Vec::new();
        };
        let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::to_owned);
        match message.get("type").and_then(Value::as_str) {
            Some("system") if text(&message, "subtype").as_deref() == Some("init") => {
                // Every turn begins with one; the chat needs it once.
                if self.started {
                    return Vec::new();
                }
                self.started = true;
                vec![ChatEvent::Started {
                    session: text(&message, "session_id"),
                    model: text(&message, "model"),
                }]
            }
            Some("stream_event") => {
                let Some(event) = message.get("event") else {
                    return Vec::new();
                };
                match event.get("type").and_then(Value::as_str) {
                    Some("content_block_start") => {
                        let block = &event["content_block"];
                        if block["type"] == "tool_use" {
                            vec![ChatEvent::ToolStarted {
                                id: text(block, "id").unwrap_or_default(),
                                name: tool_name(&text(block, "name").unwrap_or_default()),
                            }]
                        } else {
                            Vec::new()
                        }
                    }
                    Some("content_block_delta") => {
                        let delta = &event["delta"];
                        match delta["type"].as_str() {
                            Some("text_delta") => text(delta, "text")
                                .map(|text| vec![ChatEvent::Text { text }])
                                .unwrap_or_default(),
                            Some("thinking_delta") => text(delta, "thinking")
                                .map(|text| vec![ChatEvent::Thinking { text }])
                                .unwrap_or_default(),
                            _ => Vec::new(),
                        }
                    }
                    _ => Vec::new(),
                }
            }
            // The whole message, after its stream: tool inputs, complete.
            Some("assistant") => blocks(&message)
                .filter(|b| b["type"] == "tool_use")
                .map(|b| ChatEvent::ToolInput {
                    id: text(b, "id").unwrap_or_default(),
                    input: b["input"].to_string(),
                })
                .collect(),
            Some("user") => blocks(&message)
                .filter(|b| b["type"] == "tool_result")
                .map(|b| ChatEvent::ToolFinished {
                    id: text(b, "tool_use_id").unwrap_or_default(),
                    ok: !b["is_error"].as_bool().unwrap_or(false),
                    output: shorten(&result_text(&b["content"]), TOOL_OUTPUT),
                })
                .collect(),
            Some("result") => {
                let failed = message["is_error"].as_bool().unwrap_or(false)
                    || text(&message, "subtype").is_some_and(|s| s.starts_with("error"));
                vec![ChatEvent::TurnFinished {
                    error: failed.then(|| {
                        text(&message, "result").unwrap_or_else(|| {
                            format!(
                                "the turn ended with {}",
                                text(&message, "subtype").unwrap_or_default()
                            )
                        })
                    }),
                }]
            }
            _ => Vec::new(),
        }
    }
}

fn blocks(message: &Value) -> impl Iterator<Item = &Value> {
    message["message"]["content"]
        .as_array()
        .into_iter()
        .flatten()
}

/// A tool result's text: a string, or text blocks.
fn result_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        other => other.to_string(),
    }
}
