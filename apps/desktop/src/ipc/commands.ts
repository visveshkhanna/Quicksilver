import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { decodePage, type Page } from './page'
import type {
  AgentRules,
  AppInfo,
  ColumnInfo,
  CopyFormat,
  CreateObject,
  DbObject,
  EditTarget,
  Engine,
  ForeignKey,
  LinkedInfo,
  LinkedPlan,
  LinkedSource,
  McpStatus,
  ObjectKind,
  Plan,
  ResultInfo,
  RowEdit,
  RunEvent,
  SessionInfo,
  SortDirection,
  StatementRange,
} from './types'

export type { AppInfo } from './types'

/**
 * The app's name, version and known engines.
 *
 * Outside the Tauri shell (the UI opened in a plain browser with `pnpm
 * dev:web`) there is no backend, so this resolves to `null` and the UI shows
 * that it is running without one.
 */
export async function appInfo(): Promise<AppInfo | null> {
  if (!isTauri()) return null
  return invoke<AppInfo>('app_info')
}

/** The MCP server's settings and state. */
export function mcpStatus(): Promise<McpStatus> {
  return invoke('mcp_status')
}

/** Turns the MCP server on or off. */
export function mcpSetEnabled(enabled: boolean): Promise<McpStatus> {
  return invoke('mcp_set_enabled', { enabled })
}

/** Replaces the MCP token; clients set up with the old one stop working. */
export function mcpNewToken(): Promise<McpStatus> {
  return invoke('mcp_new_token')
}

/** Replaces what agents may do. */
export function mcpSetRules(rules: AgentRules): Promise<McpStatus> {
  return invoke('mcp_set_rules', { rules })
}

/** Forgets an agent from the list of those seen. */
export function agentForget(id: string): Promise<McpStatus> {
  return invoke('agent_forget', { id })
}

/** The most frequent values of a column, from its first rows, as text. */
export function columnValues(
  session: number,
  schema: string | null,
  table: string,
  column: string,
): Promise<string[]> {
  return invoke('column_values', { session, schema, table, column })
}

/** Opens one of the project's pages in the browser. */
export function openLink(which: 'repo' | 'releases' | 'issues' | 'license'): Promise<void> {
  return invoke('open_link', { which })
}

/** The user's answer to an agent's proposed write. */
export function agentAnswer(id: number, approved: boolean): Promise<void> {
  return invoke('agent_answer', { id, approved })
}

/** Shows the log folder in the OS file manager. */
export function openLogFolder(): Promise<void> {
  return invoke('open_log_folder')
}

/** Writes an error the UI showed into the app's log. Never fails loudly. */
export function logUiError(message: string): void {
  if (isTauri()) void invoke('log_ui_error', { message }).catch(() => {})
}

/** The app's name, version and engines, from the backend. Rejects without one. */
export function backendInfo(): Promise<AppInfo> {
  return invoke<AppInfo>('app_info')
}

/** Opens a session from a connection URL. Rejects with a `QsError`. */
export function connect(url: string, password?: string): Promise<SessionInfo> {
  return invoke('connect', { url, password: password ?? null })
}

export function disconnect(session: number): Promise<void> {
  return invoke('disconnect', { session })
}

/**
 * Where a run came from, for its history entry, and whether the user has
 * confirmed statements that change the schema.
 */
export type RunContext = { profileId: string | null; database: string | null; confirmed?: boolean }

/**
 * Starts a script; `onEvent` receives every `RunEvent`. Resolves to the run
 * id. The run is added to history under `context`.
 */
export function run(
  session: number,
  script: string,
  rowCap: number | null,
  onEvent: (event: RunEvent) => void,
  context: RunContext = { profileId: null, database: null },
): Promise<number> {
  const channel = new Channel<RunEvent>()
  channel.onmessage = onEvent
  return invoke('run', {
    session,
    script,
    rowCap,
    profileId: context.profileId,
    database: context.database,
    confirmed: context.confirmed ?? false,
    onEvent: channel,
  })
}

/**
 * Opens read-only connections to a linked query's sources, kept open for
 * `runLinked` until `closeLinked`.
 */
export function openLinked(sources: LinkedSource[]): Promise<LinkedInfo> {
  return invoke('open_linked', { sources })
}

/**
 * Starts a linked query, keeping at most `rowCap` rows; `onEvent` receives
 * every `RunEvent`. Resolves to the run id.
 */
export function runLinked(
  id: number,
  sql: string,
  rowCap: number | null,
  onEvent: (event: RunEvent) => void,
): Promise<number> {
  const channel = new Channel<RunEvent>()
  channel.onmessage = onEvent
  return invoke('run_linked', { id, sql, rowCap, onEvent: channel })
}

/** A linked query's plan, and the statements each source would be sent. */
export function explainLinked(id: number, sql: string): Promise<LinkedPlan> {
  return invoke('explain_linked', { id, sql })
}

export function closeLinked(id: number): Promise<void> {
  return invoke('close_linked', { id })
}

export function cancelRun(run: number): Promise<void> {
  return invoke('cancel_run', { run })
}

/** A page of rows, fetched as raw bytes and decoded here. */
export async function fetchPage(result: number, offset: number, count: number): Promise<Page> {
  const bytes = await invoke<ArrayBuffer>('fetch_page', { result, offset, count })
  return decodePage(bytes)
}

export function resultInfo(result: number): Promise<ResultInfo> {
  return invoke('result_info', { result })
}

export function closeResult(result: number): Promise<void> {
  return invoke('close_result', { result })
}

export function listDatabases(session: number): Promise<string[]> {
  return invoke('list_databases', { session })
}

export function listSchemas(session: number): Promise<string[]> {
  return invoke('list_schemas', { session })
}

export function listObjects(session: number, schema: string): Promise<DbObject[]> {
  return invoke('list_objects', { session, schema })
}

export function listColumns(session: number, schema: string, table: string): Promise<ColumnInfo[]> {
  return invoke('list_columns', { session, schema, table })
}

/** The statement under the cursor, as UTF-16 offsets into `script`. */
export function statementAt(script: string, engine: Engine, cursor: number): Promise<StatementRange | null> {
  return invoke('statement_at', { script, engine, cursor })
}

/** Sorts a finished result by `column`, or restores arrival order with `null`. */
export function sortResult(result: number, column: number | null, direction: SortDirection = 'ascending') {
  return invoke<void>('sort_result', { result, column, direction })
}

/** Rows `offset .. offset + count` of a result, as shown, in `format`. */
export function copyRows(
  result: number,
  offset: number,
  count: number,
  columns: number[],
  format: CopyFormat,
): Promise<string> {
  return invoke('copy_rows', { result, offset, count, columns, format })
}

export function listForeignKeys(session: number, schema: string): Promise<ForeignKey[]> {
  return invoke('list_foreign_keys', { session, schema })
}

/** How the server would run one statement, without running it. */
export function explain(session: number, statement: string): Promise<Plan> {
  return invoke('explain', { session, statement })
}

/** The SQL that creates an object. */
/** The statements that would create `object`, generated and checked in Rust. Nothing runs. */
export function planCreate(session: number, object: CreateObject): Promise<string[]> {
  return invoke('plan_create', { session, object })
}

/** Creates `object` from statements generated again in Rust; returns them. */
export function createObject(session: number, object: CreateObject): Promise<string[]> {
  return invoke('create_object', { session, object })
}

/** The sample shop database's path, made the first time it is asked for. */
export function sampleDatabase(): Promise<string> {
  return invoke('sample_database')
}

/** Creates an empty SQLite database file, which must not exist yet. */
export function createSqliteFile(path: string): Promise<void> {
  return invoke('create_sqlite_file', { path })
}

export function objectDdl(session: number, schema: string, name: string, kind: ObjectKind): Promise<string> {
  return invoke('object_ddl', { session, schema, name, kind })
}

/** Whether a result's rows can be edited, and how rows are named. */
export function editTarget(result: number): Promise<EditTarget> {
  return invoke('edit_target', { result })
}

/** The statements `edits` would run, each checked by its gate; runs nothing. */
export function previewEdits(result: number, edits: RowEdit[]): Promise<string[]> {
  return invoke('preview_edits', { result, edits })
}

/** Runs `edits` in one transaction; nothing is saved unless each changes exactly one row. */
export function applyEdits(result: number, edits: RowEdit[]): Promise<string[]> {
  return invoke('apply_edits', { result, edits })
}

/** The filter bar's query, built and checked by the filter gate in Rust. */
export function filterQuery(
  engine: Engine,
  schema: string | null,
  table: string,
  filter: string,
): Promise<string> {
  return invoke('filter_query', { engine, schema, table, filter })
}
