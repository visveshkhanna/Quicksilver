use std::sync::{Arc, Mutex};

use qs_core::{ConnectionConfig, Engine};
use qs_service::Service;
use qs_store::{AgentAccess, DataDir, MemorySecrets, PasswordChange, ProfileFields, Store};
use serde_json::{Map, Value, json};

use super::*;

/// What the app was told, in order.
#[derive(Default)]
struct Seen {
    activity: Mutex<Vec<Activity>>,
    shown: Mutex<Vec<Show>>,
    asked: Mutex<Vec<Approval>>,
    /// The answer the "user" gives to every approval.
    approve: Mutex<Option<bool>>,
    agents: Mutex<Option<std::sync::Weak<Agents>>>,
}

struct FakeApp(Arc<Seen>);

impl App for FakeApp {
    fn activity(&self, activity: Activity) {
        lock(&self.0.activity).push(activity);
    }
    fn show(&self, show: Show) {
        lock(&self.0.shown).push(show);
    }
    fn ask(&self, approval: Approval) {
        let id = approval.id;
        lock(&self.0.asked).push(approval);
        let answer = *lock(&self.0.approve);
        let agents = lock(&self.0.agents).clone();
        if let (Some(answer), Some(agents)) = (answer, agents.and_then(|w| w.upgrade())) {
            tokio::spawn(async move { agents.answer(id, answer) });
        }
    }
}

struct World {
    _dir: tempfile::TempDir,
    agents: Arc<Agents>,
    seen: Arc<Seen>,
    store: Arc<Store>,
}

/// A store with one SQLite shop, `shop`, at `access`, and one connection agents may not see.
async fn world(access: AgentAccess) -> World {
    let dir = tempfile::tempdir().expect("dir");
    let db = dir.path().join("shop.db");
    // Make the database.
    let mut config = ConnectionConfig::new(Engine::Sqlite);
    config.path = Some(db.clone());
    config.options.insert("create".into(), "true".into());
    let service = Service::new();
    let s = service.connect(&config).await.expect("creates").id;
    service
        .run(
            s,
            "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, email TEXT);
             CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers (id), total NUMERIC);
             INSERT INTO customers VALUES (1, 'Ada', 'ada@example.com'), (2, 'Grace', NULL);
             INSERT INTO orders VALUES (10, 1, 12.5), (11, 1, 3), (12, 2, 40);",
            qs_service::ExecuteOptions { row_cap: Some(0) },
            &qs_service::CancellationToken::new(),
            |_| {},
        )
        .await
        .expect("seeds");
    service.disconnect(s);

    let store = Arc::new(
        Store::open(
            DataDir::at(dir.path().join("data")),
            Box::new(MemorySecrets::new()),
        )
        .expect("store"),
    );
    let mut fields = ProfileFields::from_config("shop", &config);
    fields.options.clear();
    fields.agents = access;
    store
        .create_profile(fields, PasswordChange::Keep)
        .expect("profile");
    let mut hidden = ProfileFields::from_config("secret", &config);
    hidden.options.clear();
    store
        .create_profile(hidden, PasswordChange::Keep)
        .expect("profile");

    let seen = Arc::new(Seen::default());
    let agents = Agents::new(
        service,
        Arc::clone(&store),
        Arc::new(FakeApp(Arc::clone(&seen))),
    );
    *lock(&seen.agents) = Some(Arc::downgrade(&agents));
    World {
        _dir: dir,
        agents,
        seen,
        store,
    }
}

fn args(value: Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

#[tokio::test(flavor = "multi_thread")]
async fn agents_see_only_the_connections_they_are_allowed() {
    let w = world(AgentAccess::ReadOnly).await;
    let listed = w
        .agents
        .call("list_connections", args(json!({})), "Claude Code")
        .await
        .expect("lists");
    let names: Vec<&str> = listed["connections"]
        .as_array()
        .map(|a| a.iter().filter_map(|c| c["name"].as_str()).collect())
        .unwrap_or_default();
    assert_eq!(names, ["shop"]);
    let refused = w
        .agents
        .call(
            "run_query",
            args(json!({ "connection": "secret", "sql": "select 1" })),
            "Claude Code",
        )
        .await
        .expect_err("off");
    assert!(
        refused.to_string().contains("agents are off for secret"),
        "{refused}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn queries_read_mask_personal_columns_and_show_in_the_app() {
    let w = world(AgentAccess::ReadOnly).await;
    let out = w
        .agents
        .call(
            "run_query",
            args(json!({ "connection": "shop", "sql": "select id, name, email from customers order by id", "max_rows": 1, "title": "Who are they" })),
            "Claude Code",
        )
        .await
        .expect("runs");
    assert_eq!(out["total_rows"], 2);
    assert_eq!(out["truncated"], true);
    assert_eq!(out["rows"][0]["name"], "Ada");
    assert_eq!(out["rows"][0]["email"], "•••• (masked: personal data)");
    assert_eq!(out["masked_columns"], json!(["email"]));

    let activity = lock(&w.seen.activity).clone();
    assert_eq!(activity.len(), 1);
    assert_eq!(activity[0].agent, "Claude Code");
    assert_eq!(activity[0].title.as_deref(), Some("Who are they"));
    assert_eq!(
        activity[0].result_ids.len(),
        1,
        "the app shows the same result"
    );

    let history = w
        .store
        .state()
        .history(&qs_store::HistoryQuery::default())
        .expect("history");
    assert_eq!(history[0].source.as_deref(), Some("Claude Code"));
}

#[tokio::test(flavor = "multi_thread")]
async fn linked_queries_join_sources_agents_may_read() {
    let w = world(AgentAccess::ReadOnly).await;
    let out = w
        .agents
        .call(
            "run_linked_query",
            args(json!({
                "sources": [
                    { "connection": "shop", "alias": "crm" },
                    { "connection": "shop", "alias": "sales" }
                ],
                "sql": "select c.name, c.email, sum(o.total) as spent from crm.main.customers c join sales.main.orders o on o.customer_id = c.id group by c.name, c.email order by c.name",
                "title": "Spend per customer"
            })),
            "Claude Code",
        )
        .await
        .expect("runs");
    assert_eq!(out["total_rows"], 2);
    assert_eq!(out["rows"][0]["name"], "Ada");
    assert_eq!(out["rows"][0]["email"], "•••• (masked: personal data)");
    let reads = out["sources_read"].as_array().expect("reads");
    assert_eq!(reads.len(), 2);
    assert_eq!(reads[1]["alias"], "sales");
    assert_eq!(reads[1]["rows"], 3);

    let activity = lock(&w.seen.activity).clone();
    let linked = activity[0].linked.as_ref().expect("a linked activity");
    assert_eq!(linked[1].alias, "sales");
    assert_eq!(
        activity[0].result_ids.len(),
        1,
        "the app shows the same result"
    );
    let history = w
        .store
        .state()
        .history(&qs_store::HistoryQuery::default())
        .expect("history");
    assert_eq!(history[0].source.as_deref(), Some("Claude Code"));

    // A connection agents may not use cannot be a source.
    let refused = w
        .agents
        .call(
            "run_linked_query",
            args(json!({
                "sources": [
                    { "connection": "shop", "alias": "crm" },
                    { "connection": "secret", "alias": "other" }
                ],
                "sql": "select 1"
            })),
            "Claude Code",
        )
        .await
        .expect_err("secret is off");
    assert!(refused.to_string().contains("secret"), "{refused}");
    // And a linked query never writes.
    w.agents
        .call(
            "run_linked_query",
            args(json!({
                "sources": [{ "connection": "shop", "alias": "crm" }],
                "sql": "delete from crm.main.orders"
            })),
            "Claude Code",
        )
        .await
        .expect_err("read only");
}

#[tokio::test(flavor = "multi_thread")]
async fn agents_read_kept_notes_and_suggest_new_ones() {
    let w = world(AgentAccess::ReadOnly).await;
    let call = |tool: &'static str, value: Value| {
        let agents = w.agents.clone();
        async move { agents.call(tool, args(value), "Claude Code").await }
    };
    let shop = w
        .store
        .profiles()
        .into_iter()
        .find(|p| p.fields.name == "shop")
        .expect("shop");
    w.store
        .state()
        .save_note(
            &qs_store::NoteFields {
                id: None,
                profile_id: shop.id.clone(),
                database: None,
                subject: Some("main.orders.total".into()),
                text: "Totals are in pounds, VAT included.".into(),
                source: None,
                kept: true,
            },
            1,
        )
        .expect("note");

    let secret = w
        .store
        .profiles()
        .into_iter()
        .find(|p| p.fields.name == "secret")
        .expect("secret");
    let end = |profile: &str, table: &str, column: &str| qs_store::LinkEnd {
        profile_id: profile.into(),
        database: None,
        schema: "main".into(),
        table: table.into(),
        column: column.into(),
    };
    w.store
        .state()
        .save_link(
            &end(&shop.id, "orders", "customer_id"),
            &end(&shop.id, "customers", "id"),
            1,
        )
        .expect("link");
    // A link to a connection agents may not use stays hidden.
    w.store
        .state()
        .save_link(
            &end(&secret.id, "payments", "order_id"),
            &end(&shop.id, "orders", "id"),
            1,
        )
        .expect("link");

    let listed = call("list_connections", json!({})).await.expect("lists");
    assert_eq!(listed["connections"][0]["notes"], 1);
    let described = call(
        "describe_table",
        json!({ "connection": "shop", "table": "orders" }),
    )
    .await
    .expect("describes");
    assert_eq!(
        described["notes"][0]["note"],
        "Totals are in pounds, VAT included."
    );
    let links = described["links"].as_array().expect("links");
    assert_eq!(links.len(), 1, "{links:?}");
    assert_eq!(links[0]["column"], "customer_id");
    assert_eq!(links[0]["joins"]["table"], "main.customers");

    let suggested = call(
        "suggest_note",
        json!({ "connection": "shop", "subject": "main.customers", "text": "Grace has no email." }),
    )
    .await
    .expect("suggests");
    assert_eq!(suggested["suggested"], true);
    // Not read by agents until the user keeps it.
    let notes = call("read_notes", json!({ "connection": "shop" }))
        .await
        .expect("reads");
    assert_eq!(notes["notes"].as_array().expect("list").len(), 1);
    let waiting = w
        .store
        .state()
        .notes(Some(&shop.id))
        .expect("notes")
        .into_iter()
        .find(|n| !n.kept)
        .expect("a suggestion");
    assert_eq!(waiting.source.as_deref(), Some("Claude Code"));
    w.store.state().keep_note(waiting.id, 2).expect("keeps");
    let notes = call(
        "read_notes",
        json!({ "connection": "shop", "table": "main.customers" }),
    )
    .await
    .expect("reads");
    assert_eq!(notes["notes"][0]["note"], "Grace has no email.");

    // The user can keep agents away from notes.
    w.agents.set_rules(Rules {
        notes: false,
        suggest_notes: false,
        ..Rules::default()
    });
    assert!(
        call("read_notes", json!({ "connection": "shop" }))
            .await
            .is_err()
    );
    assert!(
        call("suggest_note", json!({ "connection": "shop", "text": "x" }))
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn writes_are_refused_by_the_tool_and_by_the_database() {
    let w = world(AgentAccess::ReadOnly).await;
    let refused = w
        .agents
        .call(
            "run_query",
            args(json!({ "connection": "shop", "sql": "delete from orders" })),
            "Cursor",
        )
        .await
        .expect_err("refused");
    assert!(refused.to_string().contains("only reads"), "{refused}");

    // Even a write the classifier missed fails: the session is read-only.
    let allowed = w.agents.connection("shop").expect("allowed");
    let session = w
        .agents
        .session(&allowed, None, false)
        .await
        .expect("session");
    let failed = Mutex::new(None);
    w.agents
        .service()
        .run(
            session,
            "insert into orders values (99, 1, 1)",
            qs_service::ExecuteOptions { row_cap: Some(0) },
            &qs_service::CancellationToken::new(),
            |e| {
                if let qs_service::RunEvent::Failed { error, .. } = e {
                    *lock(&failed) = Some(error.to_string());
                }
            },
        )
        .await
        .expect("ran");
    let failed = lock(&failed).clone().unwrap_or_default();
    assert!(failed.contains("readonly"), "{failed}");

    // And proposing a write needs a connection set to ask for writes.
    let proposal = w
        .agents
        .call(
            "propose_write",
            args(json!({ "connection": "shop", "sql": "delete from orders", "reason": "x" })),
            "Cursor",
        )
        .await
        .expect_err("read-only connection");
    assert!(proposal.to_string().contains("may only read"), "{proposal}");
}

#[tokio::test(flavor = "multi_thread")]
async fn proposed_writes_run_only_when_the_user_approves() {
    let w = world(AgentAccess::AskForWrites).await;
    let propose = |sql: &'static str| {
        let agents = Arc::clone(&w.agents);
        async move {
            agents
                .call(
                    "propose_write",
                    args(json!({ "connection": "shop", "sql": sql, "reason": "tidy up" })),
                    "Claude Code",
                )
                .await
                .expect("answered")
        }
    };
    *lock(&w.seen.approve) = Some(false);
    let declined = propose("delete from orders where total < 5").await;
    assert_eq!(declined["approved"], false);

    *lock(&w.seen.approve) = Some(true);
    let approved =
        propose("delete from orders where total < 5; update orders set total = 41 where id = 12")
            .await;
    assert_eq!(approved["approved"], true, "{approved}");
    let asked = lock(&w.seen.asked).clone();
    assert_eq!(asked.len(), 2);
    assert_eq!(asked[1].statements.len(), 2);
    assert_eq!(asked[1].reason.as_deref(), Some("tidy up"));

    let left = w
        .agents
        .call(
            "run_query",
            args(
                json!({ "connection": "shop", "sql": "select id, total from orders order by id" }),
            ),
            "Claude Code",
        )
        .await
        .expect("reads");
    assert_eq!(left["total_rows"], 2, "{left}");
    assert_eq!(left["rows"][1]["total"].as_f64(), Some(41.0), "{left}");
}

#[tokio::test(flavor = "multi_thread")]
async fn connections_are_found_by_host_and_listed_with_it() {
    let w = world(AgentAccess::ReadOnly).await;
    let postgres = |name: &str, host: &str, port: Option<u16>, user: &str| {
        let mut config = ConnectionConfig::new(Engine::Postgres);
        config.host = Some(host.into());
        config.port = port;
        config.user = Some(user.into());
        let mut fields = ProfileFields::from_config(name, &config);
        fields.agents = AgentAccess::ReadOnly;
        w.store
            .create_profile(fields, PasswordChange::Keep)
            .expect("profile")
    };
    let orders = postgres("orders", "192.168.1.163", None, "alice");
    let billing = postgres("billing", "192.168.1.163", Some(6543), "bob");
    let id = |name: &str| w.agents.connection(name).map(|a| a.profile.id);
    assert_eq!(id("192.168.1.163:5432").ok(), Some(orders.id.clone()));
    assert_eq!(id("bob@192.168.1.163").ok(), Some(billing.id.clone()));
    assert_eq!(id("alice@192.168.1.163:5432").ok(), Some(orders.id));
    let both = id("192.168.1.163").expect_err("two match");
    assert!(both.to_string().contains("matches 2 connections"), "{both}");

    let listed = w
        .agents
        .call("list_connections", Map::new(), "Cursor")
        .await
        .expect("lists");
    let billing = listed["connections"]
        .as_array()
        .and_then(|l| l.iter().find(|c| c["name"] == "billing"))
        .cloned()
        .unwrap_or_default();
    assert_eq!(
        (&billing["host"], &billing["port"], &billing["user"]),
        (&json!("192.168.1.163"), &json!(6543), &json!("bob"))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn allow_anything_runs_writes_without_asking() {
    let w = world(AgentAccess::Full).await;
    let call = |tool: &'static str, sql: &'static str| {
        let agents = Arc::clone(&w.agents);
        async move {
            agents
                .call(
                    tool,
                    args(json!({ "connection": "shop", "sql": sql })),
                    "Cursor",
                )
                .await
                .expect("ran")
        }
    };
    let changed = call("run_query", "update orders set total = 7 where id = 12").await;
    assert_eq!(changed["rows_changed"], 1, "{changed}");
    let proposed = call(
        "propose_write",
        "create table notes (id integer primary key)",
    )
    .await;
    assert_eq!(proposed["approved"], true, "{proposed}");
    assert!(lock(&w.seen.asked).is_empty(), "nobody was asked");
    let read = call("run_query", "select total from orders where id = 12").await;
    assert_eq!(read["rows"][0]["total"].as_f64(), Some(7.0), "{read}");
    // Every statement is still shown in the app.
    assert_eq!(lock(&w.seen.activity).len(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn tables_are_described_and_their_joins_found() {
    let w = world(AgentAccess::ReadOnly).await;
    let described = w
        .agents
        .call(
            "describe_table",
            args(json!({ "connection": "shop", "table": "orders" })),
            "Claude Code",
        )
        .await
        .expect("describes");
    assert_eq!(described["columns"][0]["primary_key"], true);
    assert_eq!(described["references"][0]["to"], "main.customers(id)");

    let related = w
        .agents
        .call(
            "related_tables",
            args(json!({ "connection": "shop", "table": "customers" })),
            "Claude Code",
        )
        .await
        .expect("related");
    assert_eq!(related["related"][0]["table"], "orders");
    assert_eq!(
        related["related"][0]["join_on"],
        "orders.customer_id = customers.id"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn favourites_are_saved_listed_and_run_by_name() {
    let w = world(AgentAccess::ReadOnly).await;
    w.agents
        .call("save_favourite", args(json!({ "name": "Big orders", "sql": "select * from orders where total > 10", "connection": "shop" })), "Claude Code")
        .await
        .expect("saved");
    let listed = w
        .agents
        .call("list_favourites", args(json!({})), "Claude Code")
        .await
        .expect("lists");
    assert_eq!(listed["favourites"][0]["name"], "Big orders");
    let ran = w
        .agents
        .call(
            "run_favourite",
            args(json!({ "name": "big orders" })),
            "Claude Code",
        )
        .await
        .expect("runs");
    assert_eq!(ran["total_rows"], 2);
    let shown = w
        .agents
        .call(
            "show_in_app",
            args(json!({ "connection": "shop", "sql": "select 1", "title": "Look" })),
            "Claude Code",
        )
        .await
        .expect("shows");
    assert_eq!(shown["ran"], true);
    assert_eq!(lock(&w.seen.shown)[0].title.as_deref(), Some("Look"));
}

#[test]
fn clients_are_named_as_people_know_them() {
    assert_eq!(agent_name(Some("claude-code")), "Claude Code");
    assert_eq!(agent_name(Some("Cursor")), "Cursor");
    assert_eq!(agent_name(None), "An agent");
    let caller = |id: Option<&str>, name: Option<&str>| Caller {
        id: id.map(str::to_owned),
        name: name.map(str::to_owned),
        version: None,
    };
    // Its URL wins; then its own name.
    assert_eq!(
        caller(Some("vscode"), Some("Visual Studio Code")).identify(),
        ("vscode".into(), "VS Code".into())
    );
    assert_eq!(
        caller(None, Some("Zed Agent")).identify(),
        ("zed-agent".into(), "Zed Agent".into())
    );
    assert_eq!(
        caller(Some("my-bot"), None).identify(),
        ("my-bot".into(), "An agent".into())
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_user_rules_what_agents_may_do() {
    let w = world(AgentAccess::AskForWrites).await;
    w.agents.set_rules(Rules {
        queries: false,
        max_rows: 2,
        ..Rules::default()
    });
    let refused = w
        .agents
        .call(
            "run_query",
            args(json!({ "connection": "shop", "sql": "select 1" })),
            "Cursor",
        )
        .await
        .expect_err("queries are off");
    assert!(
        refused
            .to_string()
            .contains("does not let agents run queries"),
        "{refused}"
    );
    // Favourites still run, capped at the rule's row limit.
    w.agents
        .call(
            "save_favourite",
            args(json!({ "name": "all orders", "connection": "shop", "sql": "select * from orders" })),
            "Cursor",
        )
        .await
        .expect("saved");
    let ran = w
        .agents
        .call(
            "run_favourite",
            args(json!({ "name": "all orders" })),
            "Cursor",
        )
        .await
        .expect("ran");
    assert_eq!(ran["rows"].as_array().map(Vec::len), Some(2), "{ran}");
}

#[test]
fn agents_seen_are_remembered_most_recent_first() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("agents.json");
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("runtime");
    let w = rt.block_on(world(AgentAccess::ReadOnly));
    w.agents.remember_clients_in(path.clone());
    let cursor = Caller {
        id: Some("cursor".into()),
        ..Caller::default()
    };
    let claude = Caller {
        id: Some("claude-code".into()),
        name: Some("claude-code".into()),
        version: Some("2.1".into()),
    };
    w.agents.saw(&cursor, None, 1);
    w.agents.saw(&claude, Some("run_query"), 2);
    w.agents.saw(&cursor, Some("describe_table"), 3);
    let seen = w.agents.clients();
    assert_eq!(
        seen.iter()
            .map(|c| (c.id.as_str(), c.calls, c.first_seen_ms, c.last_seen_ms))
            .collect::<Vec<_>>(),
        [("cursor", 1, 1, 3), ("claude-code", 1, 2, 2)]
    );
    let again = rt.block_on(world(AgentAccess::ReadOnly));
    again.agents.remember_clients_in(path);
    assert_eq!(again.agents.clients(), seen);
    again.agents.forget_client("cursor");
    assert_eq!(again.agents.clients().len(), 1);
}

/// The JSON-RPC message in a response, sent as JSON or as Server-Sent Events.
async fn message(response: reqwest::Response) -> Value {
    let text = response.text().await.expect("body");
    if let Ok(value) = serde_json::from_str(&text) {
        return value;
    }
    text.lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .filter_map(|data| serde_json::from_str::<Value>(data.trim()).ok())
        .find(|v| v.get("id").is_some())
        .unwrap_or_else(|| panic!("no message in {text:?}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn the_http_server_wants_its_token_and_answers_mcp() {
    // The test's HTTP client needs a TLS provider chosen, as the app's does.
    qs_net::tls::install_default_provider();
    let w = world(AgentAccess::ReadOnly).await;
    let running = server::serve(Arc::clone(&w.agents), 0, "s3cret".into())
        .await
        .expect("serves");
    // Set up from Quicksilver as Cursor: its own URL says who it is,
    // whatever its MCP name.
    let url = format!("http://{}/c/cursor/mcp", running.address);
    let client = reqwest::Client::new();
    let post = |body: Value, token: Option<&'static str>, session: Option<String>| {
        let mut request = client
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .header("MCP-Protocol-Version", "2025-06-18")
            .json(&body);
        if let Some(t) = token {
            request = request.header("Authorization", format!("Bearer {t}"));
        }
        if let Some(s) = session {
            request = request.header("Mcp-Session-Id", s);
        }
        request.send()
    };
    let init = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "claude-code", "version": "1" } } });
    let refused = post(init.clone(), None, None).await.expect("sent");
    assert_eq!(refused.status(), 401);
    let wrong = post(init.clone(), Some("nope"), None).await.expect("sent");
    assert_eq!(wrong.status(), 401);

    let ok = post(init, Some("s3cret"), None).await.expect("sent");
    assert_eq!(ok.status(), 200);
    let session = ok
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let body = message(ok).await;
    assert_eq!(
        body["result"]["serverInfo"]["name"], "quicksilver",
        "{body}"
    );
    let _ = post(
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
        Some("s3cret"),
        session.clone(),
    )
    .await;

    let tools = message(
        post(
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            Some("s3cret"),
            session.clone(),
        )
        .await
        .expect("sent"),
    )
    .await;
    let names: Vec<&str> = tools["result"]["tools"]
        .as_array()
        .map(|t| t.iter().filter_map(|t| t["name"].as_str()).collect())
        .unwrap_or_default();
    assert!(
        names.contains(&"run_query") && names.contains(&"propose_write"),
        "{tools}"
    );

    let called = message(
        post(
            json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "run_query", "arguments": { "connection": "shop", "sql": "select count(*) as n from orders" } } }),
            Some("s3cret"),
            session,
        )
        .await
        .expect("sent"),
    )
    .await;
    assert_eq!(
        called["result"]["structuredContent"]["rows"][0]["n"], "3",
        "{called}"
    );
    assert_eq!(lock(&w.seen.activity)[0].agent, "Cursor");
    let seen = w.agents.clients();
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert_eq!(
        (
            seen[0].id.as_str(),
            seen[0].name.as_str(),
            seen[0].client.as_deref(),
            seen[0].calls,
            seen[0].last_tool.as_deref()
        ),
        (
            "cursor",
            "Cursor",
            Some("claude-code 1"),
            1,
            Some("run_query")
        )
    );
    running.stop();
}
