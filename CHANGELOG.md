# Changelog

All notable changes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-07

### Added

- **Linked queries: one query across several databases.** Open one with
  the link button beside +, `Mod+Shift+J` or the command palette, add
  sources (each a connection and database under an alias), and join them
  as `alias.schema.table`, across engines too. Each source is read through
  a read-only connection and sent only the columns and simple conditions
  the query needs, generated and checked in Rust; the joins run in
  Quicksilver on Apache DataFusion. The results header says how many rows
  each source returned, Explain shows exactly what each would be sent,
  completion knows every source, and the row cap applies as in any tab.
- **Links between databases.** After a linked query joins two sources,
  Quicksilver offers to remember the join; remembered links come back as
  `JOIN … ON` conditions in completion, can be listed and forgotten from
  the sources bar, and are shown to agents in `describe_table`. A selected
  row's Inspector shows where its linked columns lead, and opens those rows
  in a new tab.
- **Chat history.** Chats are kept after each answer; History in the chat
  panel reopens one, and the next message carries the agent's own
  conversation on.
- **Agents can run linked queries** with the new `run_linked_query` MCP
  tool, on connections they may use, read-only, shown live in Quicksilver.
- **Chat with your own agent** (`Mod+L`, or Chat in the right panel).
  Quicksilver starts the Claude Code you already have, signed in with your
  own account, and lets it use Quicksilver's tools only: no files, shell
  or other servers. It is told where you are, every query it runs opens in
  a tab, changes wait for your approval, and SQL in an answer can be
  inserted into the editor or run. Codex, Gemini CLI and Cursor are
  detected, with chat through them to come.
- **Notes** about connections, databases and tables, in the Inspector.
  Agents read them (`read_notes`, and in `describe_table`) and suggest new
  ones (`suggest_note`), which wait for you to keep or dismiss; two new
  rules turn either off.

### Changed

- Typing in the editor updates its tab once per keystroke instead of
  twice.

## [0.1.0] - 2026-11-30

The first release: a fast, keyboard-first database client for PostgreSQL and
SQLite on macOS, Windows and Linux, which AI agents can use too, with you in
control.

### Added

- **Connections.** PostgreSQL (and servers that speak its protocol, such as
  Redshift) and SQLite. TLS with libpq's `sslmode` meanings, connection URLs
  and JDBC URLs pasted straight into the form, passwords from a command (an
  RDS auth token, a secrets manager), and nested project folders with marker
  colours. Saved passwords are AES-256-GCM encrypted in a file only you can
  read, so connecting never waits on a keychain prompt.
- **Connection modes**, enforced by Rust and by the database itself:
  read-only (SQLite opens the file read-only, Postgres starts every
  transaction read-only), read-write (asks before schema changes) and full.
- **Keyboard first.** `Mod+K` switches a tab's database from any connection,
  `Mod+P` finds any table in any database, `Mod+Shift+P` runs any command,
  and hold `Mod` to see every button's shortcut. Every shortcut can be
  rebound.
- **Editor.** CodeMirror with each engine's dialect, completion that knows
  the schema and SQL (keywords by clause, columns through aliases, whole
  `JOIN … ON` conditions from foreign keys, operators by column type and the
  column's most frequent values), formatting, and the server's error
  underlined where it happened. `Mod+Enter` runs the statement under the
  cursor, `Mod+Shift+Enter` everything, `Mod+E` explains it as a tree with
  costs.
- **Results.** A canvas grid that pages rows from Rust, so a million rows
  scroll like ten and large results spill to disk. Resize, pin, hide and
  sort columns, inspect a row, and copy as TSV, CSV, JSON or `INSERT`
  statements. Tables open with a `WHERE` bar built and checked in Rust.
- **Safe editing.** Change cells, add and delete rows in a draft; Rust writes
  every statement, a gate checks it against the catalog, you review it, and
  it runs in one transaction where each change must hit exactly one row.
- **Create** databases, schemas and tables, with a table designer that shows
  the SQL as you go.
- **History and favourites.** Every run is kept and searchable; star,
  name and reorder favourites, and run one from anywhere with
  `Mod+Shift+L`.
- **AI agents over MCP.** Claude Code, Cursor, VS Code, Windsurf, Codex,
  Gemini CLI, Claude Desktop and any MCP client can use your connections
  through Quicksilver's built-in server (Streamable HTTP on `127.0.0.1` with
  a token, or `quicksilver mcp` over stdio). Off until you turn it on, and
  per connection: Off, Read, Ask for writes, or Allow anything (behind a
  warning). Reads run on a session the database keeps read-only; proposed
  writes run only when you approve them; personal-looking columns are masked
  unless allowed; rules say what agents may do. Every agent query shows live
  in a tab of its own and stays in History under the agent's name, and the
  app lists which agents have connected.
- **Import from other clients**: DBeaver's connections, folders and saved
  passwords, in one step.
- **Getting started**: a welcome page, a sample SQLite shop to try
  everything on, and a short tour.
- **Updates** signed with Quicksilver's own key, checked on start and every
  six hours, installed and restarted into when you say so. About Quicksilver
  shows the version and checks on demand.
- Light, dark or the system's appearance; right-click menus where they help;
  a daily log file for bug reports; no telemetry.

Builds are not code-signed (Quicksilver has no Apple or Microsoft
certificate); the release notes say how to open them the first time.
