use super::*;

fn options() -> ChatOptions {
    ChatOptions {
        kind: AgentKind::ClaudeCode,
        model: Some("sonnet".into()),
        resume: Some("abc".into()),
        instructions: "Be brief.".into(),
        workdir: PathBuf::from("/tmp/chat"),
        mcp: McpEndpoint {
            base: "http://127.0.0.1:5000".into(),
            token: "t".into(),
        },
    }
}

#[test]
fn claude_runs_with_quicksilver_tools_only() {
    let args = claude::arguments(&options(), "/tmp/chat/mcp.json");
    let after = |flag: &str| {
        args.iter()
            .position(|a| a == flag)
            .and_then(|i| args.get(i + 1))
            .cloned()
    };
    assert_eq!(after("--tools").as_deref(), Some(""), "no built-in tools");
    assert!(args.contains(&"--strict-mcp-config".to_owned()));
    assert_eq!(after("--mcp-config").as_deref(), Some("/tmp/chat/mcp.json"));
    assert_eq!(after("--setting-sources").as_deref(), Some(""), "no hooks");
    assert_eq!(after("--allowedTools").as_deref(), Some("mcp__quicksilver"));
    assert_eq!(after("--model").as_deref(), Some("sonnet"));
    assert_eq!(after("--resume").as_deref(), Some("abc"));
    assert_eq!(
        options().mcp.url(AgentKind::ClaudeCode),
        "http://127.0.0.1:5000/c/chat-claude-code/mcp"
    );
}

#[test]
fn claude_lines_become_chat_events() {
    let mut turn = claude::Turn::default();
    let lines = [
        r#"{"type":"system","subtype":"init","session_id":"s1","model":"claude-sonnet"}"#,
        r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Hmm"}}}"#,
        r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Let me look."}}}"#,
        r#"{"type":"stream_event","event":{"type":"content_block_start","content_block":{"type":"tool_use","id":"t1","name":"mcp__quicksilver__run_query"}}}"#,
        r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"mcp__quicksilver__run_query","input":{"sql":"select 1"}}]}}"#,
        r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"{\"rows\":[1]}"}]}]}}"#,
        r#"{"type":"system","subtype":"init","session_id":"s1"}"#,
        r#"{"type":"result","subtype":"success","is_error":false,"result":"Done"}"#,
        r#"{"type":"result","subtype":"error_max_turns","is_error":true}"#,
        "not json",
    ];
    let events: Vec<ChatEvent> = lines.iter().flat_map(|l| turn.parse(l)).collect();
    assert_eq!(
        events,
        [
            ChatEvent::Started {
                session: Some("s1".into()),
                model: Some("claude-sonnet".into())
            },
            ChatEvent::Thinking { text: "Hmm".into() },
            ChatEvent::Text {
                text: "Let me look.".into()
            },
            ChatEvent::ToolStarted {
                id: "t1".into(),
                name: "run_query".into()
            },
            ChatEvent::ToolInput {
                id: "t1".into(),
                input: r#"{"sql":"select 1"}"#.into()
            },
            ChatEvent::ToolFinished {
                id: "t1".into(),
                ok: true,
                output: r#"{"rows":[1]}"#.into()
            },
            ChatEvent::TurnFinished { error: None },
            ChatEvent::TurnFinished {
                error: Some("the turn ended with error_max_turns".into())
            },
        ]
    );
}

#[test]
fn long_text_is_shortened_on_a_character_boundary() {
    assert_eq!(shorten("héllo", 3), "hél…");
    assert_eq!(shorten("hi", 3), "hi");
}
