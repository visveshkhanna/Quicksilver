//! Everything Quicksilver remembers between runs apart from profiles:
//! history, saved queries, editor buffers, layout and the catalog cache.
//!
//! It is one SQLite database. History is searched and the catalog cache is
//! large, which a JSON file would make slow, and SQLite's journal keeps the
//! file whole across crashes.

use std::path::Path;

use qs_core::{Error, Result};
use rusqlite::{Connection, ErrorCode, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::files::move_aside;
use crate::{Notice, Recovered};

/// The schema version this build writes (`PRAGMA user_version`).
pub const STATE_VERSION: i64 = 7;

/// How many history entries are kept; older ones are dropped.
pub const HISTORY_LIMIT: i64 = 10_000;

const SCHEMA_V1: &str = "
CREATE TABLE history (
    id          INTEGER PRIMARY KEY,
    profile_id  TEXT,
    database    TEXT,
    sql         TEXT NOT NULL,
    started_ms  INTEGER NOT NULL,
    elapsed_ms  INTEGER,
    rows        INTEGER,
    error       TEXT
);
CREATE INDEX history_by_profile ON history (profile_id, id);

CREATE TABLE saved_queries (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    profile_id  TEXT,
    sql         TEXT NOT NULL,
    created_ms  INTEGER NOT NULL,
    updated_ms  INTEGER NOT NULL
);

CREATE TABLE buffers (
    id          TEXT PRIMARY KEY,
    profile_id  TEXT,
    database    TEXT,
    title       TEXT NOT NULL,
    sql         TEXT NOT NULL,
    cursor      INTEGER NOT NULL,
    position    INTEGER NOT NULL,
    updated_ms  INTEGER NOT NULL
);

CREATE TABLE layout (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL
);

-- Names for the Mod+K switcher. An empty schema and name mean the row is a
-- database; an empty name means a schema.
CREATE TABLE catalog (
    profile_id    TEXT NOT NULL,
    database      TEXT NOT NULL,
    schema        TEXT NOT NULL,
    name          TEXT NOT NULL,
    kind          TEXT NOT NULL,
    refreshed_ms  INTEGER NOT NULL,
    PRIMARY KEY (profile_id, database, schema, name)
) WITHOUT ROWID;
";

/// Saved queries become favourites: where they run, their place in the
/// list, and how often and when they were last run.
const SCHEMA_V2: &str = "
ALTER TABLE saved_queries ADD COLUMN database TEXT;
ALTER TABLE saved_queries ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
ALTER TABLE saved_queries ADD COLUMN run_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE saved_queries ADD COLUMN last_run_ms INTEGER;
";

/// History says who ran each script: the user, or an AI agent by name.
const SCHEMA_V3: &str = "
ALTER TABLE history ADD COLUMN source TEXT;
";

/// A tab can be a linked query: its sources, as JSON.
const SCHEMA_V4: &str = "
ALTER TABLE buffers ADD COLUMN linked TEXT;
";

/// Notes: what the user (or an agent, with the user's say) knows about a
/// connection, a database or a table.
const SCHEMA_V5: &str = "
CREATE TABLE notes (
    id          INTEGER PRIMARY KEY,
    profile_id  TEXT NOT NULL,
    database    TEXT,
    subject     TEXT,
    text        TEXT NOT NULL,
    source      TEXT,
    kept        INTEGER NOT NULL DEFAULT 1,
    created_ms  INTEGER NOT NULL,
    updated_ms  INTEGER NOT NULL
);
CREATE INDEX notes_by_profile ON notes (profile_id, id);
";

/// Links: a column of a table on one connection that matches a column of a
/// table on another, remembered from the joins of linked queries.
const SCHEMA_V6: &str = "
CREATE TABLE links (
    id             INTEGER PRIMARY KEY,
    from_profile   TEXT NOT NULL,
    from_database  TEXT,
    from_schema    TEXT NOT NULL,
    from_table     TEXT NOT NULL,
    from_column    TEXT NOT NULL,
    to_profile     TEXT NOT NULL,
    to_database    TEXT,
    to_schema      TEXT NOT NULL,
    to_table       TEXT NOT NULL,
    to_column      TEXT NOT NULL,
    created_ms     INTEGER NOT NULL
);
";

/// Chats with agents, kept so they can be read and carried on later.
const SCHEMA_V7: &str = "
CREATE TABLE chats (
    id          TEXT PRIMARY KEY,
    agent       TEXT NOT NULL,
    session     TEXT,
    title       TEXT NOT NULL,
    messages    TEXT NOT NULL,
    updated_ms  INTEGER NOT NULL
);
";

/// One script that was run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    /// Its id; larger is newer.
    pub id: i64,
    /// The profile it ran against, if it was a saved one.
    pub profile_id: Option<String>,
    /// The database it ran in.
    pub database: Option<String>,
    /// The script, exactly as run.
    pub sql: String,
    /// When it started, in Unix milliseconds.
    pub started_ms: i64,
    /// How long it took.
    pub elapsed_ms: Option<i64>,
    /// Rows returned or affected, summed over its statements.
    pub rows: Option<i64>,
    /// The error that stopped it, if one did.
    pub error: Option<String>,
    /// Who ran it: `None` for the user, or the AI agent's name (`Claude
    /// Code`) for a run through Quicksilver's MCP server.
    pub source: Option<String>,
    /// How many runs this entry stands for: with [`HistoryQuery::grouped`],
    /// identical runs (same script, connection and database) are one entry,
    /// the newest; otherwise 1.
    pub runs: i64,
}

/// What deleting a profile would take with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ProfileUsage {
    /// Its favourites.
    #[ts(type = "number")]
    pub favourites: u64,
    /// Its history entries.
    #[ts(type = "number")]
    pub history: u64,
}

/// A run to add to history.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewHistoryEntry {
    /// See [`HistoryEntry::profile_id`].
    pub profile_id: Option<String>,
    /// See [`HistoryEntry::database`].
    pub database: Option<String>,
    /// See [`HistoryEntry::sql`].
    pub sql: String,
    /// See [`HistoryEntry::started_ms`].
    pub started_ms: i64,
    /// See [`HistoryEntry::elapsed_ms`].
    pub elapsed_ms: Option<i64>,
    /// See [`HistoryEntry::rows`].
    pub rows: Option<i64>,
    /// See [`HistoryEntry::error`].
    pub error: Option<String>,
    /// See [`HistoryEntry::source`].
    #[serde(default)]
    pub source: Option<String>,
}

/// Which history to list, newest first.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct HistoryQuery {
    /// Only runs against this profile.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub profile_id: Option<String>,
    /// Only scripts containing this text (case-insensitive for ASCII).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub text: Option<String>,
    /// Only entries older than this id, for paging.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub before_id: Option<i64>,
    /// At most this many (default 100, at most 1000).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub limit: Option<u32>,
    /// Only runs that failed.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub failed_only: Option<bool>,
    /// Identical runs as one entry, the newest, with their count in
    /// [`HistoryEntry::runs`]. `before_id` then pages by that newest id.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub grouped: Option<bool>,
}

/// A query saved by name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SavedQuery {
    /// Stable id.
    pub id: String,
    /// Its name.
    pub name: String,
    /// The profile it runs on; `None` for one that runs wherever the tab is.
    pub profile_id: Option<String>,
    /// The database it runs in, with `profile_id`; `None` for the
    /// connection's own.
    pub database: Option<String>,
    /// The SQL.
    pub sql: String,
    /// Its place in the list; smaller is higher.
    pub position: i64,
    /// How many times it was run from the list.
    pub run_count: i64,
    /// When it was last run from the list, in Unix milliseconds.
    pub last_run_ms: Option<i64>,
    /// When it was created, in Unix milliseconds.
    pub created_ms: i64,
    /// When it last changed, in Unix milliseconds.
    pub updated_ms: i64,
}

/// What to save as a query: a new one without `id`, a change with one.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct QueryFields {
    /// The query to change; `None` creates one, first in the list.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub id: Option<String>,
    /// See [`SavedQuery::name`].
    pub name: String,
    /// See [`SavedQuery::profile_id`].
    #[serde(default)]
    pub profile_id: Option<String>,
    /// See [`SavedQuery::database`].
    #[serde(default)]
    pub database: Option<String>,
    /// See [`SavedQuery::sql`].
    pub sql: String,
}

/// An editor tab's contents, kept so tabs reopen as they were left.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Buffer {
    /// The tab's id, chosen by the UI.
    pub id: String,
    /// The profile the tab is connected to.
    pub profile_id: Option<String>,
    /// The database the tab is using.
    pub database: Option<String>,
    /// The tab's title.
    pub title: String,
    /// The editor text.
    pub sql: String,
    /// The cursor's offset in `sql`.
    pub cursor: u32,
    /// The tab's position in the tab strip.
    pub position: u32,
    /// When it was last saved, in Unix milliseconds. Set by the store.
    #[serde(default)]
    pub updated_ms: i64,
    /// Set on a linked query's tab: the connections it reads, in order.
    /// Its `profile_id` and `database` are then unused.
    #[serde(default)]
    pub linked: Option<Vec<LinkedSource>>,
}

/// One side of a [`Link`]: a column of a table in a connection's database.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct LinkEnd {
    /// The connection.
    pub profile_id: String,
    /// The database, or the connection's own.
    pub database: Option<String>,
    /// The table's schema (`main` on SQLite).
    pub schema: String,
    /// The table.
    pub table: String,
    /// The column.
    pub column: String,
}

/// Two columns, on different connections or databases, that hold the same
/// values: a join a linked query can use.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    /// Its id.
    #[ts(type = "number")]
    pub id: i64,
    /// One side.
    pub from: LinkEnd,
    /// The other.
    pub to: LinkEnd,
    /// When it was saved, in Unix milliseconds.
    #[ts(type = "number")]
    pub created_ms: i64,
}

/// How many chats are kept; older ones are forgotten.
pub const CHAT_LIMIT: i64 = 100;

/// The most one chat's messages may take, as JSON.
pub const CHAT_BYTES: usize = 4 * 1024 * 1024;

/// A chat kept for later: who it was with, how to carry it on, and what was
/// said (the UI's own shape, kept as it gives it).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ChatRecord {
    /// Its id, chosen by the UI.
    pub id: String,
    /// The agent (`claudeCode`).
    pub agent: String,
    /// The agent's own id for the conversation, to carry it on.
    pub session: Option<String>,
    /// What it is about: the first message, shortened.
    pub title: String,
    /// The messages, as the UI keeps them.
    #[ts(type = "unknown")]
    pub messages: serde_json::Value,
    /// When it last changed, in Unix milliseconds. Set by the store.
    #[ts(type = "number")]
    #[serde(default)]
    pub updated_ms: i64,
}

/// A kept chat, for the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct ChatSummary {
    /// Its id.
    pub id: String,
    /// The agent.
    pub agent: String,
    /// What it is about.
    pub title: String,
    /// When it last changed, in Unix milliseconds.
    #[ts(type = "number")]
    pub updated_ms: i64,
}

/// The most text one note may hold.
pub const NOTE_LIMIT: usize = 4000;

/// Something worth knowing about a connection, a database or a table: what
/// a column's values mean, a table to avoid, how two tables relate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    /// Its id.
    #[ts(type = "number")]
    pub id: i64,
    /// The connection it is about.
    pub profile_id: String,
    /// The database, when it is about one.
    pub database: Option<String>,
    /// What in it: `schema.table` or `schema.table.column`; `None` for the
    /// whole connection or database.
    pub subject: Option<String>,
    /// The note.
    pub text: String,
    /// The agent that suggested it; `None` when the user wrote it.
    pub source: Option<String>,
    /// Whether the user wrote or kept it. An agent's suggestion is not kept
    /// until the user says so, and agents do not read it until then.
    pub kept: bool,
    /// When it was written, in Unix milliseconds.
    #[ts(type = "number")]
    pub created_ms: i64,
    /// When it last changed, in Unix milliseconds.
    #[ts(type = "number")]
    pub updated_ms: i64,
}

/// A note to save.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct NoteFields {
    /// An existing note to change, or `None` for a new one.
    #[ts(type = "number | null")]
    pub id: Option<i64>,
    /// The connection.
    pub profile_id: String,
    /// The database, if the note is about one.
    pub database: Option<String>,
    /// `schema.table` or `schema.table.column`, if it is about one.
    pub subject: Option<String>,
    /// The note.
    pub text: String,
    /// The agent suggesting it; `None` for the user.
    #[serde(default)]
    pub source: Option<String>,
    /// Whether it is kept (the user's own notes are).
    #[serde(default = "kept")]
    pub kept: bool,
}

fn kept() -> bool {
    true
}

impl From<Note> for NoteFields {
    fn from(note: Note) -> NoteFields {
        NoteFields {
            id: Some(note.id),
            profile_id: note.profile_id,
            database: note.database,
            subject: note.subject,
            text: note.text,
            source: note.source,
            kept: note.kept,
        }
    }
}

/// One connection a linked query reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct LinkedSource {
    /// The saved connection.
    pub profile_id: String,
    /// The database to read, or the connection's own.
    pub database: Option<String>,
    /// The name the query uses for it: a lower-case SQL name.
    pub alias: String,
}

/// One name in the catalog cache.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    /// The profile it was read from.
    pub profile_id: String,
    /// The database.
    pub database: String,
    /// The schema, for schemas and objects.
    pub schema: Option<String>,
    /// The object's name, for objects.
    pub name: Option<String>,
    /// `database`, `schema`, or the object's kind (`table`, `view`, ...).
    pub kind: String,
    /// When it was read, in Unix milliseconds.
    pub refreshed_ms: i64,
}

/// An object to put in the catalog cache.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogObject {
    /// Its schema.
    pub schema: String,
    /// Its name.
    pub name: String,
    /// Its kind (`table`, `view`, ...).
    pub kind: String,
}

/// The open state database.
pub struct State {
    conn: Connection,
}

impl State {
    /// Opens (or creates) the database at `path`. A damaged database is
    /// moved aside and replaced with an empty one. One written by a newer
    /// Quicksilver is left alone, and this run keeps its state in memory.
    pub fn open(path: &Path, now_ms: i64) -> Result<(State, Option<Notice>)> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|err| crate::files::io_error("create", parent, &err))?;
        }
        match Self::open_file(path) {
            Ok(state) => Ok((state, None)),
            Err(Failure::Newer(version)) => {
                tracing::warn!(
                    "{} has schema {version}, newer than this build",
                    path.display()
                );
                Ok((
                    State::in_memory()?,
                    Some(Notice::NewerFormat {
                        file: path.to_path_buf(),
                        version,
                    }),
                ))
            }
            Err(Failure::Damaged(reason)) => {
                let kept_as = move_aside(path, now_ms)?;
                for suffix in ["-wal", "-shm"] {
                    let mut side = path.as_os_str().to_os_string();
                    side.push(suffix);
                    let _ = std::fs::remove_file(side);
                }
                let state = Self::open_file(path).map_err(Failure::into_error)?;
                Ok((
                    state,
                    Some(Notice::Recovered(Recovered {
                        file: path.to_path_buf(),
                        kept_as,
                        reason,
                    })),
                ))
            }
            Err(Failure::Other(err)) => Err(err),
        }
    }

    /// A database that lives only as long as this value.
    pub fn in_memory() -> Result<State> {
        let conn = Connection::open_in_memory().map_err(sql_error)?;
        let state = State { conn };
        state.migrate().map_err(Failure::into_error)?;
        Ok(state)
    }

    fn open_file(path: &Path) -> std::result::Result<State, Failure> {
        let conn = Connection::open(path).map_err(Failure::from_sql)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(Failure::from_sql)?;
        // The first statement that reads the file is where a damaged header
        // shows up as SQLITE_NOTADB.
        let check: String = conn
            .query_row("PRAGMA quick_check", [], |row| row.get(0))
            .map_err(Failure::from_sql)?;
        if check != "ok" {
            return Err(Failure::Damaged(format!("integrity check failed: {check}")));
        }
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(Failure::from_sql)?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(Failure::from_sql)?;
        let state = State { conn };
        state.migrate()?;
        Ok(state)
    }

    fn migrate(&self) -> std::result::Result<(), Failure> {
        let version: i64 = self
            .conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(Failure::from_sql)?;
        if version > STATE_VERSION {
            return Err(Failure::Newer(version));
        }
        if version < 1 {
            self.conn
                .execute_batch(&format!(
                    "BEGIN; {SCHEMA_V1} PRAGMA user_version = 1; COMMIT;"
                ))
                .map_err(Failure::from_sql)?;
        }
        if version < 2 {
            self.conn
                .execute_batch(&format!(
                    "BEGIN; {SCHEMA_V2} PRAGMA user_version = 2; COMMIT;"
                ))
                .map_err(Failure::from_sql)?;
        }
        if version < 3 {
            self.conn
                .execute_batch(&format!(
                    "BEGIN; {SCHEMA_V3} PRAGMA user_version = 3; COMMIT;"
                ))
                .map_err(Failure::from_sql)?;
        }
        if version < 4 {
            self.conn
                .execute_batch(&format!(
                    "BEGIN; {SCHEMA_V4} PRAGMA user_version = 4; COMMIT;"
                ))
                .map_err(Failure::from_sql)?;
        }
        if version < 5 {
            self.conn
                .execute_batch(&format!(
                    "BEGIN; {SCHEMA_V5} PRAGMA user_version = 5; COMMIT;"
                ))
                .map_err(Failure::from_sql)?;
        }
        if version < 6 {
            self.conn
                .execute_batch(&format!(
                    "BEGIN; {SCHEMA_V6} PRAGMA user_version = 6; COMMIT;"
                ))
                .map_err(Failure::from_sql)?;
        }
        if version < 7 {
            self.conn
                .execute_batch(&format!(
                    "BEGIN; {SCHEMA_V7} PRAGMA user_version = 7; COMMIT;"
                ))
                .map_err(Failure::from_sql)?;
        }
        Ok(())
    }

    // History -------------------------------------------------------------

    /// Adds a run to history and returns its id. Only the newest
    /// [`HISTORY_LIMIT`] entries are kept.
    pub fn add_history(&self, entry: &NewHistoryEntry) -> Result<i64> {
        self.conn
            .execute(
                "INSERT INTO history (profile_id, database, sql, started_ms, elapsed_ms, rows, error, source)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    entry.profile_id,
                    entry.database,
                    entry.sql,
                    entry.started_ms,
                    entry.elapsed_ms,
                    entry.rows,
                    entry.error,
                    entry.source
                ],
            )
            .map_err(sql_error)?;
        let id = self.conn.last_insert_rowid();
        self.conn
            .execute("DELETE FROM history WHERE id <= ?1", [id - HISTORY_LIMIT])
            .map_err(sql_error)?;
        Ok(id)
    }

    /// History matching `query`, newest first.
    pub fn history(&self, query: &HistoryQuery) -> Result<Vec<HistoryEntry>> {
        let limit = query.limit.unwrap_or(100).clamp(1, 1000);
        let pattern = query.text.as_deref().map(like_pattern);
        const FILTER: &str = "(?1 IS NULL OR profile_id = ?1)
               AND (?2 IS NULL OR sql LIKE ?2 ESCAPE '\\')
               AND (?3 = 0 OR error IS NOT NULL)";
        let sql = if query.grouped == Some(true) {
            format!(
                "SELECT h.id, h.profile_id, h.database, h.sql, h.started_ms, h.elapsed_ms,
                        h.rows, h.error, g.runs, h.source
                 FROM history h
                 JOIN (SELECT max(id) AS id, count(*) AS runs FROM history
                       WHERE {FILTER}
                       GROUP BY profile_id, database, sql, coalesce(source, '')
                       HAVING ?4 IS NULL OR max(id) < ?4) g ON g.id = h.id
                 ORDER BY h.id DESC
                 LIMIT ?5"
            )
        } else {
            format!(
                "SELECT id, profile_id, database, sql, started_ms, elapsed_ms, rows, error, 1, source
                 FROM history
                 WHERE {FILTER} AND (?4 IS NULL OR id < ?4)
                 ORDER BY id DESC
                 LIMIT ?5"
            )
        };
        let mut statement = self.conn.prepare_cached(&sql).map_err(sql_error)?;
        let rows = statement
            .query_map(
                params![
                    query.profile_id,
                    pattern,
                    query.failed_only.unwrap_or(false),
                    query.before_id,
                    limit
                ],
                |row| {
                    Ok(HistoryEntry {
                        id: row.get(0)?,
                        profile_id: row.get(1)?,
                        database: row.get(2)?,
                        sql: row.get(3)?,
                        started_ms: row.get(4)?,
                        elapsed_ms: row.get(5)?,
                        rows: row.get(6)?,
                        error: row.get(7)?,
                        runs: row.get(8)?,
                        source: row.get(9)?,
                    })
                },
            )
            .map_err(sql_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(sql_error)
    }

    /// Forgets history, for one profile or (with `None`) all of it.
    pub fn clear_history(&self, profile_id: Option<&str>) -> Result<()> {
        self.conn
            .execute(
                "DELETE FROM history WHERE ?1 IS NULL OR profile_id = ?1",
                [profile_id],
            )
            .map_err(sql_error)?;
        Ok(())
    }

    // Saved queries -------------------------------------------------------

    const QUERY_COLUMNS: &str = "id, name, profile_id, database, sql, position, run_count, last_run_ms, created_ms, updated_ms";

    /// Saves a query. With an `id` it replaces that query's name, place to
    /// run and SQL; without one it creates a query at the top of the list.
    /// Returns what was saved.
    pub fn save_query(&self, fields: &QueryFields, now_ms: i64) -> Result<SavedQuery> {
        let name = fields.name.trim();
        if name.is_empty() {
            return Err(Error::config("a saved query needs a name"));
        }
        let database = fields.profile_id.as_ref().and(fields.database.as_ref());
        let id = match &fields.id {
            Some(id) => {
                let changed = self
                    .conn
                    .execute(
                        "UPDATE saved_queries SET name = ?2, profile_id = ?3, database = ?4,
                             sql = ?5, updated_ms = ?6
                         WHERE id = ?1",
                        params![id, name, fields.profile_id, database, fields.sql, now_ms],
                    )
                    .map_err(sql_error)?;
                if changed == 0 {
                    return Err(Error::config("that saved query no longer exists"));
                }
                id.clone()
            }
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                self.conn
                    .execute(
                        "INSERT INTO saved_queries
                             (id, name, profile_id, database, sql, position, created_ms, updated_ms)
                         VALUES (?1, ?2, ?3, ?4, ?5,
                                 (SELECT coalesce(min(position), 1) - 1 FROM saved_queries),
                                 ?6, ?6)",
                        params![id, name, fields.profile_id, database, fields.sql, now_ms],
                    )
                    .map_err(sql_error)?;
                id
            }
        };
        self.saved_query(&id)?
            .ok_or_else(|| Error::internal("a saved query vanished while saving"))
    }

    /// The saved query with `id`.
    pub fn saved_query(&self, id: &str) -> Result<Option<SavedQuery>> {
        self.conn
            .query_row(
                &format!(
                    "SELECT {} FROM saved_queries WHERE id = ?1",
                    Self::QUERY_COLUMNS
                ),
                [id],
                saved_query_row,
            )
            .optional()
            .map_err(sql_error)
    }

    /// Saved queries in list order. With a profile, those for it plus those
    /// for any profile.
    pub fn saved_queries(&self, profile_id: Option<&str>) -> Result<Vec<SavedQuery>> {
        let mut statement = self
            .conn
            .prepare_cached(&format!(
                "SELECT {} FROM saved_queries
                 WHERE ?1 IS NULL OR profile_id IS NULL OR profile_id = ?1
                 ORDER BY position, name COLLATE NOCASE, id",
                Self::QUERY_COLUMNS
            ))
            .map_err(sql_error)?;
        let rows = statement
            .query_map([profile_id], saved_query_row)
            .map_err(sql_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(sql_error)
    }

    /// Puts the saved queries in the order of `ids`. Queries not named keep
    /// their order, after those named.
    pub fn reorder_queries(&mut self, ids: &[String]) -> Result<()> {
        let tx = self.conn.transaction().map_err(sql_error)?;
        let rest: Vec<String> = {
            let mut statement = tx
                .prepare("SELECT id FROM saved_queries ORDER BY position, name COLLATE NOCASE, id")
                .map_err(sql_error)?;
            let all = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(sql_error)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(sql_error)?;
            all.into_iter().filter(|id| !ids.contains(id)).collect()
        };
        {
            let mut update = tx
                .prepare("UPDATE saved_queries SET position = ?2 WHERE id = ?1")
                .map_err(sql_error)?;
            for (position, id) in ids.iter().chain(&rest).enumerate() {
                let position = i64::try_from(position).unwrap_or(i64::MAX);
                update.execute(params![id, position]).map_err(sql_error)?;
            }
        }
        tx.commit().map_err(sql_error)
    }

    /// Counts a run of a saved query from the list.
    pub fn query_ran(&self, id: &str, now_ms: i64) -> Result<()> {
        self.conn
            .execute(
                "UPDATE saved_queries SET run_count = run_count + 1, last_run_ms = ?2 WHERE id = ?1",
                params![id, now_ms],
            )
            .map_err(sql_error)?;
        Ok(())
    }

    /// Deletes a saved query.
    pub fn delete_query(&self, id: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM saved_queries WHERE id = ?1", [id])
            .map_err(sql_error)?;
        Ok(())
    }

    // Notes ---------------------------------------------------------------

    /// Notes, newest last: one connection's, or every connection's.
    /// Suggestions an agent made that the user has not kept are included,
    /// marked `kept: false`.
    pub fn notes(&self, profile_id: Option<&str>) -> Result<Vec<Note>> {
        let mut statement = self
            .conn
            .prepare_cached(
                "SELECT id, profile_id, database, subject, text, source, kept, created_ms, updated_ms
                 FROM notes WHERE ?1 IS NULL OR profile_id = ?1 ORDER BY id",
            )
            .map_err(sql_error)?;
        let rows = statement
            .query_map([profile_id], |row| {
                Ok(Note {
                    id: row.get(0)?,
                    profile_id: row.get(1)?,
                    database: row.get(2)?,
                    subject: row.get(3)?,
                    text: row.get(4)?,
                    source: row.get(5)?,
                    kept: row.get(6)?,
                    created_ms: row.get(7)?,
                    updated_ms: row.get(8)?,
                })
            })
            .map_err(sql_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(sql_error)
    }

    /// Saves a note: a new one when `fields.id` is `None`. Returns it.
    pub fn save_note(&self, fields: &NoteFields, now_ms: i64) -> Result<Note> {
        let text = fields.text.trim();
        if text.is_empty() {
            return Err(Error::config("a note needs some text"));
        }
        if text.len() > NOTE_LIMIT {
            return Err(Error::config(format!(
                "a note may hold at most {NOTE_LIMIT} characters"
            )));
        }
        let subject = fields
            .subject
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let id = match fields.id {
            Some(id) => {
                let changed = self
                    .conn
                    .execute(
                        "UPDATE notes SET database = ?2, subject = ?3, text = ?4, updated_ms = ?5 WHERE id = ?1",
                        params![id, fields.database, subject, text, now_ms],
                    )
                    .map_err(sql_error)?;
                if changed == 0 {
                    return Err(Error::config("that note no longer exists"));
                }
                id
            }
            None => {
                self.conn
                    .execute(
                        "INSERT INTO notes (profile_id, database, subject, text, source, kept, created_ms, updated_ms)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                        params![
                            fields.profile_id,
                            fields.database,
                            subject,
                            text,
                            fields.source,
                            fields.kept,
                            now_ms
                        ],
                    )
                    .map_err(sql_error)?;
                self.conn.last_insert_rowid()
            }
        };
        self.notes(Some(&fields.profile_id))?
            .into_iter()
            .find(|n| n.id == id)
            .ok_or_else(|| Error::internal("the note was not saved"))
    }

    /// Keeps a note an agent suggested.
    pub fn keep_note(&self, id: i64, now_ms: i64) -> Result<()> {
        self.conn
            .execute(
                "UPDATE notes SET kept = 1, updated_ms = ?2 WHERE id = ?1",
                params![id, now_ms],
            )
            .map_err(sql_error)?;
        Ok(())
    }

    /// Deletes a note (or dismisses a suggestion).
    pub fn delete_note(&self, id: i64) -> Result<()> {
        self.conn
            .execute("DELETE FROM notes WHERE id = ?1", [id])
            .map_err(sql_error)?;
        Ok(())
    }

    // Links ---------------------------------------------------------------

    /// Every link, oldest first.
    pub fn links(&self) -> Result<Vec<Link>> {
        let mut statement = self
            .conn
            .prepare_cached(
                "SELECT id, from_profile, from_database, from_schema, from_table, from_column,
                        to_profile, to_database, to_schema, to_table, to_column, created_ms
                 FROM links ORDER BY id",
            )
            .map_err(sql_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok(Link {
                    id: row.get(0)?,
                    from: LinkEnd {
                        profile_id: row.get(1)?,
                        database: row.get(2)?,
                        schema: row.get(3)?,
                        table: row.get(4)?,
                        column: row.get(5)?,
                    },
                    to: LinkEnd {
                        profile_id: row.get(6)?,
                        database: row.get(7)?,
                        schema: row.get(8)?,
                        table: row.get(9)?,
                        column: row.get(10)?,
                    },
                    created_ms: row.get(11)?,
                })
            })
            .map_err(sql_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(sql_error)
    }

    /// Saves a link between two columns, unless it (or its reverse) is
    /// already saved. Returns the saved one.
    pub fn save_link(&self, from: &LinkEnd, to: &LinkEnd, now_ms: i64) -> Result<Link> {
        if from == to {
            return Err(Error::config("a link joins two different columns"));
        }
        if let Some(found) = self
            .links()?
            .into_iter()
            .find(|l| (&l.from == from && &l.to == to) || (&l.from == to && &l.to == from))
        {
            return Ok(found);
        }
        self.conn
            .execute(
                "INSERT INTO links (from_profile, from_database, from_schema, from_table, from_column,
                                    to_profile, to_database, to_schema, to_table, to_column, created_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    from.profile_id,
                    from.database,
                    from.schema,
                    from.table,
                    from.column,
                    to.profile_id,
                    to.database,
                    to.schema,
                    to.table,
                    to.column,
                    now_ms
                ],
            )
            .map_err(sql_error)?;
        let id = self.conn.last_insert_rowid();
        self.links()?
            .into_iter()
            .find(|l| l.id == id)
            .ok_or_else(|| Error::internal("the link was not saved"))
    }

    /// Forgets a link.
    pub fn delete_link(&self, id: i64) -> Result<()> {
        self.conn
            .execute("DELETE FROM links WHERE id = ?1", [id])
            .map_err(sql_error)?;
        Ok(())
    }

    // Chats ---------------------------------------------------------------

    /// The chats kept, newest first, without their messages.
    pub fn chats(&self) -> Result<Vec<ChatSummary>> {
        let mut statement = self
            .conn
            .prepare_cached(
                "SELECT id, agent, title, updated_ms FROM chats ORDER BY updated_ms DESC, id",
            )
            .map_err(sql_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok(ChatSummary {
                    id: row.get(0)?,
                    agent: row.get(1)?,
                    title: row.get(2)?,
                    updated_ms: row.get(3)?,
                })
            })
            .map_err(sql_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(sql_error)
    }

    /// One chat, messages and all.
    pub fn chat(&self, id: &str) -> Result<Option<ChatRecord>> {
        self.conn
            .query_row(
                "SELECT id, agent, session, title, messages, updated_ms FROM chats WHERE id = ?1",
                [id],
                |row| {
                    let messages: String = row.get(4)?;
                    Ok(ChatRecord {
                        id: row.get(0)?,
                        agent: row.get(1)?,
                        session: row.get(2)?,
                        title: row.get(3)?,
                        // A transcript this build cannot read opens empty.
                        messages: serde_json::from_str(&messages)
                            .unwrap_or(serde_json::Value::Null),
                        updated_ms: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(sql_error)
    }

    /// Saves a chat, and keeps only the newest [`CHAT_LIMIT`].
    pub fn save_chat(&self, chat: &ChatRecord, now_ms: i64) -> Result<()> {
        let messages = chat.messages.to_string();
        if messages.len() > CHAT_BYTES {
            return Err(Error::config(
                "this chat is too long to keep; start a new one",
            ));
        }
        self.conn
            .execute(
                "INSERT INTO chats (id, agent, session, title, messages, updated_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (id) DO UPDATE SET
                     agent = excluded.agent, session = excluded.session, title = excluded.title,
                     messages = excluded.messages, updated_ms = excluded.updated_ms",
                params![
                    chat.id,
                    chat.agent,
                    chat.session,
                    chat.title,
                    messages,
                    now_ms
                ],
            )
            .map_err(sql_error)?;
        self.conn
            .execute(
                "DELETE FROM chats WHERE id NOT IN
                     (SELECT id FROM chats ORDER BY updated_ms DESC, id LIMIT ?1)",
                [CHAT_LIMIT],
            )
            .map_err(sql_error)?;
        Ok(())
    }

    /// Forgets a chat.
    pub fn delete_chat(&self, id: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM chats WHERE id = ?1", [id])
            .map_err(sql_error)?;
        Ok(())
    }

    // Buffers -------------------------------------------------------------

    /// Saves a tab's contents.
    pub fn save_buffer(&self, buffer: &Buffer, now_ms: i64) -> Result<()> {
        let linked = buffer
            .linked
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| Error::config(format!("the tab's sources could not be saved: {e}")))?;
        self.conn
            .execute(
                "INSERT INTO buffers (id, profile_id, database, title, sql, cursor, position, updated_ms, linked)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT (id) DO UPDATE SET
                     profile_id = excluded.profile_id, database = excluded.database,
                     title = excluded.title, sql = excluded.sql, cursor = excluded.cursor,
                     position = excluded.position, updated_ms = excluded.updated_ms,
                     linked = excluded.linked",
                params![
                    buffer.id,
                    buffer.profile_id,
                    buffer.database,
                    buffer.title,
                    buffer.sql,
                    buffer.cursor,
                    buffer.position,
                    now_ms,
                    linked
                ],
            )
            .map_err(sql_error)?;
        Ok(())
    }

    /// Every saved tab, in tab-strip order.
    pub fn buffers(&self) -> Result<Vec<Buffer>> {
        let mut statement = self
            .conn
            .prepare_cached(
                "SELECT id, profile_id, database, title, sql, cursor, position, updated_ms, linked
                 FROM buffers ORDER BY position, id",
            )
            .map_err(sql_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok(Buffer {
                    id: row.get(0)?,
                    profile_id: row.get(1)?,
                    database: row.get(2)?,
                    title: row.get(3)?,
                    sql: row.get(4)?,
                    cursor: row.get(5)?,
                    position: row.get(6)?,
                    updated_ms: row.get(7)?,
                    // A list this build cannot read opens as a plain tab.
                    linked: row
                        .get::<_, Option<String>>(8)?
                        .and_then(|json| serde_json::from_str(&json).ok()),
                })
            })
            .map_err(sql_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(sql_error)
    }

    /// Forgets a closed tab.
    pub fn delete_buffer(&self, id: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM buffers WHERE id = ?1", [id])
            .map_err(sql_error)?;
        Ok(())
    }

    // Layout --------------------------------------------------------------

    /// The layout value saved under `key` (panel sizes, open tree nodes...).
    pub fn layout(&self, key: &str) -> Result<Option<serde_json::Value>> {
        let text: Option<String> = self
            .conn
            .query_row("SELECT value FROM layout WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(sql_error)?;
        // A value that no longer parses is treated as unset: layout is a
        // convenience, never worth failing over.
        Ok(text.and_then(|text| serde_json::from_str(&text).ok()))
    }

    /// Saves a layout value.
    pub fn set_layout(&self, key: &str, value: &serde_json::Value) -> Result<()> {
        self.conn
            .execute(
                "INSERT INTO layout (key, value) VALUES (?1, ?2)
                 ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                params![key, value.to_string()],
            )
            .map_err(sql_error)?;
        Ok(())
    }

    // Catalog cache -------------------------------------------------------

    /// Replaces the cached database list for a profile. Cached objects of
    /// databases no longer listed are dropped too.
    pub fn replace_databases(
        &mut self,
        profile_id: &str,
        databases: &[String],
        now_ms: i64,
    ) -> Result<()> {
        let tx = self.conn.transaction().map_err(sql_error)?;
        tx.execute(
            "DELETE FROM catalog WHERE profile_id = ?1 AND schema = ''",
            [profile_id],
        )
        .map_err(sql_error)?;
        {
            let mut insert = tx
                .prepare_cached(
                    "INSERT OR REPLACE INTO catalog (profile_id, database, schema, name, kind, refreshed_ms)
                     VALUES (?1, ?2, '', '', 'database', ?3)",
                )
                .map_err(sql_error)?;
            for database in databases {
                insert
                    .execute(params![profile_id, database, now_ms])
                    .map_err(sql_error)?;
            }
        }
        tx.execute(
            "DELETE FROM catalog WHERE profile_id = ?1 AND schema <> ''
               AND database NOT IN (SELECT database FROM catalog WHERE profile_id = ?1 AND schema = '')",
            [profile_id],
        )
        .map_err(sql_error)?;
        tx.commit().map_err(sql_error)
    }

    /// Replaces the cached schemas and objects of one database.
    pub fn replace_objects(
        &mut self,
        profile_id: &str,
        database: &str,
        schemas: &[String],
        objects: &[CatalogObject],
        now_ms: i64,
    ) -> Result<()> {
        let tx = self.conn.transaction().map_err(sql_error)?;
        tx.execute(
            "DELETE FROM catalog WHERE profile_id = ?1 AND database = ?2 AND schema <> ''",
            params![profile_id, database],
        )
        .map_err(sql_error)?;
        {
            let mut insert = tx
                .prepare_cached(
                    "INSERT OR REPLACE INTO catalog (profile_id, database, schema, name, kind, refreshed_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )
                .map_err(sql_error)?;
            for schema in schemas.iter().filter(|s| !s.is_empty()) {
                insert
                    .execute(params![profile_id, database, schema, "", "schema", now_ms])
                    .map_err(sql_error)?;
            }
            for object in objects
                .iter()
                .filter(|o| !o.schema.is_empty() && !o.name.is_empty())
            {
                insert
                    .execute(params![
                        profile_id,
                        database,
                        object.schema,
                        object.name,
                        object.kind,
                        now_ms
                    ])
                    .map_err(sql_error)?;
            }
        }
        tx.commit().map_err(sql_error)
    }

    /// The cached names, for one profile or all of them, in a stable order.
    pub fn catalog(&self, profile_id: Option<&str>) -> Result<Vec<CatalogEntry>> {
        let mut statement = self
            .conn
            .prepare_cached(
                "SELECT profile_id, database, schema, name, kind, refreshed_ms
                 FROM catalog WHERE ?1 IS NULL OR profile_id = ?1
                 ORDER BY profile_id, database, schema, name",
            )
            .map_err(sql_error)?;
        let rows = statement
            .query_map([profile_id], |row| {
                let schema: String = row.get(2)?;
                let name: String = row.get(3)?;
                Ok(CatalogEntry {
                    profile_id: row.get(0)?,
                    database: row.get(1)?,
                    schema: (!schema.is_empty()).then_some(schema),
                    name: (!name.is_empty()).then_some(name),
                    kind: row.get(4)?,
                    refreshed_ms: row.get(5)?,
                })
            })
            .map_err(sql_error)?;
        rows.collect::<rusqlite::Result<_>>().map_err(sql_error)
    }

    /// What deleting profile `profile_id` would take with it, besides its
    /// open tabs: its favourites and its history.
    pub fn profile_usage(&self, profile_id: &str) -> Result<ProfileUsage> {
        let count = |sql: &str| -> Result<u64> {
            self.conn
                .query_row(sql, [profile_id], |row| row.get::<_, i64>(0))
                .map(|n| u64::try_from(n).unwrap_or(0))
                .map_err(sql_error)
        };
        Ok(ProfileUsage {
            favourites: count("SELECT count(*) FROM saved_queries WHERE profile_id = ?1")?,
            history: count("SELECT count(*) FROM history WHERE profile_id = ?1")?,
        })
    }

    /// Forgets everything that belongs to a deleted profile: its catalog
    /// cache, favourites, history and tabs.
    pub fn forget_profile(&mut self, profile_id: &str) -> Result<()> {
        let tx = self.conn.transaction().map_err(sql_error)?;
        for table in ["catalog", "saved_queries", "history", "buffers", "notes"] {
            tx.execute(
                &format!("DELETE FROM {table} WHERE profile_id = ?1"),
                [profile_id],
            )
            .map_err(sql_error)?;
        }
        tx.execute(
            "DELETE FROM links WHERE from_profile = ?1 OR to_profile = ?1",
            [profile_id],
        )
        .map_err(sql_error)?;
        tx.commit().map_err(sql_error)
    }
}

fn saved_query_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SavedQuery> {
    Ok(SavedQuery {
        id: row.get(0)?,
        name: row.get(1)?,
        profile_id: row.get(2)?,
        database: row.get(3)?,
        sql: row.get(4)?,
        position: row.get(5)?,
        run_count: row.get(6)?,
        last_run_ms: row.get(7)?,
        created_ms: row.get(8)?,
        updated_ms: row.get(9)?,
    })
}

/// A `LIKE` pattern matching `text` anywhere, with `%`, `_` and the escape
/// character itself taken literally.
fn like_pattern(text: &str) -> String {
    let mut pattern = String::with_capacity(text.len() + 2);
    pattern.push('%');
    for c in text.chars() {
        if matches!(c, '%' | '_' | '\\') {
            pattern.push('\\');
        }
        pattern.push(c);
    }
    pattern.push('%');
    pattern
}

fn sql_error(err: rusqlite::Error) -> Error {
    Error::storage(format!("the state database failed: {err}"))
}

enum Failure {
    Newer(i64),
    Damaged(String),
    Other(Error),
}

impl Failure {
    fn from_sql(err: rusqlite::Error) -> Failure {
        match err.sqlite_error_code() {
            Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => {
                Failure::Damaged(err.to_string())
            }
            _ => Failure::Other(sql_error(err)),
        }
    }

    fn into_error(self) -> Error {
        match self {
            Failure::Newer(version) => Error::storage(format!(
                "the state database has schema {version}, newer than this build"
            )),
            Failure::Damaged(reason) => {
                Error::storage(format!("the state database is damaged: {reason}"))
            }
            Failure::Other(err) => err,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> tempfile::TempDir {
        tempfile::tempdir().unwrap_or_else(|err| panic!("tempdir: {err}"))
    }

    fn run(sql: &str, profile: Option<&str>, started_ms: i64) -> NewHistoryEntry {
        NewHistoryEntry {
            profile_id: profile.map(str::to_owned),
            database: Some("app".into()),
            sql: sql.into(),
            started_ms,
            elapsed_ms: Some(3),
            rows: Some(1),
            error: None,
            source: None,
        }
    }

    #[test]
    fn history_is_newest_first_filtered_and_paged() -> Result<()> {
        let state = State::in_memory()?;
        state.add_history(&run("select 1", Some("a"), 1))?;
        state.add_history(&run("select 100% off", Some("b"), 2))?;
        state.add_history(&run("SELECT name FROM users", Some("a"), 3))?;

        let all = state.history(&HistoryQuery::default())?;
        assert_eq!(
            all.iter().map(|e| e.started_ms).collect::<Vec<_>>(),
            [3, 2, 1]
        );

        let for_a = state.history(&HistoryQuery {
            profile_id: Some("a".into()),
            ..HistoryQuery::default()
        })?;
        assert_eq!(for_a.len(), 2);

        // Case-insensitive, and `%` is matched literally.
        let found = state.history(&HistoryQuery {
            text: Some("users".into()),
            ..HistoryQuery::default()
        })?;
        assert_eq!(found.len(), 1);
        let percent = state.history(&HistoryQuery {
            text: Some("0% o".into()),
            ..HistoryQuery::default()
        })?;
        assert_eq!(percent.len(), 1);
        let literal = state.history(&HistoryQuery {
            text: Some("%".into()),
            ..HistoryQuery::default()
        })?;
        assert_eq!(literal.len(), 1);

        let page = state.history(&HistoryQuery {
            before_id: Some(all[0].id),
            limit: Some(1),
            ..HistoryQuery::default()
        })?;
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].started_ms, 2);

        state.clear_history(Some("a"))?;
        assert_eq!(state.history(&HistoryQuery::default())?.len(), 1);
        Ok(())
    }

    #[test]
    fn history_keeps_only_the_newest_entries() -> Result<()> {
        let state = State::in_memory()?;
        for i in 0..(HISTORY_LIMIT + 5) {
            state.add_history(&run("select 1", None, i))?;
        }
        let count: i64 = state
            .conn
            .query_row("SELECT count(*) FROM history", [], |row| row.get(0))
            .map_err(sql_error)?;
        assert_eq!(count, HISTORY_LIMIT);
        let newest = state.history(&HistoryQuery {
            limit: Some(1),
            ..HistoryQuery::default()
        })?;
        assert_eq!(newest[0].started_ms, HISTORY_LIMIT + 4);
        Ok(())
    }

    fn fields(name: &str, profile: Option<&str>, sql: &str) -> QueryFields {
        QueryFields {
            id: None,
            name: name.into(),
            profile_id: profile.map(str::to_owned),
            database: profile.map(|_| "app".to_owned()),
            sql: sql.into(),
        }
    }

    #[test]
    fn saved_queries_create_update_list_and_delete() -> Result<()> {
        let mut state = State::in_memory()?;
        let a = state.save_query(&fields("b report", Some("p1"), "select 1"), 10)?;
        state.save_query(&fields("A everywhere", None, "select 2"), 11)?;
        state.save_query(&fields("other", Some("p2"), "select 3"), 12)?;
        let a2 = state.save_query(
            &QueryFields {
                id: Some(a.id.clone()),
                sql: "select 10".into(),
                ..fields(" b report ", Some("p1"), "")
            },
            20,
        )?;
        assert_eq!(
            (
                a2.created_ms,
                a2.updated_ms,
                a2.sql.as_str(),
                a2.name.as_str(),
                a2.database.as_deref()
            ),
            (10, 20, "select 10", "b report", Some("app"))
        );

        // Newest first, then as reordered.
        let names = |state: &State, profile| -> Result<Vec<String>> {
            Ok(state
                .saved_queries(profile)?
                .into_iter()
                .map(|q| q.name)
                .collect())
        };
        assert_eq!(names(&state, Some("p1"))?, ["A everywhere", "b report"]);
        assert_eq!(names(&state, None)?, ["other", "A everywhere", "b report"]);
        state.reorder_queries(std::slice::from_ref(&a.id))?;
        assert_eq!(names(&state, None)?, ["b report", "other", "A everywhere"]);

        // An "any connection" query has no database of its own.
        let anywhere = state.save_query(
            &QueryFields {
                database: Some("app".into()),
                ..fields("x", None, "select 4")
            },
            30,
        )?;
        assert_eq!(anywhere.database, None);

        state.query_ran(&a.id, 40)?;
        state.query_ran(&a.id, 41)?;
        let ran = state
            .saved_query(&a.id)?
            .ok_or_else(|| Error::internal("gone"))?;
        assert_eq!((ran.run_count, ran.last_run_ms), (2, Some(41)));

        assert!(state.save_query(&fields(" ", None, "x"), 1).is_err());
        assert!(
            state
                .save_query(
                    &QueryFields {
                        id: Some("missing".into()),
                        ..fields("x", None, "x")
                    },
                    1
                )
                .is_err()
        );

        state.delete_query(&a.id)?;
        assert!(state.saved_query(&a.id)?.is_none());
        Ok(())
    }

    #[test]
    fn identical_runs_group_into_one_entry() -> Result<()> {
        let state = State::in_memory()?;
        state.add_history(&run("select 1", Some("a"), 1))?;
        state.add_history(&run("select 2", Some("a"), 2))?;
        state.add_history(&run("select 1", Some("a"), 3))?;
        state.add_history(&run("select 1", Some("b"), 4))?;
        state.add_history(&NewHistoryEntry {
            error: Some("boom".into()),
            ..run("select 1", Some("a"), 5)
        })?;
        let grouped = state.history(&HistoryQuery {
            grouped: Some(true),
            ..HistoryQuery::default()
        })?;
        assert_eq!(
            grouped
                .iter()
                .map(|e| (e.started_ms, e.runs))
                .collect::<Vec<_>>(),
            [(5, 3), (4, 1), (2, 1)]
        );
        // The newest run's outcome stands for the group.
        assert_eq!(grouped[0].error.as_deref(), Some("boom"));

        let failed = state.history(&HistoryQuery {
            grouped: Some(true),
            failed_only: Some(true),
            ..HistoryQuery::default()
        })?;
        assert_eq!(
            failed.iter().map(|e| e.runs).collect::<Vec<_>>(),
            [1],
            "only the failed run counts"
        );

        let page = state.history(&HistoryQuery {
            grouped: Some(true),
            before_id: Some(grouped[1].id),
            ..HistoryQuery::default()
        })?;
        assert_eq!(page.iter().map(|e| e.started_ms).collect::<Vec<_>>(), [2]);
        Ok(())
    }

    #[test]
    fn history_says_which_agent_ran_a_script() -> Result<()> {
        let state = State::in_memory()?;
        state.add_history(&run("select 1", Some("a"), 1))?;
        state.add_history(&NewHistoryEntry {
            source: Some("Claude Code".into()),
            ..run("select 1", Some("a"), 2)
        })?;
        let grouped = state.history(&HistoryQuery {
            grouped: Some(true),
            ..HistoryQuery::default()
        })?;
        // The same script from the user and from an agent are two entries.
        assert_eq!(
            grouped
                .iter()
                .map(|e| e.source.as_deref())
                .collect::<Vec<_>>(),
            [Some("Claude Code"), None]
        );
        Ok(())
    }

    #[test]
    fn a_version_1_database_gains_favourites() -> Result<()> {
        let dir = temp();
        let path = dir.path().join("state.db");
        {
            let conn = Connection::open(&path).map_err(sql_error)?;
            conn.execute_batch(&format!("{SCHEMA_V1} PRAGMA user_version = 1;"))
                .map_err(sql_error)?;
            conn.execute(
                "INSERT INTO saved_queries VALUES ('q', 'old', 'p', 'select 1', 1, 1)",
                [],
            )
            .map_err(sql_error)?;
        }
        let (state, notice) = State::open(&path, 2)?;
        assert!(notice.is_none());
        let queries = state.saved_queries(None)?;
        assert_eq!(
            (
                queries[0].name.as_str(),
                queries[0].run_count,
                queries[0].database.as_ref()
            ),
            ("old", 0, None)
        );
        Ok(())
    }

    #[test]
    fn notes_are_saved_kept_changed_and_forgotten_with_their_connection() -> Result<()> {
        let mut state = State::in_memory()?;
        let mine = state.save_note(
            &NoteFields {
                id: None,
                profile_id: "p".into(),
                database: Some("app".into()),
                subject: Some("sales.orders.status".into()),
                text: "  3 means refunded ".into(),
                source: None,
                kept: true,
            },
            5,
        )?;
        assert_eq!(mine.text, "3 means refunded");
        assert!(mine.kept);
        let suggested = state.save_note(
            &NoteFields {
                id: None,
                profile_id: "p".into(),
                database: None,
                subject: Some("  ".into()),
                text: "events is huge: filter by day".into(),
                source: Some("Claude Code".into()),
                kept: false,
            },
            6,
        )?;
        assert_eq!(suggested.subject, None, "a blank subject is none");
        assert!(!suggested.kept);
        state.keep_note(suggested.id, 7)?;
        let changed = state.save_note(
            &NoteFields {
                id: Some(mine.id),
                text: "3 means refunded, 4 disputed".into(),
                ..NoteFields {
                    id: None,
                    profile_id: "p".into(),
                    database: Some("app".into()),
                    subject: Some("sales.orders.status".into()),
                    text: String::new(),
                    source: None,
                    kept: true,
                }
            },
            8,
        )?;
        assert_eq!((changed.created_ms, changed.updated_ms), (5, 8));
        let all = state.notes(Some("p"))?;
        assert_eq!(all.len(), 2);
        assert!(all.iter().all(|n| n.kept));
        assert!(state.notes(Some("other"))?.is_empty());
        assert!(
            state
                .save_note(
                    &NoteFields {
                        text: " ".into(),
                        ..all[0].clone().into()
                    },
                    9
                )
                .is_err()
        );
        state.delete_note(all[0].id)?;
        assert_eq!(state.notes(None)?.len(), 1);
        state.forget_profile("p")?;
        assert!(state.notes(None)?.is_empty());
        Ok(())
    }

    #[test]
    fn links_are_saved_once_either_way_round_and_forgotten_with_a_connection() -> Result<()> {
        let mut state = State::in_memory()?;
        let end = |profile: &str, table: &str, column: &str| LinkEnd {
            profile_id: profile.into(),
            database: None,
            schema: "public".into(),
            table: table.into(),
            column: column.into(),
        };
        let users = end("prod", "users", "id");
        let accounts = end("crm", "accounts", "user_id");
        let saved = state.save_link(&users, &accounts, 5)?;
        assert_eq!(
            (saved.from.clone(), saved.to.clone()),
            (users.clone(), accounts.clone())
        );
        // The same link, either way round, is not saved twice.
        assert_eq!(state.save_link(&accounts, &users, 6)?.id, saved.id);
        assert!(state.save_link(&users, &users, 7).is_err());
        state.save_link(
            &end("crm", "accounts", "id"),
            &end("billing", "invoices", "account"),
            8,
        )?;
        assert_eq!(state.links()?.len(), 2);
        state.forget_profile("prod")?;
        assert_eq!(state.links()?.len(), 1);
        let left = state.links()?[0].id;
        state.delete_link(left)?;
        assert!(state.links()?.is_empty());
        Ok(())
    }

    #[test]
    fn chats_are_kept_newest_first_and_only_the_newest_hundred() -> Result<()> {
        let state = State::in_memory()?;
        let chat = |id: &str| ChatRecord {
            id: id.into(),
            agent: "claudeCode".into(),
            session: Some(format!("s-{id}")),
            title: format!("about {id}"),
            messages: serde_json::json!([{ "role": "user", "text": id }]),
            updated_ms: 0,
        };
        state.save_chat(&chat("a"), 1)?;
        state.save_chat(&chat("b"), 2)?;
        let list = state.chats()?;
        assert_eq!(
            list.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["b", "a"]
        );
        let a = state.chat("a")?.expect("a");
        assert_eq!(a.session.as_deref(), Some("s-a"));
        assert_eq!(a.messages[0]["text"], "a");
        // Saving again updates it in place.
        state.save_chat(
            &ChatRecord {
                title: "renamed".into(),
                ..chat("a")
            },
            3,
        )?;
        assert_eq!(state.chats()?[0].title, "renamed");
        for n in 0..CHAT_LIMIT {
            state.save_chat(&chat(&format!("c{n}")), 10 + n)?;
        }
        assert_eq!(state.chats()?.len() as i64, CHAT_LIMIT);
        assert!(state.chat("a")?.is_none(), "the oldest are forgotten");
        state.delete_chat(&format!("c{}", CHAT_LIMIT - 1))?;
        assert_eq!(state.chats()?.len() as i64, CHAT_LIMIT - 1);
        Ok(())
    }

    #[test]
    fn buffers_and_layout_round_trip() -> Result<()> {
        let state = State::in_memory()?;
        let mut tab = Buffer {
            id: "t1".into(),
            profile_id: Some("p".into()),
            database: Some("app".into()),
            title: "Query 1".into(),
            sql: "select 1;".into(),
            cursor: 8,
            position: 1,
            updated_ms: 0,
            linked: None,
        };
        state.save_buffer(&tab, 5)?;
        tab.sql = "select 2;".into();
        state.save_buffer(&tab, 6)?;
        state.save_buffer(
            &Buffer {
                id: "t0".into(),
                position: 0,
                ..tab.clone()
            },
            7,
        )?;
        let tabs = state.buffers()?;
        assert_eq!(
            tabs.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            ["t0", "t1"]
        );
        assert_eq!((tabs[1].sql.as_str(), tabs[1].updated_ms), ("select 2;", 6));
        tab.linked = Some(vec![LinkedSource {
            profile_id: "p".into(),
            database: None,
            alias: "prod".into(),
        }]);
        state.save_buffer(&tab, 8)?;
        assert_eq!(state.buffers()?[1].linked, tab.linked);
        state.delete_buffer("t0")?;
        assert_eq!(state.buffers()?.len(), 1);

        assert_eq!(state.layout("panels")?, None);
        let value = serde_json::json!({ "navigator": 22, "inspector": 18 });
        state.set_layout("panels", &value)?;
        assert_eq!(state.layout("panels")?, Some(value));
        Ok(())
    }

    #[test]
    fn the_catalog_cache_replaces_by_profile_and_database() -> Result<()> {
        let mut state = State::in_memory()?;
        state.replace_databases("p", &["app".into(), "old".into()], 1)?;
        state.replace_databases("q", &["other".into()], 1)?;
        state.replace_objects(
            "p",
            "old",
            &["public".into()],
            &[CatalogObject {
                schema: "public".into(),
                name: "gone".into(),
                kind: "table".into(),
            }],
            2,
        )?;
        state.replace_objects(
            "p",
            "app",
            &["public".into(), "sales".into()],
            &[CatalogObject {
                schema: "sales".into(),
                name: "orders".into(),
                kind: "table".into(),
            }],
            2,
        )?;
        assert_eq!(state.catalog(Some("p"))?.len(), 2 + 1 + 1 + 2 + 1);

        // "old" disappears from the server: its objects go with it.
        state.replace_databases("p", &["app".into()], 3)?;
        let p = state.catalog(Some("p"))?;
        assert!(p.iter().all(|e| e.database == "app"), "{p:?}");
        let orders = p
            .iter()
            .find(|e| e.name.as_deref() == Some("orders"))
            .ok_or_else(|| Error::internal("orders missing"))?;
        assert_eq!(
            (orders.schema.as_deref(), orders.kind.as_str()),
            (Some("sales"), "table")
        );
        let database = p
            .iter()
            .find(|e| e.kind == "database")
            .ok_or_else(|| Error::internal("database missing"))?;
        assert_eq!((database.schema.as_ref(), database.refreshed_ms), (None, 3));
        assert_eq!(state.catalog(None)?.len(), p.len() + 1);

        state.forget_profile("p")?;
        assert!(state.catalog(Some("p"))?.is_empty());
        assert_eq!(state.catalog(None)?.len(), 1);
        Ok(())
    }

    #[test]
    fn state_survives_reopening() -> Result<()> {
        let dir = temp();
        let path = dir.path().join("state.db");
        {
            let (state, notice) = State::open(&path, 1)?;
            assert!(notice.is_none());
            state.add_history(&run("select 1", None, 1))?;
        }
        let (state, notice) = State::open(&path, 2)?;
        assert!(notice.is_none());
        assert_eq!(state.history(&HistoryQuery::default())?.len(), 1);
        Ok(())
    }

    #[test]
    fn a_damaged_database_is_moved_aside_and_replaced() -> Result<()> {
        let dir = temp();
        let path = dir.path().join("state.db");
        let junk = vec![0x5a_u8; 8192];
        std::fs::write(&path, &junk).map_err(|e| Error::internal(e.to_string()))?;
        let (state, notice) = State::open(&path, 77)?;
        let Some(Notice::Recovered(recovered)) = notice else {
            return Err(Error::internal(format!(
                "expected recovery, got {notice:?}"
            )));
        };
        assert_eq!(recovered.kept_as, dir.path().join("state.db.corrupt-77"));
        assert_eq!(std::fs::read(&recovered.kept_as).ok(), Some(junk));
        state.add_history(&run("select 1", None, 1))?;
        Ok(())
    }

    #[test]
    fn a_newer_database_is_left_alone() -> Result<()> {
        let dir = temp();
        let path = dir.path().join("state.db");
        {
            let conn = Connection::open(&path).map_err(sql_error)?;
            conn.execute_batch("CREATE TABLE future (x); PRAGMA user_version = 9;")
                .map_err(sql_error)?;
        }
        let (state, notice) = State::open(&path, 1)?;
        assert!(
            matches!(notice, Some(Notice::NewerFormat { version: 9, .. })),
            "{notice:?}"
        );
        state.add_history(&run("select 1", None, 1))?;
        let conn = Connection::open(&path).map_err(sql_error)?;
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(sql_error)?;
        assert_eq!(version, 9);
        Ok(())
    }
}
