//! The tools agents call, and what each does.

use std::collections::{BTreeSet, VecDeque};
use std::sync::Mutex;
use std::time::Instant;

use qs_core::{Error, Result};
use qs_service::{CopyFormat, ExecuteOptions, ResultId, RunEvent};
use qs_sql::{Dialect, StatementKind};
use qs_store::{AgentAccess, HistoryQuery, QueryFields};
use serde_json::{Value, json};

use crate::{
    APP_ROWS, Activity, Agents, Allowed, Args, DEFAULT_ROWS, MAX_ROWS, QUERY_TIMEOUT, Rule, Show,
};

/// One tool: its name, what it does, and the arguments it takes.
pub struct ToolSpec {
    /// The name agents call it by.
    pub name: &'static str,
    /// A short title.
    pub title: &'static str,
    /// What it does, for the agent.
    pub description: &'static str,
    /// Whether it only reads (a hint clients show).
    pub read_only: bool,
    /// The user's rule that allows it.
    pub rule: Rule,
    /// The arguments, as a JSON Schema `properties` object and the
    /// required names.
    pub params: fn() -> (Value, &'static [&'static str]),
}

fn connection() -> Value {
    json!({ "type": "string", "description": "The connection: its name or id, or its host (`db.example.com`, `host:port`, `user@host`), as list_connections gives them." })
}
fn database() -> Value {
    json!({ "type": "string", "description": "The database; the connection's own when left out." })
}

/// Every tool, in the order agents see them.
pub const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: "list_connections",
        title: "List connections",
        description: "The database connections the user lets agents use, with their engine, default database and what agents may do (read, or propose writes for the user to approve). Start here.",
        read_only: true,
        rule: Rule::Always,
        params: || (json!({}), &[]),
    },
    ToolSpec {
        name: "search_tables",
        title: "Search tables",
        description: "Finds tables and views by name across every database of the allowed connections that Quicksilver has indexed. Best matches first. `schema.name` narrows by schema.",
        read_only: true,
        rule: Rule::Schema,
        params: || {
            (
                json!({ "query": { "type": "string", "description": "Part of a table or view name, or schema.name." }, "connection": connection() }),
                &["query"],
            )
        },
    },
    ToolSpec {
        name: "describe_table",
        title: "Describe a table",
        description: "A table's columns (type, nullable, default, primary key) and its foreign keys, both those it has and those pointing at it.",
        read_only: true,
        rule: Rule::Schema,
        params: || {
            (
                json!({ "connection": connection(), "database": database(), "schema": { "type": "string", "description": "The schema; public (Postgres) or main (SQLite) when left out." }, "table": { "type": "string" } }),
                &["connection", "table"],
            )
        },
    },
    ToolSpec {
        name: "related_tables",
        title: "Related tables",
        description: "The tables joined to a table by foreign keys, one or two steps away, with the columns each join uses. Useful before writing a join.",
        read_only: true,
        rule: Rule::Schema,
        params: || {
            (
                json!({ "connection": connection(), "database": database(), "schema": { "type": "string" }, "table": { "type": "string" }, "depth": { "type": "integer", "minimum": 1, "maximum": 2, "description": "Steps to follow (default 1)." } }),
                &["connection", "table"],
            )
        },
    },
    ToolSpec {
        name: "run_query",
        title: "Run a read-only query",
        description: "Runs SQL that only reads, on a session the database keeps read-only, and returns up to max_rows rows. The user sees the query and its full result live in Quicksilver. Writes are refused here; use propose_write.",
        read_only: true,
        rule: Rule::Queries,
        params: || {
            (
                json!({ "connection": connection(), "database": database(), "sql": { "type": "string" }, "max_rows": { "type": "integer", "minimum": 1, "maximum": MAX_ROWS, "description": "Rows to return (default 200)." }, "title": { "type": "string", "description": "What the query is for, shown to the user." } }),
                &["connection", "sql"],
            )
        },
    },
    ToolSpec {
        name: "run_linked_query",
        title: "Run one query across several databases",
        description: "Runs one read-only query that joins tables from different connections or databases (Postgres with SQLite, prod with analytics…). Give each source an alias and write its tables as alias.schema.table (SQLite: alias.main.table). The SQL is the query engine's, close to PostgreSQL. Each source is read on a read-only connection, sent only the columns and simple filters the query needs; the joins run in Quicksilver. The user sees the query live in Quicksilver.",
        read_only: true,
        rule: Rule::Queries,
        params: || {
            (
                json!({
                    "sources": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "properties": {
                                "connection": connection(),
                                "database": database(),
                                "alias": { "type": "string", "description": "The name the query uses for this source: lower-case letters, digits and _." }
                            },
                            "required": ["connection", "alias"]
                        }
                    },
                    "sql": { "type": "string" },
                    "max_rows": { "type": "integer", "minimum": 1, "maximum": MAX_ROWS, "description": "Rows to return (default 200)." },
                    "title": { "type": "string", "description": "What the query is for, shown to the user." }
                }),
                &["sources", "sql"],
            )
        },
    },
    ToolSpec {
        name: "explain_query",
        title: "Explain a query",
        description: "The engine's plan for a query, without running it: the steps, their estimated costs and rows (Postgres), to spot sequential scans and missing indexes.",
        read_only: true,
        rule: Rule::Queries,
        params: || {
            (
                json!({ "connection": connection(), "database": database(), "sql": { "type": "string" } }),
                &["connection", "sql"],
            )
        },
    },
    ToolSpec {
        name: "show_in_app",
        title: "Show in Quicksilver",
        description: "Opens SQL in a new Quicksilver tab for the user, and runs it there if it only reads, so they can look at the rows themselves: sort, filter, scroll a large result. Tell the user what you opened.",
        read_only: true,
        rule: Rule::OpenTabs,
        params: || {
            (
                json!({ "connection": connection(), "database": database(), "sql": { "type": "string" }, "title": { "type": "string", "description": "The tab's title." } }),
                &["connection", "sql"],
            )
        },
    },
    ToolSpec {
        name: "search_history",
        title: "Search history",
        description: "Queries run before, by the user or by agents, newest first, with where they ran, how long they took and whether they failed. Repeats are one entry with a count.",
        read_only: true,
        rule: Rule::History,
        params: || {
            (
                json!({ "text": { "type": "string", "description": "Words the SQL contains." }, "connection": connection(), "failed_only": { "type": "boolean" }, "limit": { "type": "integer", "minimum": 1, "maximum": 100 } }),
                &[],
            )
        },
    },
    ToolSpec {
        name: "list_favourites",
        title: "List favourites",
        description: "The user's saved queries, by name, with their SQL and where they run.",
        read_only: true,
        rule: Rule::Favourites,
        params: || (json!({ "connection": connection() }), &[]),
    },
    ToolSpec {
        name: "run_favourite",
        title: "Run a favourite",
        description: "Runs one of the user's saved queries by name, read-only, like run_query. A favourite saved for any connection needs `connection`.",
        read_only: true,
        rule: Rule::Favourites,
        params: || {
            (
                json!({ "name": { "type": "string" }, "connection": connection(), "database": database(), "max_rows": { "type": "integer", "minimum": 1, "maximum": MAX_ROWS } }),
                &["name"],
            )
        },
    },
    ToolSpec {
        name: "save_favourite",
        title: "Save a favourite",
        description: "Saves a useful query to the user's favourites in Quicksilver, named, for a connection (or any connection when left out).",
        read_only: false,
        rule: Rule::SaveFavourites,
        params: || {
            (
                json!({ "name": { "type": "string" }, "sql": { "type": "string" }, "connection": connection(), "database": database() }),
                &["name", "sql"],
            )
        },
    },
    ToolSpec {
        name: "read_notes",
        title: "Read the user's notes",
        description: "The user's notes about a connection: what columns and values mean, tables to avoid, how tables relate. Read them before writing queries on a connection you do not know. `table` narrows them to one table (schema.table).",
        read_only: true,
        rule: Rule::Notes,
        params: || {
            (
                json!({ "connection": connection(), "table": { "type": "string", "description": "schema.table, to read only that table's notes." } }),
                &["connection"],
            )
        },
    },
    ToolSpec {
        name: "suggest_note",
        title: "Suggest a note",
        description: "Suggests a short note worth remembering about a connection or table (what a status code means, a slow table, a join that works), learned while helping. The user keeps or dismisses it in Quicksilver; kept notes are given to agents from then on. One fact per note; never secrets or personal data.",
        read_only: false,
        rule: Rule::SuggestNotes,
        params: || {
            (
                json!({
                    "connection": connection(),
                    "database": database(),
                    "subject": { "type": "string", "description": "What it is about: schema.table or schema.table.column; leave out for the whole connection." },
                    "text": { "type": "string", "description": "The note, one or two sentences." }
                }),
                &["connection", "text"],
            )
        },
    },
    ToolSpec {
        name: "propose_write",
        title: "Propose a write",
        description: "Proposes SQL that changes data or the schema. Quicksilver shows every statement to the user, who approves or declines; it runs, in one transaction where the engine allows, only if approved. Only on connections set to ask for writes. Say why in `reason`.",
        read_only: false,
        rule: Rule::ProposeWrites,
        params: || {
            (
                json!({ "connection": connection(), "database": database(), "sql": { "type": "string" }, "reason": { "type": "string", "description": "Why, for the user deciding." } }),
                &["connection", "sql", "reason"],
            )
        },
    },
];

impl Agents {
    /// Calls tool `name` for `agent` with `args`, returning what the agent
    /// sees.
    pub async fn call(
        &self,
        name: &str,
        args: serde_json::Map<String, Value>,
        agent: &str,
    ) -> Result<Value> {
        let args = Args(args);
        if let Some(spec) = TOOLS.iter().find(|t| t.name == name)
            && !self.rules().allows(spec.rule)
        {
            return Err(Error::config(format!(
                "the user does not let agents {} (Quicksilver: AI agents, Rules)",
                spec.rule.what()
            )));
        }
        match name {
            "list_connections" => Ok(self.list_connections()),
            "search_tables" => self.search_tables(&args),
            "describe_table" => self.describe_table(&args).await,
            "related_tables" => self.related_tables(&args).await,
            "run_query" => {
                let allowed = self.connection(&args.required("connection")?)?;
                let rows = args
                    .number("max_rows")
                    .unwrap_or(DEFAULT_ROWS)
                    .clamp(1, self.max_rows());
                self.read(
                    agent,
                    &allowed,
                    args.text("database"),
                    &args.required("sql")?,
                    rows,
                    args.text("title"),
                )
                .await
            }
            "run_linked_query" => self.run_linked(&args, agent).await,
            "explain_query" => self.explain(&args).await,
            "show_in_app" => self.show_in_app(&args, agent),
            "search_history" => self.search_history(&args),
            "list_favourites" => self.list_favourites(&args),
            "run_favourite" => self.run_favourite(&args, agent).await,
            "save_favourite" => self.save_favourite(&args),
            "propose_write" => self.propose_write(&args, agent).await,
            "read_notes" => self.read_notes(&args),
            "suggest_note" => self.suggest_note(&args, agent),
            other => Err(Error::config(format!("there is no tool named {other}"))),
        }
    }

    fn list_connections(&self) -> Value {
        let notes = if self.rules().allows(Rule::Notes) {
            self.store().state().notes(None).unwrap_or_default()
        } else {
            Vec::new()
        };
        let list: Vec<Value> = self
            .allowed()
            .into_iter()
            .map(|a| {
                let f = &a.profile.fields;
                let noted = notes
                    .iter()
                    .filter(|n| n.kept && n.profile_id == a.profile.id)
                    .count();
                json!({
                    "notes": noted,
                    "name": f.name,
                    "id": a.profile.id,
                    "engine": qs_core::Engine::display_name(f.engine),
                    "host": f.host,
                    "port": f.port,
                    "user": f.user,
                    "database": f.database,
                    "file": f.path,
                    "folder": f.project,
                    "agents_may": match a.access {
                        AgentAccess::AskForWrites => "read, and propose writes for the user to approve",
                        AgentAccess::Full => "anything, writes included, without asking (run_query runs them)",
                        _ => "read",
                    },
                })
            })
            .collect();
        json!({
            "connections": list,
            "note": if list.is_empty() { "The user has not let agents use any connection yet. They can turn it on per connection in Quicksilver: Edit connection, then Agents." } else { "" },
        })
    }

    fn search_tables(&self, args: &Args) -> Result<Value> {
        let query = args.required("query")?.to_lowercase();
        let allowed = match args.text("connection") {
            Some(c) => vec![self.connection(&c)?],
            None => self.allowed(),
        };
        let (schema_part, name_part) = match query.rsplit_once('.') {
            Some((s, n)) => (Some(s.to_owned()), n.to_owned()),
            None => (None, query.clone()),
        };
        let mut found: Vec<(u8, Value)> = Vec::new();
        let catalog = self.store().state().catalog(None)?;
        for entry in catalog {
            let Some(allowed) = allowed.iter().find(|a| a.profile.id == entry.profile_id) else {
                continue;
            };
            let (Some(schema), Some(name)) = (&entry.schema, &entry.name) else {
                continue;
            };
            if let Some(s) = &schema_part
                && !schema.to_lowercase().starts_with(s)
            {
                continue;
            }
            let lower = name.to_lowercase();
            let rank = if lower == name_part {
                0
            } else if lower.starts_with(&name_part) {
                1
            } else if lower.contains(&name_part) {
                2
            } else {
                continue;
            };
            found.push((
                rank,
                json!({
                    "connection": allowed.profile.fields.name,
                    "database": entry.database,
                    "schema": schema,
                    "name": name,
                    "kind": entry.kind,
                }),
            ));
        }
        found.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| a.1["name"].as_str().cmp(&b.1["name"].as_str()))
        });
        let total = found.len();
        let tables: Vec<Value> = found.into_iter().take(50).map(|(_, v)| v).collect();
        Ok(json!({
            "tables": tables,
            "total": total,
            "note": "Only databases Quicksilver has indexed are searched; opening a connection in Quicksilver indexes its databases.",
        }))
    }

    async fn describe_table(&self, args: &Args) -> Result<Value> {
        let allowed = self.connection(&args.required("connection")?)?;
        let database = args.text("database");
        let table = args.required("table")?;
        let session = self.session(&allowed, database.clone(), false).await?;
        let schema = args
            .text("schema")
            .unwrap_or_else(|| default_schema(&allowed));
        let columns = self.service().columns(session, &schema, &table).await?;
        if columns.is_empty() {
            return Err(Error::config(format!(
                "{schema}.{table} has no columns here: check the name with search_tables"
            )));
        }
        let keys = self
            .service()
            .foreign_keys(session, &schema)
            .await
            .unwrap_or_default();
        let fk = |k: &qs_service::ForeignKey| json!({ "from": format!("{}.{}({})", k.schema, k.table, k.columns.join(", ")), "to": format!("{}.{}({})", k.ref_schema, k.ref_table, k.ref_columns.join(", ")) });
        Ok(json!({
            "table": format!("{schema}.{table}"),
            "columns": columns.iter().map(|c| json!({
                "name": c.name,
                "type": c.db_type,
                "nullable": c.nullable,
                "default": c.default,
                "primary_key": c.primary_key_position.is_some(),
            })).collect::<Vec<_>>(),
            "references": keys.iter().filter(|k| k.table == table).map(fk).collect::<Vec<_>>(),
            "referenced_by": keys.iter().filter(|k| k.ref_table == table && k.ref_schema == schema).map(fk).collect::<Vec<_>>(),
            "notes": if self.rules().allows(Rule::Notes) { self.notes_for(&allowed, Some(&format!("{schema}.{table}")))? } else { Vec::new() },
            "links": self.links_for(&allowed, &schema, &table)?,
        }))
    }

    /// The kept notes about `allowed`, optionally only `table`'s
    /// (`schema.table`, its columns included).
    fn notes_for(&self, allowed: &Allowed, table: Option<&str>) -> Result<Vec<Value>> {
        let notes = self.store().state().notes(Some(&allowed.profile.id))?;
        Ok(notes
            .into_iter()
            .filter(|n| n.kept)
            .filter(|n| match (table, &n.subject) {
                (None, _) => true,
                (Some(t), Some(subject)) => {
                    subject.eq_ignore_ascii_case(t)
                        || subject
                            .to_lowercase()
                            .starts_with(&format!("{}.", t.to_lowercase()))
                }
                (Some(_), None) => false,
            })
            .map(|n| json!({ "about": n.subject, "database": n.database, "note": n.text }))
            .collect())
    }

    /// Columns of `schema.table` the user has linked to columns on other
    /// connections agents may use: joins for run_linked_query.
    fn links_for(&self, allowed: &Allowed, schema: &str, table: &str) -> Result<Vec<Value>> {
        let open = self.allowed();
        let name = |id: &str| {
            open.iter()
                .find(|a| a.profile.id == id)
                .map(|a| a.profile.fields.name.clone())
        };
        let here = |end: &qs_store::LinkEnd| {
            end.profile_id == allowed.profile.id
                && end.schema.eq_ignore_ascii_case(schema)
                && end.table.eq_ignore_ascii_case(table)
        };
        Ok(self
            .store()
            .state()
            .links()?
            .into_iter()
            .filter_map(|l| {
                let (mine, other) = if here(&l.from) {
                    (l.from, l.to)
                } else if here(&l.to) {
                    (l.to, l.from)
                } else {
                    return None;
                };
                Some(json!({
                    "column": mine.column,
                    "joins": {
                        "connection": name(&other.profile_id)?,
                        "database": other.database,
                        "table": format!("{}.{}", other.schema, other.table),
                        "column": other.column,
                    },
                    "note": "Join it with run_linked_query.",
                }))
            })
            .collect())
    }

    fn read_notes(&self, args: &Args) -> Result<Value> {
        let allowed = self.connection(&args.required("connection")?)?;
        let table = args.text("table");
        let notes = self.notes_for(&allowed, table.as_deref())?;
        Ok(json!({
            "notes": notes,
            "note": if notes.is_empty() { "No notes yet. When you learn something worth remembering, suggest_note it." } else { "" },
        }))
    }

    fn suggest_note(&self, args: &Args, agent: &str) -> Result<Value> {
        let allowed = self.connection(&args.required("connection")?)?;
        let note = self.store().state().save_note(
            &qs_store::NoteFields {
                id: None,
                profile_id: allowed.profile.id.clone(),
                database: args.text("database"),
                subject: args.text("subject"),
                text: args.required("text")?,
                source: Some(agent.to_owned()),
                kept: false,
            },
            crate::now_ms(),
        )?;
        self.app().note(note);
        Ok(json!({
            "suggested": true,
            "note": "The user will keep or dismiss it in Quicksilver. Do not repeat it in your answer.",
        }))
    }

    async fn related_tables(&self, args: &Args) -> Result<Value> {
        let allowed = self.connection(&args.required("connection")?)?;
        let database = args.text("database");
        let table = args.required("table")?;
        let depth = args.number("depth").unwrap_or(1).clamp(1, 2);
        let schema = args
            .text("schema")
            .unwrap_or_else(|| default_schema(&allowed));
        let session = self.session(&allowed, database, false).await?;
        let keys = self.service().foreign_keys(session, &schema).await?;
        let mut seen = BTreeSet::from([table.clone()]);
        let mut queue = VecDeque::from([(table.clone(), 0)]);
        let mut joins = Vec::new();
        while let Some((current, at)) = queue.pop_front() {
            if at >= depth {
                continue;
            }
            for k in &keys {
                let (other, here) = if k.table == current {
                    (&k.ref_table, true)
                } else if k.ref_table == current {
                    (&k.table, false)
                } else {
                    continue;
                };
                let on = k
                    .columns
                    .iter()
                    .zip(&k.ref_columns)
                    .map(|(a, b)| format!("{}.{a} = {}.{b}", k.table, k.ref_table))
                    .collect::<Vec<_>>()
                    .join(" AND ");
                joins.push(json!({ "table": other, "via": current, "join_on": on, "step": at + 1, "direction": if here { "references" } else { "referenced by" } }));
                if seen.insert(other.clone()) {
                    queue.push_back((other.clone(), at + 1));
                }
            }
        }
        Ok(json!({ "table": format!("{schema}.{table}"), "related": joins }))
    }

    /// Runs `sql` read-only for `agent`, showing it live in the app, and
    /// returns its first `rows` rows.
    pub(crate) async fn read(
        &self,
        agent: &str,
        allowed: &Allowed,
        database: Option<String>,
        sql: &str,
        rows: u64,
        title: Option<String>,
    ) -> Result<Value> {
        let dialect = Dialect::for_engine(allowed.profile.fields.engine);
        let writes: Vec<String> = qs_sql::classify(sql, dialect)
            .into_iter()
            .filter(|c| !matches!(c.kind, StatementKind::Read))
            .map(|c| c.text)
            .collect();
        // Allowed to do anything: writes run at once, on a writable session.
        let full = allowed.access == AgentAccess::Full;
        if !writes.is_empty() && !full {
            return Err(Error::config(format!(
                "run_query only reads, and this changes something: {}. {}",
                writes.join("; "),
                if allowed.access == AgentAccess::AskForWrites {
                    "Use propose_write to ask the user to approve it."
                } else {
                    "Agents may only read on this connection."
                }
            )));
        }
        let session = self
            .session(allowed, database.clone(), !writes.is_empty())
            .await?;
        let ran = self
            .execute(agent, allowed, database.clone(), session, sql, title)
            .await?;
        let Some(&last) = ran.results.last() else {
            return Ok(
                json!({ "rows": [], "rows_changed": ran.rows, "statements": ran.statements, "elapsed_ms": ran.elapsed_ms, "note": "The statements ran but returned no rows." }),
            );
        };
        let info = self.service().result_info(last)?;
        let take = rows.min(info.rows);
        let all: Vec<usize> = (0..info.columns.len()).collect();
        let text = self
            .service()
            .copy_rows(last, 0, take, &all, CopyFormat::Json)?;
        let mut data: Value = serde_json::from_str(&text).unwrap_or(Value::Array(Vec::new()));
        let masked = if allowed.profile.fields.agents_see_personal {
            Vec::new()
        } else {
            mask(&mut data, info.columns.iter().map(|c| c.name.as_str()))
        };
        Ok(json!({
            "columns": info.columns.iter().map(|c| json!({ "name": c.name, "type": c.db_type })).collect::<Vec<_>>(),
            "rows": data,
            "total_rows": info.rows,
            "truncated": info.rows > take,
            "capped_at": if info.rows >= APP_ROWS { Some(APP_ROWS) } else { None },
            "masked_columns": masked,
            "elapsed_ms": ran.elapsed_ms,
            "note": "The user can see this query and its full result in Quicksilver.",
        }))
    }

    /// Runs `sql` on `session` with the timeout, records it in history under
    /// `agent`, and tells the app.
    async fn execute(
        &self,
        agent: &str,
        allowed: &Allowed,
        database: Option<String>,
        session: qs_service::SessionId,
        sql: &str,
        title: Option<String>,
    ) -> Result<Ran> {
        let results: Mutex<Vec<ResultId>> = Mutex::new(Vec::new());
        let failure: Mutex<Option<qs_core::Error>> = Mutex::new(None);
        let counted: Mutex<(u64, usize)> = Mutex::new((0, 0));
        let history = qs_service::saved::HistoryRecorder::new(
            self.store_arc(),
            Some(allowed.profile.id.clone()),
            database.clone(),
            sql.to_owned(),
        )
        .by(agent);
        let cancel = qs_service::CancellationToken::new();
        let started = Instant::now();
        let run = self.service().run(
            session,
            sql,
            ExecuteOptions {
                row_cap: Some(APP_ROWS),
            },
            &cancel,
            |event: RunEvent| {
                history.observe(&event);
                match &event {
                    RunEvent::ResultStarted { result_id, .. } => {
                        crate::lock(&results).push(*result_id)
                    }
                    RunEvent::StatementFinished { outcome, .. } => {
                        let mut c = crate::lock(&counted);
                        c.0 += outcome.rows_affected.unwrap_or(outcome.rows_returned);
                        c.1 += 1;
                    }
                    RunEvent::Failed { error, .. } => *crate::lock(&failure) = Some(error.clone()),
                    _ => {}
                }
            },
        );
        let outcome = tokio::time::timeout(crate::QUERY_TIMEOUT, run).await;
        let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        let error = match outcome {
            Err(_) => {
                cancel.cancel();
                Some(Error::query(format!(
                    "the query was stopped after {} seconds",
                    QUERY_TIMEOUT.as_secs()
                )))
            }
            Ok(Err(err)) => Some(err),
            Ok(Ok(())) => crate::lock(&failure).take(),
        };
        if matches!(error, Some(Error::Closed)) {
            self.drop_session(session);
        }
        let result_ids = crate::lock(&results).clone();
        let (rows, statements) = *crate::lock(&counted);
        self.app().activity(Activity {
            agent: agent.to_owned(),
            title,
            profile_id: allowed.profile.id.clone(),
            database,
            sql: sql.to_owned(),
            result_ids: result_ids.clone(),
            rows,
            elapsed_ms,
            error: error.as_ref().map(ToString::to_string),
            linked: None,
        });
        if let Some(err) = error {
            return Err(err);
        }
        Ok(Ran {
            results: result_ids,
            statements,
            rows,
            elapsed_ms,
        })
    }

    /// Opens the sources (each read-only, each checked against what agents
    /// may do there), runs the query once, and closes them.
    async fn run_linked(&self, args: &Args, agent: &str) -> Result<Value> {
        let Some(Value::Array(wanted)) = args.0.get("sources") else {
            return Err(Error::config("sources must list at least one source"));
        };
        if wanted.is_empty() {
            return Err(Error::config("sources must list at least one source"));
        }
        let sql = args.required("sql")?;
        let rows = args
            .number("max_rows")
            .unwrap_or(DEFAULT_ROWS)
            .clamp(1, self.max_rows());
        let mut sources = Vec::new();
        let mut linked = Vec::new();
        let mut see_personal = true;
        for item in wanted {
            let item = Args(item.as_object().cloned().unwrap_or_default());
            let allowed = self.connection(&item.required("connection")?)?;
            let alias = item.required("alias")?;
            let database = item.text("database");
            let mut config = qs_service::saved::connection_config(
                &self.store_arc(),
                &allowed.profile.id,
                database.clone(),
                None,
            )
            .await
            .map_err(|err| match err {
                Error::PasswordNeeded { .. } => Error::config(format!(
                    "{} needs a password Quicksilver has not saved; connect to it in Quicksilver once, then try again",
                    allowed.profile.fields.name
                )),
                other => other,
            })?;
            config.read_only = true;
            see_personal &= allowed.profile.fields.agents_see_personal;
            linked.push(qs_store::LinkedSource {
                profile_id: allowed.profile.id.clone(),
                database,
                alias: alias.clone(),
            });
            sources.push(qs_service::linked::source(alias, config));
        }
        let open = self.service().open_linked(sources).await?;
        let ran = self
            .execute_linked(agent, open.id, &linked, &sql, args.text("title"))
            .await;
        self.service().close_linked(open.id);
        let (last, reads, elapsed_ms) = ran?;
        let info = self.service().result_info(last)?;
        let take = rows.min(info.rows);
        let all: Vec<usize> = (0..info.columns.len()).collect();
        let text = self
            .service()
            .copy_rows(last, 0, take, &all, CopyFormat::Json)?;
        let mut data: Value = serde_json::from_str(&text).unwrap_or(Value::Array(Vec::new()));
        // Personal data shows only when every source allows it.
        let masked = if see_personal {
            Vec::new()
        } else {
            mask(&mut data, info.columns.iter().map(|c| c.name.as_str()))
        };
        Ok(json!({
            "columns": info.columns.iter().map(|c| json!({ "name": c.name, "type": c.db_type })).collect::<Vec<_>>(),
            "rows": data,
            "total_rows": info.rows,
            "truncated": info.rows > take,
            "capped_at": if info.rows >= APP_ROWS { Some(APP_ROWS) } else { None },
            "masked_columns": masked,
            "sources_read": reads.iter().map(|r| json!({ "alias": r.alias, "rows": r.rows, "statements": r.statements })).collect::<Vec<_>>(),
            "elapsed_ms": elapsed_ms,
            "note": "The user can see this query and its full result in Quicksilver.",
        }))
    }

    /// Runs a linked query with the timeout, records it in history under
    /// `agent`, and tells the app. Returns its result, what each source
    /// read, and how long it took.
    async fn execute_linked(
        &self,
        agent: &str,
        id: qs_service::linked::LinkedId,
        linked: &[qs_store::LinkedSource],
        sql: &str,
        title: Option<String>,
    ) -> Result<(ResultId, Vec<qs_service::linked::SourceRead>, u64)> {
        let history =
            qs_service::saved::HistoryRecorder::new(self.store_arc(), None, None, sql.to_owned())
                .by(agent);
        let (done, mut finished) = tokio::sync::mpsc::unbounded_channel();
        let started = Instant::now();
        let run = self.service().start_linked_run(
            id,
            sql.to_owned(),
            ExecuteOptions {
                row_cap: Some(APP_ROWS),
            },
            move |event: RunEvent| {
                history.observe(&event);
                let _ = done.send(event);
            },
        )?;
        let mut result = None;
        let mut reads = Vec::new();
        let mut rows = 0;
        let outcome = tokio::time::timeout(QUERY_TIMEOUT, async {
            while let Some(event) = finished.recv().await {
                match event {
                    RunEvent::ResultStarted { result_id, .. } => result = Some(result_id),
                    RunEvent::StatementFinished { outcome, .. } => rows = outcome.rows_returned,
                    RunEvent::SourcesRead { sources } => reads = sources,
                    RunEvent::Finished { .. } => return None,
                    RunEvent::Failed { error, .. } => return Some(error),
                    _ => {}
                }
            }
            None
        })
        .await;
        let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        let error = match outcome {
            Err(_) => {
                self.service().cancel(run);
                Some(Error::query(format!(
                    "the query was stopped after {} seconds",
                    QUERY_TIMEOUT.as_secs()
                )))
            }
            Ok(error) => error,
        };
        self.app().activity(Activity {
            agent: agent.to_owned(),
            title,
            profile_id: linked
                .first()
                .map(|l| l.profile_id.clone())
                .unwrap_or_default(),
            database: None,
            sql: sql.to_owned(),
            result_ids: result.into_iter().collect(),
            rows,
            elapsed_ms,
            error: error.as_ref().map(ToString::to_string),
            linked: Some(linked.to_vec()),
        });
        if let Some(err) = error {
            return Err(err);
        }
        let result =
            result.ok_or_else(|| Error::internal("the linked query returned no result"))?;
        Ok((result, reads, elapsed_ms))
    }

    async fn explain(&self, args: &Args) -> Result<Value> {
        let allowed = self.connection(&args.required("connection")?)?;
        let session = self.session(&allowed, args.text("database"), false).await?;
        let plan = self
            .service()
            .explain(session, &args.required("sql")?)
            .await?;
        serde_json::to_value(&plan).map_err(|e| Error::internal(e.to_string()))
    }

    fn show_in_app(&self, args: &Args, agent: &str) -> Result<Value> {
        let allowed = self.connection(&args.required("connection")?)?;
        let sql = args.required("sql")?;
        let dialect = Dialect::for_engine(allowed.profile.fields.engine);
        let reads = qs_sql::classify(&sql, dialect)
            .iter()
            .all(|c| matches!(c.kind, StatementKind::Read));
        self.app().show(Show {
            agent: agent.to_owned(),
            title: args.text("title"),
            profile_id: allowed.profile.id.clone(),
            database: args.text("database"),
            sql,
            run: reads,
        });
        Ok(json!({
            "shown": true,
            "ran": reads,
            "note": if reads { "Opened in a new Quicksilver tab and run there; tell the user what to look at." } else { "Opened in a new Quicksilver tab without running, since it changes something." },
        }))
    }

    fn search_history(&self, args: &Args) -> Result<Value> {
        let profile_id = match args.text("connection") {
            Some(c) => Some(self.connection(&c)?.profile.id),
            None => None,
        };
        let allowed: BTreeSet<String> = self.allowed().into_iter().map(|a| a.profile.id).collect();
        let entries = self.store().state().history(&HistoryQuery {
            profile_id,
            text: args.text("text"),
            before_id: None,
            limit: Some(
                u32::try_from(args.number("limit").unwrap_or(20).clamp(1, 100)).unwrap_or(20),
            ),
            failed_only: args.0.get("failed_only").and_then(Value::as_bool),
            grouped: Some(true),
        })?;
        let names = self.names();
        let list: Vec<Value> = entries
            .into_iter()
            // Only history from connections agents may use.
            .filter(|e| e.profile_id.as_ref().is_some_and(|p| allowed.contains(p)))
            .map(|e| {
                json!({
                    "sql": e.sql,
                    "connection": e.profile_id.as_ref().and_then(|p| names.get(p)).cloned(),
                    "database": e.database,
                    "ran_at_ms": e.started_ms,
                    "elapsed_ms": e.elapsed_ms,
                    "rows": e.rows,
                    "error": e.error,
                    "runs": e.runs,
                    "by": e.source.unwrap_or_else(|| "the user".into()),
                })
            })
            .collect();
        Ok(json!({ "history": list }))
    }

    fn list_favourites(&self, args: &Args) -> Result<Value> {
        let allowed: BTreeSet<String> = self.allowed().into_iter().map(|a| a.profile.id).collect();
        let only = match args.text("connection") {
            Some(c) => Some(self.connection(&c)?.profile.id),
            None => None,
        };
        let names = self.names();
        let list: Vec<Value> = self
            .store()
            .state()
            .saved_queries(None)?
            .into_iter()
            .filter(|q| q.profile_id.as_ref().is_none_or(|p| allowed.contains(p)))
            .filter(|q| only.is_none() || q.profile_id.is_none() || q.profile_id == only)
            .map(|q| json!({
                "name": q.name,
                "sql": q.sql,
                "connection": q.profile_id.as_ref().and_then(|p| names.get(p)).cloned().unwrap_or_else(|| "any".into()),
                "database": q.database,
                "runs": q.run_count,
            }))
            .collect();
        Ok(json!({ "favourites": list }))
    }

    async fn run_favourite(&self, args: &Args, agent: &str) -> Result<Value> {
        let name = args.required("name")?;
        let saved = self.store().state().saved_queries(None)?;
        let query = saved
            .iter()
            .find(|q| q.name.eq_ignore_ascii_case(&name))
            .ok_or_else(|| {
                Error::config(format!(
                    "there is no favourite named {name:?}; list_favourites lists them"
                ))
            })?;
        let connection = match (&query.profile_id, args.text("connection")) {
            (_, Some(c)) => c,
            (Some(p), None) => p.clone(),
            (None, None) => {
                return Err(Error::config(format!(
                    "{} runs on any connection: say which with `connection`",
                    query.name
                )));
            }
        };
        let allowed = self.connection(&connection)?;
        let database = args.text("database").or_else(|| query.database.clone());
        let rows = args
            .number("max_rows")
            .unwrap_or(DEFAULT_ROWS)
            .clamp(1, self.max_rows());
        let result = self
            .read(
                agent,
                &allowed,
                database,
                &query.sql,
                rows,
                Some(query.name.clone()),
            )
            .await?;
        let _ = self
            .store()
            .state()
            .query_ran(&query.id, qs_store::now_ms());
        Ok(result)
    }

    fn save_favourite(&self, args: &Args) -> Result<Value> {
        let profile_id = match args.text("connection") {
            Some(c) => Some(self.connection(&c)?.profile.id),
            None => None,
        };
        let saved = self.store().state().save_query(
            &QueryFields {
                id: None,
                name: args.required("name")?,
                database: profile_id.as_ref().and(args.text("database")),
                profile_id,
                sql: args.required("sql")?,
            },
            qs_store::now_ms(),
        )?;
        Ok(
            json!({ "saved": saved.name, "note": "It is in the user's favourites in Quicksilver now (Mod+Shift+L)." }),
        )
    }

    async fn propose_write(&self, args: &Args, agent: &str) -> Result<Value> {
        let allowed = self.connection(&args.required("connection")?)?;
        if !matches!(
            allowed.access,
            AgentAccess::AskForWrites | AgentAccess::Full
        ) {
            return Err(Error::config(format!(
                "agents may only read on {}; the user can let them propose writes in Quicksilver (AI agents, Access)",
                allowed.profile.fields.name
            )));
        }
        let sql = args.required("sql")?;
        let database = args.text("database");
        let statements: Vec<String> =
            qs_sql::split(&sql, Dialect::for_engine(allowed.profile.fields.engine))
                .into_iter()
                .map(|s| s.text.to_owned())
                .collect();
        if statements.is_empty() {
            return Err(Error::config("there is no statement to run"));
        }
        // On a connection that allows anything, nobody is asked.
        let asked = allowed.access != AgentAccess::Full;
        let approved = !asked
            || self
                .approve(
                    agent,
                    &allowed,
                    database.clone(),
                    statements.clone(),
                    args.text("reason"),
                )
                .await;
        if !approved {
            return Ok(
                json!({ "approved": false, "note": "The user declined, or did not answer in time. Nothing ran." }),
            );
        }
        let session = self.session(&allowed, database.clone(), true).await?;
        let own_transaction =
            qs_sql::classify(&sql, Dialect::for_engine(allowed.profile.fields.engine))
                .iter()
                .any(|c| matches!(c.kind, StatementKind::Transaction));
        // Several statements run as one unit where the engine can undo them,
        // unless the script manages its own transaction.
        let script = if allowed.profile.fields.engine.transactional_ddl()
            && statements.len() > 1
            && !own_transaction
        {
            format!(
                "BEGIN;\n{}\nCOMMIT;",
                statements
                    .iter()
                    .map(|s| format!("{};", s.trim_end_matches(';')))
                    .collect::<Vec<_>>()
                    .join("\n")
            )
        } else {
            sql.clone()
        };
        match self
            .execute(
                agent,
                &allowed,
                database,
                session,
                &script,
                Some(if asked { "Approved write" } else { "Write" }.into()),
            )
            .await
        {
            Ok(ran) => Ok(
                json!({ "approved": true, "rows_changed": ran.rows, "statements": ran.statements, "elapsed_ms": ran.elapsed_ms }),
            ),
            Err(err) => {
                // A failed transaction is rolled back before anything else runs.
                let _ = self
                    .service()
                    .run(
                        session,
                        "ROLLBACK",
                        ExecuteOptions { row_cap: Some(0) },
                        &qs_service::CancellationToken::new(),
                        |_| {},
                    )
                    .await;
                Err(err)
            }
        }
    }

    /// Connection ids to names, for answers agents can read.
    fn names(&self) -> std::collections::HashMap<String, String> {
        self.store()
            .profiles()
            .into_iter()
            .map(|p| (p.id, p.fields.name))
            .collect()
    }
}

/// What a run produced.
pub(crate) struct Ran {
    results: Vec<ResultId>,
    statements: usize,
    rows: u64,
    elapsed_ms: u64,
}

/// The schema a connection's tables are in when none is named.
fn default_schema(allowed: &Allowed) -> String {
    let engine = allowed.profile.fields.engine;
    if engine.is_file_based() {
        "main"
    } else {
        "public"
    }
    .to_owned()
}

/// Column names that suggest personal or secret data.
const PERSONAL: &[&str] = &[
    "email",
    "e_mail",
    "phone",
    "mobile",
    "password",
    "passwd",
    "secret",
    "token",
    "api_key",
    "apikey",
    "ssn",
    "social_security",
    "card_number",
    "cvv",
    "iban",
    "salt",
    "hash",
];

/// Masks the values of personal-looking columns in `rows` (a JSON array of
/// objects), returning the names masked.
pub(crate) fn mask<'a>(rows: &mut Value, columns: impl Iterator<Item = &'a str>) -> Vec<String> {
    let masked: Vec<String> = columns
        .filter(|name| {
            let lower = name.to_lowercase();
            PERSONAL.iter().any(|p| lower.contains(p))
        })
        .map(str::to_owned)
        .collect();
    if let Value::Array(list) = rows {
        for row in list {
            if let Value::Object(map) = row {
                for name in &masked {
                    if let Some(v) = map.get_mut(name)
                        && !v.is_null()
                    {
                        *v = Value::String("•••• (masked: personal data)".into());
                    }
                }
            }
        }
    }
    masked
}
