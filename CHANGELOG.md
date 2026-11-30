# Changelog

All notable changes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Keyword completion that knows the clause it is in: statements at the
  start, then what may follow (FROM after SELECT, WHERE and joins after
  FROM, SET after UPDATE, VALUES after INSERT INTO, …), with each dialect's
  own words. It works before a tab has a database too.
- Completion for conditions, in the editor and the WHERE bar: after a
  column, the operators its type allows; after an operator, values that fit
  it, among them the column's most frequent values (from its first 5,000
  rows); after a whole condition, AND, OR, ORDER BY and LIMIT. The WHERE bar
  is now a one-line SQL editor that lists the table's columns when focused.
- AI agents over MCP: Claude Code, Cursor, VS Code, Windsurf, Codex,
  Gemini CLI and Claude Desktop can use Quicksilver's connections through a
  built-in MCP server (Streamable HTTP on `127.0.0.1` with a token, or
  `quicksilver mcp` over stdio). **Agents** in the title bar sets it up:
  off until turned on; per connection Off, Read, Ask for writes, or Allow
  anything (behind a warning); rules for what agents may do (schema,
  queries, history, favourites, opening tabs, proposed writes, rows per
  query); the agents that have connected, each named exactly through a URL
  of its own (`/c/<agent>/mcp`); and each client's setup to copy. Reads run
  on a session the database keeps read-only, proposed writes run only if
  approved in the app, personal-looking columns are masked unless allowed,
  and every agent query shows live in a tab of the agent's own and in
  history under its name. Agents can name a connection by its host
  (`host:port`, `user@host`) as well as its name.
- About Quicksilver, from the app menu, the palette or the version in the
  status bar: the version, update checks and installs, and project links.
  Check for Updates… is in the app menu too.
- A welcome page on first launch: import from other clients (DBeaver), connect (paste a
  URL or fill in the fields), or try the sample shop, a SQLite database of
  customers, products and orders made on the spot. A five-step tour of the
  keys worth knowing follows the first connection, once; **Take the tour**
  and **Open the sample shop database** are in the palette.
- Updates: a check a few seconds after start and every six hours offers a
  newer release in the status bar, downloads it on a click, and restarts
  into it. Updates are signed with Quicksilver's own key. **Check for
  updates** and turning the automatic checks off are in the palette.
- A log, one file a day in `logs/` in the data directory, the last seven
  kept: warnings, errors the app showed, and crashes. **Open the log
  folder** in the command palette shows it.
- Hold `Mod` for a moment to see the shortcut of every button on screen,
  tab jumps included; they fade out on release or as soon as a shortcut is
  used. The status bar says so, and opens the full list. The empty
  workspace now offers History and saved queries too.
- Right-click menus everywhere it helps, and nowhere else: the webview's own
  menu (Reload, Inspect Element) no longer appears.
  - Tabs: close, close others, close to the left or right, close all
    (asking once about unsaved row changes), rename, duplicate, add to
    favourites, copy SQL.
  - The editor: run, run everything, explain, format, cut, copy, paste,
    select all, add to favourites.
  - History and favourites: run or open in a new tab, star, rename, copy,
    remove.
- `Mod+Shift+L` searches favourites and recent queries by name or SQL,
  shows the highlighted query, and runs it in a new tab. A Saved button in
  the title bar opens it.
- The navigator, the database switcher and the toolbar show each
  connection's engine by its logo (from Simple Icons, CC0), and the
  navigator its host and port (or file), dimmed beside its name.
- The grid's column menu opens from the keyboard on the cursor's column,
  with `Shift+F10`, the Menu key or a bindable `Alt+ArrowDown`. Hidden
  columns show as a "N hidden" chip whose menu brings each back.
- Create databases, schemas and tables:
  - "New database…" and "New schema…" in the navigator and the command
    palette ask for a name and show the statement as it is typed. For
    SQLite, a new database is a new file, added as a connection.
  - "New table…" opens a table designer tab: columns with types, not null,
    primary key and defaults; indexes and unique indexes; foreign keys
    picked from the database's tables; and checks. The SQL is shown beside
    it as it changes, and `Mod+S` reviews and creates it.
  - Rust generates and checks every statement, runs a table's statements
    in one transaction where the engine can undo schema changes (and says
    so where it cannot), and refuses on read-only connections, where the
    menu items are disabled. The new object is shown in the navigator, and
    a created table can be opened from the designer.
- History and favourites, in a History tab beside the inspector
  (`Mod+Shift+H`):
  - Every run, newest first by day, with identical runs shown once with a
    count. Search, this connection or all, and failed only.
  - `Enter` opens a query in a new tab on its connection and database,
    `Mod+Enter` runs it there, `F` stars it and `Mod+C` copies it.
  - Favourites sit on top. They are named in place when starred, run on
    their own connection and database or on any, can be dragged or moved
    with `Alt+arrows`, and show how often and when they were last run.
  - `Mod+Shift+L` runs a favourite from a picker. The palette can add the
    editor's query to the favourites and clear the history, which asks first
    and keeps the favourites.
- Appearance: match the system, light or dark, from the title bar or the
  command palette, remembered between runs. The window frame follows.
- PostgreSQL and SQLite drivers: streamed results with a row cap that never
  rewrites the statement, cancellation, multiple statements per script, and
  catalog reads (databases, schemas, objects, columns with primary keys).
- Values rendered as the server prints them (exact numerics, `-Infinity`,
  `\x` hex for bytes) with a type tag and source column per result column.
- TLS with libpq's `sslmode` meanings; `allow` is refused by name.
- Connection URLs with percent-encoded `@` in user names and blank passwords.
- A statement splitter for Postgres, MySQL and SQLite lexical rules.
- A columnar result store with binary page fetches, and Tauri commands to
  connect, run, cancel, page through results and read the catalog.
- A conformance suite every driver must pass, and a 1M-row benchmark
  (`cargo run --release -p qs-service --example bench`).
- Saved connections with projects and marker colours, in `profiles.json`. A
  file that cannot be read is moved aside and kept; one written by a newer
  version is never rewritten.
- Saved passwords, encrypted with AES-256-GCM under a random per-install
  key in `passwords.json`, readable only by the user, so connecting never
  waits on an OS prompt. Or a password from a command such as
  `aws rds generate-db-auth-token`, run without a shell.
- History, saved queries, editor tab buffers, layout state and a catalog
  cache for the `Mod+K` switcher, in `state.db`.
- Development builds keep their data and saved passwords apart from the
  installed app.
- The app shell:
  - A navigator with every connection, grouped by project. It expands
    lazily to databases, schemas, tables, views, functions, sequences and
    columns, and has a filter and context menus.
  - A connection form with Paste URL, Test, a saved password or a
    command, TLS mode, colour, project and mode.
- Read-only connections are enforced by the database connection itself:
  SQLite opens the file read-only, and Postgres starts every transaction
  read-only.
- `Mod+K` switches the tab's database by fuzzy search, most recent first
  (`Mod+Enter` opens a new tab instead). `Mod+P` goes to a table or view.
  `Mod+Shift+P` lists every command that can run now, with its shortcut.
- Tabs are bound to a connection and database, and are restored on launch.
  Closed tabs can be reopened, and `Mod+1` to `Mod+9` jump to a tab.
- Every shortcut can be rebound, with conflicts refused.
- TypeScript types for the UI are generated from the Rust types.
- A CodeMirror SQL editor:
  - `Mod+Enter` runs the selection, or else the statement under the cursor.
  - Completion knows the schema: columns after `alias.`, tables after
    `FROM` and `JOIN`, and whole `JOIN … ON` conditions from foreign keys.
  - Server error positions are underlined in the text.
  - `Mod+Shift+F` formats, only when asked, as one undo step.
- A canvas results grid that pages rows from Rust, so a million rows cost
  what the screen shows:
  - Columns can be resized, fitted, pinned, hidden and sorted.
  - Cells can be selected with the mouse or keyboard and copied as TSV, CSV,
    JSON or `INSERT` statements.
  - Each statement's result has its own tab, and a capped result offers to
    run again without the limit.
- Results over 64 MB of text spill to a temporary file, so memory stays
  bounded. Streaming 5M rows peaks at 168 MB.
- Explain (`Mod+E`) shows the plan as a tree with costs, without running the
  statement.
- Tables opened from the navigator or `Mod+P` get a `WHERE` bar. It writes
  the filtered query into the editor and runs it.
- Copy DDL for tables, views, routines and sequences.
- Editing rows:
  - Edit cells in the grid, set them to NULL, delete rows and add rows. The
    changes collect in a draft.
  - `Mod+S` shows the exact statements before anything runs. They are saved
    in one transaction, which is undone unless every statement changed
    exactly one row.
  - Rows are named by primary key. A table without one is named by every
    value, and the one-row rule then proves the values were unique.
  - The UI never sends SQL for an edit. Rust generates every statement and
    checks its parse tree against the table's catalog before it can run.
- Connection modes are enforced in Rust. Read-only connections cannot be
  edited, read-write connections ask before a script that may change the
  schema, and full ones run everything.
- The filter bar's query is built and checked in Rust too.
- Icons for databases, schemas, tables, views, functions and sequences in the
  navigator.
- Typing on a cell starts editing it with what was typed.
- Each change in the review can be taken back out with Undo; the review lists
  new rows, which the grid does not draw, and the edit bar counts them.
- Import connections from DBeaver, offered on first run when DBeaver has
  some and at any time from the `+` menu or the command palette. Its folders
  and projects become project folders, and saved passwords go straight from
  DBeaver's files to Quicksilver's encrypted ones. Connections already imported are not
  offered again.
- Project folders nest to any depth (eight levels). Connections and folders
  can be dragged between folders, and folders can be created, renamed and
  deleted from the navigator.
- `Mod+P` and the navigator filter search the tables of every database on a
  connection. The databases are read in the background, over connections
  that are closed once read, and results show up as they arrive.
- Picking a table with `Mod+P` or a database with `Mod+K` shows it in the
  navigator, opened down to it and highlighted.
- Buttons in the title bar show and hide the navigator and the inspector,
  and the inspector has its own close button. Space shows a hidden inspector.
- A file chooser for the SQLite file and the TLS root certificate.
- JDBC URLs (`jdbc:postgresql://…?user=…&password=…`) can be pasted.

- Tabs can be renamed (double-click) and show a dot while they hold unsaved
  row changes. The empty workspace offers its commands as buttons.
- Errors can be selected and copied, and connection errors offer Try again.
- Shortcuts: a shortcut can be removed, and keys the editor, tab jumps or
  the grid always take are refused.
- Closing the window or quitting saves tab text and asks before unsaved
  row changes are lost.

### Changed

- Tabs no longer show a database button above the editor: the title bar
  shows where the front tab runs, and Switch database (`Mod+K`) changes it.
- The dark theme is neutral black, with blue only as the accent, and every
  dialog has a close button in its header.
- Importing connections is now Import from other clients, with DBeaver as
  the first client; more can be added without changing the dialog.
- Deleting a connection also deletes its favourites and history and closes
  its tabs, after saying how many of each go with it.

- Releases are not code-signed (Quicksilver has no Apple or Microsoft
  certificate); their notes and the docs say how to open them the first
  time. Only tags with a suffix are pre-releases now, so the updater can
  find `v0.x` releases.
- Shortcut hints are a faint tint of the text around them instead of
  outlined boxes, and the toolbar's connection button no longer repeats the
  title bar's `Mod+K`.
- The tab strip scrolls without a scrollbar over the tabs (the wheel scrolls
  it too), shows what each tab holds with an icon, and lists every tab from
  a "»" button when they do not all fit.
- `Mod+P` ranks by how well the query names the object: the exact name,
  then its start, a word in it, anywhere in it, and its letters in order.
  Ties go to the front tab's database, then tables, then shorter names.
  `schema.name` narrows by schema, and the matched letters are
  highlighted.
- Adding a row asks per column for a value, NULL or the table's default.
  A value left empty is an empty string; Default leaves the column out.
- Tabs keep their names readable: the location gives way first, and says
  only as much as the tabs differ (nothing, the database, or connection and
  database). The editor has room around its line numbers, and the
  inspector lists columns without breaking names mid-word.
- The UI learns each engine's name, quoting, default schema and abilities
  from the backend instead of branching on the engine itself. Identifiers
  for SQL Server are now quoted with `"` like the SQL Quicksilver generates.
- The row cap is now 100,000 per statement, up from 1,000.
- Result pages (`QSP2`) carry each row's place in arrival order.
- Opening a table or view (from the navigator or `Mod+P`) shows its rows at
  once, and goes back to its tab if one is open.
- The inspector follows the grid cursor.
- Running, filtering, switching database or closing a tab asks before it
  throws away unsaved row changes.
- Switching a tab to another database puts away the old database's results.
- Saving a connection only reconnects its open sessions when something they
  connect with changed, not for a new name, colour or project.
- A grid keeps its column widths, scroll and cursor across tab and view
  switches.
- The connection form's URL field always shows the URL for the fields
  below it (never the password). Pasting or editing a URL fills them in,
  and a URL that cannot be read is said beside it instead of being lost.
- Deleting a connection asks in the app's own dialog.

- A new connection is shown in the navigator and gets a query tab.
- Disconnecting, or saving settings that reconnect, asks first when a query
  is running or row changes are unsaved. Discard asks first too.
- The statement that runs is flashed in the editor; running nothing says so.
- A table's tab gives most of its height to the rows.
- Enter on a table in the navigator opens it.
- Picking from `Mod+K` or `Mod+P` no longer reopens a hidden navigator or
  clears its filter.
- Indexing reads at most two databases at once and skips any read in the
  last hour. DBeaver's Redshift connections import as PostgreSQL.
- Menus and dialogs stand out from the page in dark mode, dialogs open near
  the top so switching sections does not move them, and keyboard focus has
  one ring everywhere. Status colours are theme tokens with readable
  contrast.

### Fixed

- The tour's highlight stays inside the window, instead of being cut off at
  its edge or drawn over the status bar.
- The updater no longer pulls in the `zip` crate (open advisories); Tauri 2
  updates do not need it.
- The updater's HTTP client is given the TLS provider Quicksilver already
  uses, instead of panicking when it first checks for an update.
- SQLite URLs with a Windows path (`sqlite:///C:/…`, `sqlite://C:/…`,
  backslashes) name the right file, a host names a Windows share
  (`\\server\share`), and the connection form writes Windows paths back
  into URLs that read the same file.
- DBeaver connections to engines without a driver yet (MySQL, SQL Server
  and others) are listed in the import as "not supported yet" and cannot be
  picked, instead of being saved and failing on connect. Ones imported
  before say so in the navigator.
- A damaged `passwords.key` no longer stops the app from starting: it is
  kept aside with the passwords encrypted under it, a new key is made, and
  saved passwords are asked for again. A damaged `passwords.json` is now
  reported in the status bar instead of passwords silently going missing.
- A refused password is recognised by the server's error code (SQLSTATE
  28P01) instead of its wording, so it is asked for again whatever the
  server's language. A rejection another password cannot fix (no
  `pg_hba.conf` entry) is reported instead of asking.
- Indexing for `Mod+P` reads the connected database over its own
  short-lived connection too, so it never waits behind a running query or
  delays one.
- A password typed and accepted is used for the rest of the run, even when
  it was not saved, so opening another database or reconnecting does not
  ask again.
- Indexing many databases for `Mod+P` refreshes the cached list at most
  twice a second instead of after every database.
- A connection the server closed is reconnected on the next run (catalog
  reads retry by themselves) instead of failing with "closed" until the
  app is restarted.
- A connection failure when running shows in the results, not only in the
  status bar. A refused password is asked for again, with the reason.
- Editing a multi-line value no longer drops its line breaks.
- Status messages no longer stay forever; durations read as ms, s or min;
  the status bar counts the result on show; an empty result says No rows.
- Folder names cannot clash, and Move to folder suggests existing folders.
- The toolbar and edit bar fit narrow windows; tabs scroll the active one
  into view; long inspector values wrap at word boundaries and an empty
  string is shown as such; the completion list closes when a query runs.
- A cancel request that arrived after a capped statement had finished no
  longer cancels the next statement.
- Column widths fit the header's type as well as its name, and grid lines
  stop at the last row.
- The grid repaints when the OS switches between light and dark.
- Primary buttons are readable in dark mode, and toolbar buttons no longer
  wrap in a narrow window.
- Shortcuts with Backspace, Delete, Escape, Tab or arrows show their macOS
  symbols.
- Saving from the review saves exactly the statements reviewed; a cell still
  being edited is kept before the review opens.
- A second run can no longer start in a tab while one is connecting or
  running, and a run in a tab closed before it started is cancelled.
- Declining a schema change keeps the previous results.
- Editing another statement's result no longer discards the first one's
  changes.
- Hiding or pinning a column no longer leaves the cursor on a column that
  moved.
- A cell edit is kept even after its rows scroll out of the page cache.
- An error's underline no longer comes back after the text was edited.
- A re-run started from the grid leaves focus in the new grid.
- The inspector no longer shows a row from another tab.
- The connection form says what is missing (file, port, password command)
  instead of saving an incomplete connection.

## [0.0.1] - 2026-11-25

### Added

- Project skeleton: Rust workspace (`qs-core`, `qs-sql`, `qs-net`,
  `qs-drivers`, `qs-store`, `qs-io`, `qs-service`) and the Tauri 2 desktop app.
- An empty three-panel window (navigator, workspace, inspector) whose panel
  sizes persist, following the OS light or dark setting.
- Development databases for every engine in `dev/compose.yaml`, with seed data.
- CI on macOS, Windows and Linux, and a tag-driven release workflow.
