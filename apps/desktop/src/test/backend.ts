// A stand-in for the Rust side, behind Tauri's IPC mock, so UI flows can be
// tested end to end in jsdom. It keeps just enough state to answer the
// commands the flows use, and records every call.

import { mockIPC } from '@tauri-apps/api/mocks'
import type { AgentStatus, ChatEvent, ChatRecord } from '../ipc/chat'
import engines from '../ipc/generated/engines.json'
import type {
  CatalogEntry,
  HistoryEntry,
  HistoryQuery,
  ImportCandidate,
  ImportResult,
  ImportScan,
  Link,
  LinkEnd,
  Note,
  NoteFields,
  Notice,
  Profile,
  ProfileFields,
  QueryFields,
  SavedQuery,
} from '../ipc/store'
import type { AgentClient, Column, CreateObject, McpStatus, RunEvent } from '../ipc/types'

/** Encodes rows as the Rust side's binary page (see `src/ipc/page.ts`). */
export function encodePage(
  offset: number,
  rows: (string | null)[][],
  width: number,
  sources: number[] = rows.map((_, i) => offset + i),
): ArrayBuffer {
  const encoder = new TextEncoder()
  const encoded = rows.map((row) => row.map((c) => (c === null ? null : encoder.encode(c))))
  const size = 20 + encoded.reduce((n, row) => n + 8 + row.reduce((m, c) => m + 4 + (c?.length ?? 0), 0), 0)
  const buffer = new ArrayBuffer(size)
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  bytes.set([0x51, 0x53, 0x50, 0x32])
  view.setUint32(4, rows.length, true)
  view.setUint32(8, width, true)
  view.setBigUint64(12, BigInt(offset), true)
  let at = 20
  encoded.forEach((row, r) => {
    view.setBigUint64(at, BigInt(sources[r] ?? offset + r), true)
    at += 8
    for (const c of row) {
      view.setUint32(at, c === null ? 0xffffffff : c.length, true)
      at += 4
      if (c) {
        bytes.set(c, at)
        at += c.length
      }
    }
  })
  return buffer
}

/** What a fake run returns: these columns and rows for any statement, unless it says `error`. */
export const PEOPLE: { columns: Column[]; rows: (string | null)[][] } = {
  columns: [
    { name: 'id', typeTag: 'integer', dbType: 'int4', source: null },
    { name: 'name', typeTag: 'text', dbType: 'text', source: null },
  ],
  rows: [
    ['2', 'b'],
    ['10', 'c'],
    ['1', null],
  ],
}

type Result = { columns: Column[]; rows: (string | null)[][]; order: number[]; script: string }

export type Call = { cmd: string; args: Record<string, unknown> }

export function profile(id: string, name: string, over: Partial<ProfileFields> = {}): Profile {
  return {
    id,
    name,
    project: null,
    color: null,
    engine: 'postgres',
    host: '127.0.0.1',
    port: 15432,
    user: 'quicksilver',
    database: 'quicksilver_dev',
    path: null,
    sslMode: 'disable',
    sslRootCert: null,
    options: {},
    auth: { kind: 'saved' },
    mode: 'readWrite',
    agents: 'off',
    agentsSeePersonal: false,
    createdMs: 1,
    updatedMs: 1,
    ...over,
  }
}

export function databaseEntry(profileId: string, database: string): CatalogEntry {
  return { profileId, database, schema: null, name: null, kind: 'database', refreshedMs: 1 }
}

export function objectEntry(
  profileId: string,
  database: string,
  schema: string,
  name: string,
  kind = 'table',
) {
  return { profileId, database, schema, name, kind, refreshedMs: 1 } satisfies CatalogEntry
}

/** What the Rust create gate would say: statements, or the first problem. */
function fakeCreate(object: CreateObject): string[] {
  if (object.kind !== 'table') {
    if (!object.name.trim()) throw { kind: 'config', message: `the ${object.kind} needs a name` }
    return [`CREATE ${object.kind.toUpperCase()} "${object.name}"`]
  }
  const d = object.design
  if (!d.name.trim()) throw { kind: 'config', message: 'the table needs a name' }
  const cols = d.columns.map((c) => `"${c.name}" ${c.dataType}`).join(', ')
  return [
    `CREATE TABLE "${d.schema}"."${d.name}" (${cols})`,
    ...d.indexes.map((i) => `CREATE INDEX ON "${d.name}" (${i.columns.join(', ')})`),
  ]
}

/** History as the store lists it: filtered, newest first, identical runs grouped on request. */
function fakeHistory(history: HistoryEntry[], q: HistoryQuery): HistoryEntry[] {
  const text = q.text?.toLowerCase() ?? null
  const matching = history.filter(
    (h) =>
      (!q.profileId || h.profileId === q.profileId) &&
      (text === null || h.sql.toLowerCase().includes(text)) &&
      (!q.failedOnly || h.error !== null),
  )
  let list = [...matching].reverse()
  if (q.grouped) {
    const groups = new Map<string, HistoryEntry>()
    for (const h of list) {
      const key = `${h.profileId}\u0000${h.database}\u0000${h.sql}`
      const seen = groups.get(key)
      if (seen) seen.runs += 1
      else groups.set(key, { ...h, runs: 1 })
    }
    list = [...groups.values()]
  }
  return list.filter((h) => q.beforeId == null || h.id < q.beforeId).slice(0, q.limit ?? 100)
}

/** The agents the fake finds: Claude Code ready, Codex signed out, the rest missing. */
export const CHAT_AGENTS: AgentStatus[] = [
  {
    kind: 'claudeCode',
    name: 'Claude Code',
    path: '/usr/local/bin/claude',
    version: '2.1.334 (Claude Code)',
    signedIn: true,
    loginCommand: 'claude auth login',
    installUrl: 'https://docs.claude.com/en/docs/claude-code/setup',
    supported: true,
  },
  {
    kind: 'codex',
    name: 'Codex',
    path: '/usr/local/bin/codex',
    version: 'codex-cli 0.170.0',
    signedIn: false,
    loginCommand: 'codex login',
    installUrl: 'https://github.com/openai/codex',
    supported: false,
  },
  {
    kind: 'gemini',
    name: 'Gemini CLI',
    path: null,
    version: null,
    signedIn: null,
    loginCommand: 'gemini',
    installUrl: 'https://github.com/google-gemini/gemini-cli',
    supported: false,
  },
  {
    kind: 'cursor',
    name: 'Cursor',
    path: null,
    version: null,
    signedIn: null,
    loginCommand: 'cursor-agent login',
    installUrl: 'https://cursor.com/cli',
    supported: false,
  },
]

export function fakeBackend({
  profiles = [] as Profile[],
  catalog = [] as CatalogEntry[],
  needsPassword = new Set<string>(),
  notices = [] as Notice[],
  /** Whether the tour was seen before; most tests do not want it popping up. */
  tourSeen = true,
  /** Agents that have connected before. */
  agentClients = [] as AgentClient[],
  /** The agents the chat panel finds. */
  chatAgents = CHAT_AGENTS,
  /** Notes saved before, suggestions included. */
  notes: savedNotes = [] as Note[],
} = {}) {
  const calls: Call[] = []
  const buffers = new Map<string, unknown>()
  const layout = new Map<string, unknown>(tourSeen ? [['tourSeen', true]] : [])
  const saved = new Map<string, string>()
  const history: HistoryEntry[] = []
  const mcp: McpStatus = {
    enabled: false,
    running: false,
    url: 'http://127.0.0.1:47817/mcp',
    token: 'qs-secret-token',
    command: '/Applications/Quicksilver.app/Contents/MacOS/quicksilver',
    error: null as string | null,
    rules: {
      schema: true,
      queries: true,
      history: true,
      favourites: true,
      saveFavourites: true,
      openTabs: true,
      proposeWrites: true,
      notes: true,
      suggestNotes: true,
      maxRows: 1000,
    },
    clients: agentClients,
  }
  let queries: SavedQuery[] = []
  let nextSession = 1
  /** Sessions the "server" has closed: every use fails with `closed`. */
  const dead = new Set<number>()
  let nextId = 100
  const results = new Map<number, Result>()
  let notes = [...savedNotes]
  let links: Link[] = []
  const keptChats = new Map<string, ChatRecord>()
  /** Open chats, by id. */
  const chats = new Map<number, { send: (event: ChatEvent) => void; started: boolean }>()
  /** Open linked queries: their sources' aliases. */
  const linked = new Map<number, string[]>()
  const sendTo = <T = RunEvent>(channel: unknown) => {
    const id = (channel as { id: number }).id
    let index = 0
    return (message: T) =>
      (
        window as unknown as { __TAURI_INTERNALS__: { runCallback: (id: number, data: unknown) => void } }
      ).__TAURI_INTERNALS__.runCallback(id, { index: index++, message })
  }

  mockIPC((cmd, payload) => {
    const args = (payload ?? {}) as Record<string, unknown>
    calls.push({ cmd, args })
    const dbeaver = fakeDbeaver(cmd, args, profiles, () => `imported-${nextId++}`)
    if (dbeaver.handled) return dbeaver.value
    switch (cmd) {
      case 'app_info':
        return { name: 'Quicksilver', version: '0.0.0-test', engines }
      case 'list_profiles':
        return [...profiles]
      case 'catalog':
        return [...catalog]
      case 'buffers':
        return [...buffers.values()]
      case 'store_notices':
        return [...notices]
      case 'history':
        return fakeHistory(history, (args.query ?? {}) as HistoryQuery)
      case 'clear_history': {
        const id = args.profileId as string | null
        const keep = history.filter((h) => id !== null && h.profileId !== id)
        history.splice(0, history.length, ...keep)
        return null
      }
      case 'saved_queries':
        return [...queries]
      case 'save_query': {
        const f = args.fields as QueryFields
        const database = f.profileId ? f.database : null
        const old = queries.find((q) => q.id === f.id)
        if (old) {
          const next = { ...old, name: f.name.trim(), profileId: f.profileId, database, sql: f.sql }
          queries = queries.map((q) => (q.id === old.id ? next : q))
          return next
        }
        const made: SavedQuery = {
          id: `q${nextId++}`,
          name: f.name.trim(),
          profileId: f.profileId,
          database,
          sql: f.sql,
          position: 0,
          runCount: 0,
          lastRunMs: null,
          createdMs: 1,
          updatedMs: 1,
        }
        queries = [made, ...queries]
        return made
      }
      case 'reorder_queries': {
        const ids = args.ids as string[]
        queries = ids.flatMap((id) => queries.filter((q) => q.id === id))
        return null
      }
      case 'query_ran':
        queries = queries.map((q) =>
          q.id === args.id ? { ...q, runCount: q.runCount + 1, lastRunMs: 2 } : q,
        )
        return null
      case 'delete_query':
        queries = queries.filter((q) => q.id !== args.id)
        return null
      case 'get_layout':
        return layout.get(args.key as string) ?? null
      case 'set_layout':
        layout.set(args.key as string, args.value)
        return null
      case 'save_buffer': {
        const b = args.buffer as { id: string }
        buffers.set(b.id, b)
        return null
      }
      case 'delete_buffer':
        buffers.delete(args.id as string)
        return null
      case 'connect_profile': {
        const id = args.id as string
        if (needsPassword.has(id) && !saved.has(id) && args.password === null) {
          throw { kind: 'passwordNeeded', message: 'no password is saved' }
        }
        const p = profiles.find((x) => x.id === id)
        if (p?.host === 'unreachable.example') {
          throw { kind: 'connect', message: 'could not connect to server: Connection refused' }
        }
        if (args.password === 'wrong') {
          throw { kind: 'auth', message: 'password authentication failed for user "quicksilver"' }
        }
        return {
          id: nextSession++,
          engine: p?.engine ?? 'postgres',
          database: (args.database as string | null) ?? p?.database ?? null,
          readOnly: p?.mode === 'readOnly',
        }
      }
      case 'create_profile': {
        const created = { ...(args.fields as ProfileFields), id: `p${nextId++}`, createdMs: 1, updatedMs: 1 }
        profiles.push(created)
        return created
      }
      case 'update_profile': {
        const change = args.password as { kind: string; password?: string }
        if (change.kind === 'set') saved.set(args.id as string, change.password ?? '')
        const p = profiles.find((x) => x.id === args.id)
        return { ...p, ...(args.fields as object) }
      }
      case 'index_database': {
        // Every database has one table named after it, so a search can tell them apart.
        const { profileId, database } = args as { profileId: string; database: string }
        const name = `${database}_events`
        if (!catalog.some((e) => e.profileId === profileId && e.database === database && e.name === name)) {
          catalog.push(objectEntry(profileId, database, 'public', name))
        }
        return null
      }
      case 'parse_url': {
        // Enough of Rust's reader for the form's flows: server URLs, optionally JDBC ones.
        const text = String(args.url)
          .trim()
          .replace(/^jdbc:/i, '')
        let url: URL
        try {
          url = new URL(text.replace(/^postgres(ql)?:/i, 'http:'))
        } catch {
          throw { kind: 'config', message: 'not a connection URL: relative URL without a base' }
        }
        if (!/^postgres(ql)?:/i.test(text))
          throw { kind: 'config', message: 'no engine uses that URL scheme' }
        const user = decodeURIComponent(url.username) || url.searchParams.get('user')
        const password =
          url.password !== '' ? decodeURIComponent(url.password) : url.searchParams.get('password')
        const database = decodeURIComponent(url.pathname.slice(1)) || null
        return {
          fields: {
            ...profile('', database ?? url.hostname),
            host: url.hostname,
            port: url.port ? Number(url.port) : null,
            user,
            database,
            sslMode: (url.searchParams.get('sslmode') ?? 'prefer') as ProfileFields['sslMode'],
            auth: { kind: 'saved' },
          },
          password,
        }
      }
      case 'plugin:dialog|open':
        return '/Users/me/data/app.sqlite'
      case 'list_databases':
        return ['quicksilver_dev', 'analytics', 'staging']
      case 'list_schemas':
        return ['public', 'sales']
      case 'list_objects':
        return args.schema === 'sales'
          ? [
              { name: 'orders', kind: 'table' },
              { name: 'recent_orders', kind: 'view' },
            ]
          : []
      case 'list_columns':
        return args.table === 'orders'
          ? [
              { name: 'id', dbType: 'bigint', nullable: false, default: null, primaryKeyPosition: 1 },
              { name: 'total', dbType: 'numeric', nullable: true, default: null, primaryKeyPosition: null },
            ]
          : []
      case 'plan_create':
      case 'create_object':
        return fakeCreate(args.object as CreateObject)
      case 'create_sqlite_file':
        return null
      case 'sample_database':
        return '/data/sample/shop.db'
      case 'mcp_status':
        return { ...mcp }
      case 'mcp_set_enabled':
        mcp.enabled = args.enabled as boolean
        mcp.running = mcp.enabled
        return { ...mcp }
      case 'mcp_new_token':
        mcp.token = 'qs-new'
        return { ...mcp }
      case 'mcp_set_rules':
        mcp.rules = args.rules as typeof mcp.rules
        return { ...mcp }
      case 'agent_forget':
        mcp.clients = mcp.clients.filter((c) => c.id !== args.id)
        return { ...mcp }
      case 'delete_profile': {
        const at = profiles.findIndex((p) => p.id === args.id)
        if (at >= 0) profiles.splice(at, 1)
        queries = queries.filter((q) => q.profileId !== args.id)
        history.splice(0, history.length, ...history.filter((h) => h.profileId !== args.id))
        return null
      }
      case 'profile_usage':
        return {
          favourites: queries.filter((q) => q.profileId === args.id).length,
          history: history.filter((h) => h.profileId === args.id).length,
        }
      case 'open_link':
        return null
      case 'column_values':
        return args.column === 'status' ? ['paid', 'refunded'] : []
      case 'agent_answer':
        return null
      case 'statement_at': {
        // Statements end at `;`: the one the cursor is in, trimmed.
        const script = args.script as string
        const cursor = args.cursor as number
        let start = script.lastIndexOf(';', cursor - 1) + 1
        let end = script.indexOf(';', cursor)
        if (end < 0) end = script.length
        while (start < end && /\s/.test(script[start] as string)) start++
        while (end > start && /\s/.test(script[end - 1] as string)) end--
        return start === end ? null : { start, end }
      }
      case 'run': {
        const send = sendTo(args.onEvent)
        const script = args.script as string
        const cap = args.rowCap as number | null
        const runId = nextId++
        if (dead.has(args.session as number)) throw { kind: 'closed' }
        if (!/\b(create|drop|alter)\b/i.test(script) || args.confirmed) {
          history.push({
            id: history.length + 1,
            profileId: (args.profileId as string | null) ?? null,
            database: (args.database as string | null) ?? null,
            sql: script,
            startedMs: Date.now(),
            elapsedMs: 2,
            rows: 1,
            error: /error/i.test(script) ? 'column "error" does not exist' : null,
            runs: 1,
            source: null,
          })
        }
        // A read-write connection asks before a schema change.
        if (/\b(create|drop|alter)\b/i.test(script) && !args.confirmed) {
          throw {
            kind: 'confirmationNeeded',
            message: '1 statement may change the schema; run it anyway?',
            statements: [script.trim()],
          }
        }
        setTimeout(() => {
          send({ event: 'statementStarted', index: 0, span: { start: 0, end: script.length } })
          if (/error/i.test(script)) {
            send({
              event: 'failed',
              index: 0,
              error: {
                kind: 'query',
                message: 'column "error" does not exist',
                code: '42703',
                position: script.toLowerCase().indexOf('error') + 1,
                detail: null,
              },
            })
            return
          }
          const resultId = nextId++
          const many = /many/i.test(script)
          const rows = many
            ? Array.from({ length: cap ?? 250_000 }, (_, i) => [String(i + 1), `row ${i + 1}`])
            : PEOPLE.rows
          results.set(resultId, { columns: PEOPLE.columns, rows, order: rows.map((_, i) => i), script })
          send({ event: 'resultStarted', index: 0, resultId, columns: PEOPLE.columns })
          send({
            event: 'statementFinished',
            index: 0,
            resultId,
            outcome: {
              rowsReturned: rows.length,
              rowsAffected: null,
              capped: many && cap !== null,
              elapsedMs: 3,
            },
          })
          send({ event: 'finished', elapsedMs: 4 })
        }, 0)
        return runId
      }
      case 'chats':
        return [...keptChats.values()]
          .sort((a, b) => b.updatedMs - a.updatedMs)
          .map(({ id, agent, title, updatedMs }) => ({ id, agent, title, updatedMs }))
      case 'chat':
        return keptChats.get(args.id as string) ?? null
      case 'save_chat': {
        const c = args.chat as ChatRecord
        keptChats.set(c.id, { ...c, updatedMs: nextId++ })
        return null
      }
      case 'delete_chat':
        keptChats.delete(args.id as string)
        return null
      case 'links':
        return links
      case 'save_link': {
        const link: Link = { id: nextId++, from: args.from as LinkEnd, to: args.to as LinkEnd, createdMs: 1 }
        links = [...links, link]
        return link
      }
      case 'delete_link':
        links = links.filter((l) => l.id !== args.id)
        return null
      case 'notes':
        return notes.filter((n) => args.profileId == null || n.profileId === args.profileId)
      case 'save_note': {
        const f = args.fields as NoteFields
        if (f.text.trim() === '') throw { kind: 'config', message: 'a note needs some text' }
        const old = notes.find((n) => n.id === f.id)
        const note: Note = {
          id: old?.id ?? nextId++,
          profileId: f.profileId,
          database: f.database,
          subject: f.subject?.trim() || null,
          text: f.text.trim(),
          source: old?.source ?? null,
          kept: true,
          createdMs: old?.createdMs ?? 1,
          updatedMs: 2,
        }
        notes = [...notes.filter((n) => n.id !== note.id), note]
        return note
      }
      case 'keep_note':
        notes = notes.map((n) => (n.id === args.id ? { ...n, kept: true } : n))
        return null
      case 'delete_note':
        notes = notes.filter((n) => n.id !== args.id)
        return null
      case 'chat_agents':
        return chatAgents
      case 'chat_start': {
        const id = nextId++
        chats.set(id, { send: sendTo<ChatEvent>(args.onEvent), started: false })
        return id
      }
      case 'chat_send': {
        const chat = chats.get(args.id as number)
        if (!chat) throw { kind: 'config', message: 'this chat has ended; start a new one' }
        const text = args.text as string
        setTimeout(() => {
          if (!chat.started) {
            chat.started = true
            chat.send({ event: 'started', session: 'session-1', model: 'claude-sonnet' })
          }
          if (/fail/i.test(text)) {
            chat.send({ event: 'turnFinished', error: 'the agent could not answer' })
            return
          }
          chat.send({ event: 'thinking', text: 'The user wants customers.' })
          chat.send({ event: 'text', text: 'Let me count them.' })
          chat.send({ event: 'toolStarted', id: 't1', name: 'run_query' })
          chat.send({
            event: 'toolInput',
            id: 't1',
            input: JSON.stringify({ connection: 'prod-pg', sql: 'select count(*) from customers' }),
          })
          chat.send({
            event: 'toolFinished',
            id: 't1',
            ok: true,
            output: JSON.stringify({ total_rows: 3, rows: [] }),
          })
          chat.send({
            event: 'text',
            text: '\n\nThere are **3** customers:\n\n| name | city |\n| --- | --- |\n| Ada | London |\n| Grace | New York |\n\n```sql\nselect name, city from customers\n```',
          })
          chat.send({ event: 'turnFinished', error: null })
        }, 0)
        return null
      }
      case 'chat_interrupt':
        return null
      case 'chat_close':
        chats.delete(args.id as number)
        return null
      case 'open_linked': {
        const sources = args.sources as { profileId: string; database: string | null; alias: string }[]
        const missing = sources.find((l) => !profiles.some((p) => p.id === l.profileId))
        if (missing) throw { kind: 'config', message: `no saved connection for ${missing.alias}` }
        const id = nextId++
        linked.set(
          id,
          sources.map((l) => l.alias),
        )
        return {
          id,
          sources: sources.map((l) => ({
            alias: l.alias,
            engine: profiles.find((p) => p.id === l.profileId)?.engine ?? 'postgres',
            database: l.database,
          })),
        }
      }
      case 'close_linked':
        linked.delete(args.id as number)
        return null
      case 'explain_linked': {
        const aliases = linked.get(args.id as number) ?? []
        return {
          plan: 'HashJoinExec: mode=CollectLeft\n  StreamingTableExec\n  StreamingTableExec',
          sources: aliases.map((alias, i) => ({
            alias,
            rows: 0,
            statements: i === 0 ? ['SELECT "id", "name" FROM "public"."people"'] : [],
          })),
        }
      }
      case 'run_linked': {
        const send = sendTo(args.onEvent)
        const aliases = linked.get(args.id as number)
        if (!aliases)
          throw { kind: 'config', message: "the linked query's sources are closed; open them again" }
        const sql = args.sql as string
        history.push({
          id: history.length + 1,
          profileId: null,
          database: null,
          sql,
          startedMs: Date.now(),
          elapsedMs: 2,
          rows: 1,
          error: null,
          runs: 1,
          source: null,
        })
        const runId = nextId++
        setTimeout(() => {
          send({ event: 'statementStarted', index: 0, span: { start: 0, end: sql.length } })
          const resultId = nextId++
          results.set(resultId, {
            columns: PEOPLE.columns,
            rows: PEOPLE.rows,
            order: PEOPLE.rows.map((_, i) => i),
            script: sql,
          })
          send({ event: 'resultStarted', index: 0, resultId, columns: PEOPLE.columns })
          send({
            event: 'statementFinished',
            index: 0,
            resultId,
            outcome: { rowsReturned: PEOPLE.rows.length, rowsAffected: null, capped: false, elapsedMs: 3 },
          })
          send({
            event: 'sourcesRead',
            sources: aliases.map((alias, i) => ({
              alias,
              rows: i === 0 ? 1204 : 48,
              statements: [`SELECT "id" FROM "public"."${alias}_table"`],
            })),
          })
          send({ event: 'finished', elapsedMs: 4 })
        }, 0)
        return runId
      }
      case 'result_info': {
        const r = results.get(args.result as number)
        return { columns: r?.columns ?? [], rows: r?.rows.length ?? 0, bytes: 0, spilledBytes: 0 }
      }
      case 'fetch_page': {
        const r = results.get(args.result as number)
        if (!r) throw { kind: 'config', message: 'no result' }
        const offset = args.offset as number
        const order = r.order.slice(offset, offset + (args.count as number))
        const picked = order.map((i) => r.rows[i] as (string | null)[])
        return encodePage(offset, picked, r.columns.length, order)
      }
      case 'sort_result': {
        const r = results.get(args.result as number)
        if (!r) return null
        const column = args.column as number | null
        const sign = args.direction === 'descending' ? -1 : 1
        r.order = r.rows.map((_, i) => i)
        if (column !== null) {
          r.order.sort((a, b) => {
            const [x, y] = [r.rows[a]?.[column], r.rows[b]?.[column]]
            if (x == null) return 1
            if (y == null) return -1
            return sign * (Number(x) - Number(y) || x.localeCompare(y))
          })
        }
        return null
      }
      case 'copy_rows': {
        const r = results.get(args.result as number)
        const columns = args.columns as number[]
        const format = args.format as { kind: string; header?: boolean }
        const offset = args.offset as number
        const lines = (r?.order ?? [])
          .slice(offset, offset + (args.count as number))
          .map((i) => columns.map((c) => r?.rows[i]?.[c] ?? '').join('\t'))
        if (format.header) lines.unshift(columns.map((c) => r?.columns[c]?.name).join('\t'))
        return `${lines.join('\n')}\n`
      }
      case 'edit_target': {
        const r = results.get(args.result as number)
        return /computed/i.test(r?.script ?? '')
          ? {
              reason: 'a column is computed, not read from a table',
              schema: null,
              table: null,
              byPrimaryKey: false,
              key: [],
            }
          : { reason: null, schema: 'public', table: 'people', byPrimaryKey: true, key: [0] }
      }
      case 'preview_edits':
      case 'apply_edits':
        return (args.edits as { kind: string; row?: number }[]).map(
          (e) => `${e.kind.toUpperCase()} row ${e.row ?? 'new'}`,
        )
      case 'filter_query': {
        const filter = (args.filter as string).trim()
        if (filter.includes(';'))
          throw {
            kind: 'query',
            message: 'That filter cannot be used: exactly one statement is allowed',
            code: null,
            position: null,
            detail: null,
          }
        const name = `"${args.schema}"."${args.table}"`
        return filter === ''
          ? `SELECT * FROM ${name};\n`
          : /^order\s+by/i.test(filter)
            ? `SELECT * FROM ${name} ${filter};\n`
            : `SELECT * FROM ${name} WHERE ${filter};\n`
      }
      case 'explain':
        return {
          roots: [
            {
              label: 'Seq Scan on orders',
              cost: 35.5,
              rows: 1200,
              details: [{ name: 'Filter', value: '(id > 1)' }],
              children: [],
            },
          ],
          raw: '[{"Plan": {}}]',
        }
      case 'list_foreign_keys':
        return []
      case 'object_ddl':
        return `CREATE TABLE "${args.schema}"."${args.name}" (id int);\n`
      case 'disconnect':
      case 'close_result':
        return null
      default:
        throw new Error(`the fake backend has no ${cmd}`)
    }
  })

  return {
    calls,
    results,
    called: (cmd: string) => calls.filter((c) => c.cmd === cmd),
    /** Closes every open session from the server's side, as an idle timeout would. */
    dropSessions: () => {
      for (let id = 1; id < nextSession; id++) dead.add(id)
    },
  }
}

// --- Import from other clients (`import_sources`, `import_scan`, `import_connections`) --

/** What the fake `import_scan` finds in DBeaver: two importable connections, one that is not, and one with no driver yet. */
export const DBEAVER_CANDIDATES: ImportCandidate[] = [
  {
    key: 'General/pg-orders',
    name: 'Orders',
    project: 'Work/Client A',
    engine: 'postgres',
    summary: 'alice@db.example.com:5432/orders',
    hasPassword: true,
    alreadyImported: false,
    skipped: null,
    unsupported: false,
  },
  {
    key: 'General/lite',
    name: 'Local',
    project: null,
    engine: 'sqlite',
    summary: '/tmp/local.db',
    hasPassword: false,
    alreadyImported: false,
    skipped: null,
    unsupported: false,
  },
  {
    key: 'General/es',
    name: 'Search',
    project: null,
    engine: null,
    summary: 'elasticsearch (elastic_search_jdbc)',
    hasPassword: false,
    alreadyImported: false,
    skipped: 'elasticsearch connections are not supported',
    unsupported: false,
  },
  {
    key: 'General/mysql',
    name: 'Billing',
    project: null,
    engine: 'mysql',
    summary: 'bill@mysql.example.com:3306/billing',
    hasPassword: true,
    alreadyImported: false,
    skipped: 'MySQL is not supported yet',
    unsupported: true,
  },
]

const DBEAVER_FIELDS: Record<string, Partial<ProfileFields>> = {
  'General/pg-orders': {
    project: 'Work/Client A',
    host: 'db.example.com',
    port: 5432,
    user: 'alice',
    database: 'orders',
  },
  'General/lite': {
    engine: 'sqlite',
    host: null,
    port: null,
    user: null,
    database: null,
    path: '/tmp/local.db',
    auth: { kind: 'none' },
  },
}

/** Answers the import commands (DBeaver is the one client); imported profiles are added to `profiles`. */
function fakeDbeaver(
  cmd: string,
  args: Record<string, unknown>,
  profiles: Profile[],
  newId: () => string,
): { handled: boolean; value?: unknown } {
  const imported = (c: ImportCandidate) => profiles.some((p) => p.name === c.name)
  switch (cmd) {
    case 'import_sources':
      return { handled: true, value: [{ source: 'dbeaver', name: 'DBeaver', found: true }] }
    case 'import_scan':
      return {
        handled: true,
        value: {
          found: true,
          locations: ['/Users/test/Library/DBeaverData/workspace6'],
          candidates: DBEAVER_CANDIDATES.map((c) => ({ ...c, alreadyImported: imported(c) })),
          notes: [
            'Orders uses an SSH tunnel, which Quicksilver cannot import yet; it is imported without it',
          ],
        } satisfies ImportScan,
      }
    case 'import_connections': {
      const result: ImportResult = { imported: [], skipped: [] }
      for (const key of args.keys as string[]) {
        const c = DBEAVER_CANDIDATES.find((x) => x.key === key)
        if (!c) result.skipped.push({ name: key, reason: "it is no longer in DBeaver's files" })
        else if (c.skipped) result.skipped.push({ name: c.name, reason: c.skipped })
        else if (imported(c))
          result.skipped.push({ name: c.name, reason: 'a saved connection already points there' })
        else {
          const p = profile(newId(), c.name, DBEAVER_FIELDS[key])
          profiles.push(p)
          result.imported.push(p)
        }
      }
      return { handled: true, value: result }
    }
    default:
      return { handled: false }
  }
}
