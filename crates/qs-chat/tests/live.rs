//! A real chat: the installed Claude Code, answering through a real
//! Quicksilver MCP server over a SQLite shop. It uses the account Claude
//! Code is signed in to, so it runs only when asked for by name:
//! `QS_TEST_CHAT=1 cargo test -p qs-chat -- --ignored`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use qs_chat::{AgentKind, Chat, ChatEvent, ChatOptions, McpEndpoint};
use qs_core::{ConnectionConfig, Engine};
use qs_mcp::{Activity, Agents, App, Approval, Show};
use qs_service::Service;
use qs_store::{AgentAccess, DataDir, MemorySecrets, PasswordChange, ProfileFields, Store};

struct Quiet(Mutex<Vec<Activity>>);

impl App for Quiet {
    fn activity(&self, activity: Activity) {
        self.0.lock().expect("lock").push(activity);
    }
    fn show(&self, _: Show) {}
    fn ask(&self, _: Approval) {}
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "runs the installed Claude Code on the user's account"]
async fn claude_code_answers_through_quicksilver() {
    if std::env::var_os("QS_TEST_CHAT").is_none() {
        eprintln!("skipped: set QS_TEST_CHAT=1 to chat with the installed Claude Code");
        return;
    }
    let dir = tempfile::tempdir().expect("dir");
    let mut config = ConnectionConfig::new(Engine::Sqlite);
    config.path = Some(dir.path().join("shop.db"));
    config.options.insert("create".into(), "true".into());
    let service = Service::new();
    let session = service.connect(&config).await.expect("creates").id;
    service
        .run(
            session,
            "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
             INSERT INTO customers VALUES (1, 'Ada'), (2, 'Grace'), (3, 'Linus');",
            qs_service::ExecuteOptions { row_cap: Some(0) },
            &qs_service::CancellationToken::new(),
            |_| {},
        )
        .await
        .expect("seeds");
    let store = Arc::new(
        Store::open(
            DataDir::at(dir.path().join("data")),
            Box::new(MemorySecrets::new()),
        )
        .expect("store"),
    );
    let mut fields = ProfileFields::from_config("shop", &config);
    fields.options.clear();
    fields.agents = AgentAccess::ReadOnly;
    store
        .create_profile(fields, PasswordChange::Keep)
        .expect("profile");
    let app = Arc::new(Quiet(Mutex::new(Vec::new())));
    let agents = Agents::new(service, store, app.clone());
    let server = qs_mcp::server::serve(agents, 0, "secret".into())
        .await
        .expect("serves");

    let events: Arc<Mutex<Vec<ChatEvent>>> = Arc::default();
    let sink = events.clone();
    let chat = Chat::start(
        ChatOptions {
            kind: AgentKind::ClaudeCode,
            model: Some("haiku".into()),
            resume: None,
            instructions: "You answer questions about the user's databases with the quicksilver tools. Be brief.".into(),
            workdir: dir.path().join("chat"),
            mcp: McpEndpoint {
                base: format!("http://{}", server.address),
                token: "secret".into(),
            },
        },
        Arc::new(move |event| sink.lock().expect("lock").push(event)),
    )
    .await
    .expect("starts");
    chat.send("How many customers are in the shop connection? Answer with just the number.")
        .await
        .expect("sends");
    let deadline = std::time::Instant::now() + Duration::from_secs(120);
    loop {
        let done = events
            .lock()
            .expect("lock")
            .iter()
            .any(|e| matches!(e, ChatEvent::TurnFinished { .. } | ChatEvent::Ended { .. }));
        if done {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "no answer in time");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let events = events.lock().expect("lock").clone();
    for event in &events {
        if !matches!(event, ChatEvent::Text { .. } | ChatEvent::Thinking { .. }) {
            eprintln!("{event:?}");
        }
    }
    let text: String = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    eprintln!("answer: {text}");
    assert!(
        events
            .iter()
            .any(|e| matches!(e, ChatEvent::ToolStarted { .. })),
        "it used a tool"
    );
    assert!(text.contains('3'), "{text}");
    assert!(
        !app.0.lock().expect("lock").is_empty(),
        "its query showed in the app"
    );
}
