// Schema-aware completion for the SQL editor: tables from the catalog cache,
// columns of the tables a statement reads (through their aliases), whole
// `JOIN … ON` conditions from foreign keys, and conditions: operators for a
// column's type, then values that fit it (see conditions.ts).

import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import type { ColumnInfo, ForeignKey } from '../../ipc/types'
import {
  type ColumnRef,
  categoryOf,
  conditionAt,
  NEXT_OPTIONS,
  operatorOptions,
  ownValueOptions,
  suggestsOwnValues,
  valueOptions,
} from './conditions'
import { keywordOptions } from './keywords'
import { ident, refName, statementTokens, type TableRef, wantAt } from './sqlContext'

/**
 * A table completion knows. In a linked query, `catalog` is the source it is
 * read from, and the table is written `catalog.schema.name`.
 */
export type SchemaTable = { catalog?: string; schema: string; name: string; kind: string }

/** What completion knows about the tab's database. */
export type SchemaSource = {
  /** The schema unqualified names resolve to (`public`, `main`). */
  defaultSchema: string
  /** The SQL dialect: `postgres`, `sqlite`, … */
  dialect: string
  /** Tables, views and the like, known without asking the server. */
  tables(): SchemaTable[]
  /** The columns of a table; may ask the server. */
  columns(schema: string, table: string, catalog?: string): Promise<ColumnInfo[]>
  /** The foreign keys starting or ending in a schema; may ask the server. */
  foreignKeys(schema: string, catalog?: string): Promise<ForeignKey[]>
  /** A column's most frequent values, as text; asks the server once. */
  values(schema: string, table: string, column: string, catalog?: string): Promise<string[]>
  /** In a linked query, the saved links between its sources' columns. */
  links?(): { a: LinkSide; b: LinkSide }[]
}

/** One side of a saved link, by the source's alias. */
export type LinkSide = { catalog: string; schema: string; table: string; column: string }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The catalog table a reference names, preferring the default schema. */
function resolve(source: SchemaSource, ref: TableRef): SchemaTable | null {
  const tables = source.tables()
  const named = tables.filter(
    (t) =>
      same(t.name, ref.name) &&
      (ref.schema === null || same(t.schema, ref.schema)) &&
      (ref.catalog === null || same(t.catalog ?? '', ref.catalog)),
  )
  return named.find((t) => t.schema === source.defaultSchema) ?? named[0] ?? null
}

function columnOption(column: ColumnInfo, detail: string, boost = 0): Completion {
  return {
    label: column.name,
    apply: ident(column.name),
    type: column.primaryKeyPosition !== null ? 'constant' : 'property',
    detail: `${column.dbType}${detail ? ` · ${detail}` : ''}`,
    boost,
  }
}

function tableLabel(source: SchemaSource, table: SchemaTable): string {
  if (table.catalog !== undefined) {
    return `${ident(table.catalog)}.${ident(table.schema)}.${ident(table.name)}`
  }
  return table.schema === source.defaultSchema
    ? ident(table.name)
    : `${ident(table.schema)}.${ident(table.name)}`
}

function tableOptions(source: SchemaSource): Completion[] {
  return source.tables().map((t) => ({
    label: tableLabel(source, t),
    type: t.kind === 'view' || t.kind === 'materializedView' ? 'interface' : 'class',
    detail: t.kind === 'table' ? undefined : t.kind,
  }))
}

/**
 * After `path.` where the path is no table: `source.` lists the source's
 * schemas, `source.schema.` and `schema.` that schema's tables.
 */
function memberTables(source: SchemaSource, path: string[]): Completion[] {
  const tables = source.tables()
  const [first, second] = path
  if (path.length === 1 && first !== undefined) {
    const schemas = new Set(tables.filter((t) => same(t.catalog ?? '', first)).map((t) => t.schema))
    if (schemas.size > 0) {
      return [...schemas].map((name) => ({ label: ident(name), type: 'namespace', detail: 'schema' }))
    }
  }
  const [catalog, schema] = path.length >= 2 ? [first, second] : [null, first]
  return tables
    .filter(
      (t) =>
        schema !== undefined &&
        same(t.schema, schema) &&
        (catalog === null || catalog === undefined || same(t.catalog ?? '', catalog)),
    )
    .map((t) => ({ label: ident(t.name), type: 'class', detail: t.kind }))
}

/** `JOIN … ON` conditions linking `joined` to the other tables in scope. */
async function joinConditions(
  source: SchemaSource,
  joined: TableRef,
  scope: TableRef[],
): Promise<Completion[]> {
  const table = resolve(source, joined)
  if (!table) return []
  const keys = await source.foreignKeys(table.schema, table.catalog)
  const options: Completion[] = []
  for (const other of scope) {
    if (other.start === joined.start) continue
    const target = resolve(source, other)
    // Foreign keys never cross from one source to another.
    if (!target || target.catalog !== table.catalog) continue
    for (const key of keys) {
      const forward =
        same(key.table, table.name) && same(key.schema, table.schema) && same(key.refTable, target.name)
      const backward =
        same(key.refTable, table.name) && same(key.refSchema, table.schema) && same(key.table, target.name)
      if (!forward && !backward) continue
      const [from, to] = forward ? [joined, other] : [other, joined]
      const [fromColumns, toColumns] = [key.columns, key.refColumns]
      const label = fromColumns
        .map(
          (c, i) => `${ident(refName(from))}.${ident(c)} = ${ident(refName(to))}.${ident(toColumns[i] ?? c)}`,
        )
        .join(' AND ')
      options.push({ label, type: 'keyword', detail: key.name ?? 'foreign key', boost: 10 })
    }
  }
  // Saved links join tables of different sources.
  const at = (side: LinkSide, t: SchemaTable) =>
    t.catalog !== undefined &&
    same(side.catalog, t.catalog) &&
    same(side.schema, t.schema) &&
    same(side.table, t.name)
  for (const { a, b } of source.links?.() ?? []) {
    for (const other of scope) {
      if (other.start === joined.start) continue
      const target = resolve(source, other)
      if (!target) continue
      const [mine, theirs] =
        at(a, table) && at(b, target) ? [a, b] : at(b, table) && at(a, target) ? [b, a] : []
      if (!mine || !theirs) continue
      options.push({
        label: `${ident(refName(joined))}.${ident(mine.column)} = ${ident(refName(other))}.${ident(theirs.column)}`,
        type: 'keyword',
        detail: 'link',
        boost: 10,
      })
    }
  }
  return options
}

/** The column a condition names, with the table it is in. */
async function findColumn(
  source: SchemaSource,
  ref: ColumnRef,
  scope: TableRef[],
): Promise<{ table: SchemaTable; column: ColumnInfo } | null> {
  const candidates = ref.qualifier
    ? scope.filter(
        (r) => (r.alias && same(r.alias, ref.qualifier as string)) || same(r.name, ref.qualifier as string),
      )
    : scope
  for (const candidate of candidates) {
    const table = resolve(source, candidate)
    if (!table) continue
    const column = (await source.columns(table.schema, table.name, table.catalog)).find((c) =>
      same(c.name, ref.name),
    )
    if (column) return { table, column }
  }
  return null
}

/** Completion for conditions, or `null` when the cursor is not in one. */
async function completeCondition(
  source: SchemaSource,
  sql: string,
  pos: number,
  scope: TableRef[],
): Promise<CompletionResult | null> {
  const want = conditionAt(sql, pos)
  if (!want) return null
  if (want.kind === 'next') return { from: want.from, options: NEXT_OPTIONS, validFor: /^\w*$/ }
  const found = await findColumn(source, want.column, scope)
  if (!found) return null
  const category = categoryOf(found.column.dbType)
  if (want.kind === 'operator') {
    return {
      from: want.from,
      options: operatorOptions(category, source.dialect, found.column.nullable),
      validFor: /^\w*$/,
    }
  }
  const own =
    suggestsOwnValues(category) && !want.operator.endsWith('LIKE') && !want.operator.startsWith('IS')
      ? ownValueOptions(
          await source.values(found.table.schema, found.table.name, found.column.name, found.table.catalog),
          category,
        )
      : []
  const options = [...own, ...valueOptions(category, want.operator, source.dialect)]
  return options.length === 0 ? null : { from: want.from, options }
}

/**
 * Completions at `pos` in `sql` from `schema`: what CodeMirror asks for,
 * without CodeMirror, so the filter bar can ask with its own text.
 */
export async function completeSql(
  schema: SchemaSource,
  sql: string,
  pos: number,
  explicit: boolean,
): Promise<CompletionResult | null> {
  const { want, scope } = wantAt(sql, pos)
  if (want.kind === 'any') {
    const condition = await completeCondition(schema, sql, pos, scope)
    if (condition) return condition
  }
  const typed = pos > want.from
  // Only offer names unprompted once something is typed, or after a `.`.
  if (!explicit && !typed && want.kind !== 'member' && want.kind !== 'joinCondition') return null

  let options: Completion[] = []
  switch (want.kind) {
    case 'member': {
      const ref = scope.find(
        (r) => (r.alias && same(r.alias, want.qualifier)) || same(r.name, want.qualifier),
      )
      const table = ref ? resolve(schema, ref) : null
      if (table) {
        const columns = await schema.columns(table.schema, table.name, table.catalog)
        options = columns.map((c) => columnOption(c, ''))
      } else {
        options = memberTables(schema, want.path)
      }
      break
    }
    case 'table':
      options = tableOptions(schema)
      break
    case 'joinCondition':
      options = await joinConditions(schema, want.table, scope)
      break
    case 'any': {
      const lists = await Promise.all(
        scope.map(async (ref) => {
          const table = resolve(schema, ref)
          if (!table) return []
          const columns = await schema.columns(table.schema, table.name, table.catalog)
          return columns.map((c) => columnOption(c, scope.length > 1 ? refName(ref) : '', 2))
        }),
      )
      // Keywords that fit the clause: first in a statement or right after a
      // table, behind the columns elsewhere.
      const before = statementTokens(sql, pos).filter((t) => t.end <= want.from)
      const last = before[before.length - 1]
      const afterName =
        last !== undefined && last.kind !== 'punct' && !(last.kind === 'word' && CLAUSE_END.test(last.text))
      const keywords = keywordOptions(before, schema.dialect).map((k) => ({
        ...k,
        boost: (k.boost ?? 0) + (before.length === 0 || afterName ? 20 : -10),
      }))
      options = [...lists.flat(), ...keywords, ...tableOptions(schema).map((o) => ({ ...o, boost: -1 }))]
      break
    }
  }
  if (options.length === 0) return null
  return { from: want.from, options, validFor: /^[\w$"]*$/ }
}

/** Words after which a name comes, not a keyword. */
const CLAUSE_END =
  /^(select|where|and|or|not|on|by|set|from|join|having|into|update|values|distinct|as|in|is|like|ilike|between|case|when|then|else|with)$/i

/** What completion knows without a database: keywords only. */
const NO_SCHEMA: SchemaSource = {
  defaultSchema: '',
  dialect: 'standard',
  tables: () => [],
  columns: async () => [],
  foreignKeys: async () => [],
  values: async () => [],
}

/**
 * A CodeMirror completion source over `source()`. Without a database (a tab
 * with none chosen) it still completes keywords.
 */
export function schemaCompletion(source: () => SchemaSource | null) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const schema = source() ?? NO_SCHEMA
    return completeSql(schema, context.state.doc.toString(), context.pos, context.explicit)
  }
}

/**
 * Opens completion by itself where typing a name would not: after the space
 * that follows a column, an operator or a whole condition, and after `=`,
 * `<`, `>`, `(` and `,` in a condition.
 */
export function conditionTrigger(sql: string, head: number, inserted: string): boolean {
  return /^[ =<>(,]$/.test(inserted) && conditionAt(sql, head) !== null
}
