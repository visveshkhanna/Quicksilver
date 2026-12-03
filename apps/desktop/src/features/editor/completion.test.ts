import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { ColumnInfo, ForeignKey } from '../../ipc/types'
import { completeSql, type SchemaSource, schemaCompletion } from './completion'

const col = (name: string, pk: number | null = null): ColumnInfo => ({
  name,
  dbType: 'int4',
  nullable: pk === null,
  default: null,
  primaryKeyPosition: pk,
})

const typed = (name: string, dbType: string, nullable = true): ColumnInfo => ({
  name,
  dbType,
  nullable,
  default: null,
  primaryKeyPosition: null,
})

const source: SchemaSource = {
  defaultSchema: 'public',
  dialect: 'postgres',
  tables: () => [
    { schema: 'sales', name: 'orders', kind: 'table' },
    { schema: 'sales', name: 'accounts', kind: 'table' },
    { schema: 'public', name: 'notes', kind: 'view' },
    { schema: 'public', name: 'Order', kind: 'table' },
  ],
  columns: async (_schema, table) =>
    table === 'orders'
      ? [col('id', 1), col('account_id')]
      : table === 'accounts'
        ? [
            col('id', 1),
            col('name'),
            typed('status', 'varchar', false),
            typed('active', 'bool'),
            typed('created_at', 'timestamptz'),
            typed('balance', 'numeric'),
          ]
        : [],
  values: async (_schema, _table, column) =>
    column === 'status' ? ['active', "o'neil"] : column === 'balance' ? ['0', '12.5'] : [],
  foreignKeys: async (): Promise<ForeignKey[]> => [
    {
      name: 'orders_account_id_fkey',
      schema: 'sales',
      table: 'orders',
      columns: ['account_id'],
      refSchema: 'sales',
      refTable: 'accounts',
      refColumns: ['id'],
    },
  ],
}

async function complete(sql: string, explicit = false) {
  const pos = sql.indexOf('|')
  const state = EditorState.create({ doc: sql.slice(0, pos) + sql.slice(pos + 1) })
  const result = await schemaCompletion(() => source)(new CompletionContext(state, pos, explicit))
  return result ? { from: result.from, labels: result.options.map((o) => o.label) } : null
}

describe('schema completion', () => {
  it('lists columns after an alias', async () => {
    expect(await complete('select o.| from sales.orders o')).toEqual({
      from: 9,
      labels: ['id', 'account_id'],
    })
  })

  it('lists tables after FROM, qualified outside the default schema and quoted when needed', async () => {
    const result = await complete('select * from |', true)
    expect(result?.labels).toEqual(['sales.orders', 'sales.accounts', 'notes', '"Order"'])
  })

  it('lists a schema’s tables after its name', async () => {
    expect((await complete('select * from sales.|'))?.labels).toEqual(['orders', 'accounts'])
  })

  it('offers the whole JOIN condition from the foreign key, either way round', async () => {
    expect((await complete('select * from sales.orders o join sales.accounts a on |'))?.labels).toEqual([
      'o.account_id = a.id',
    ])
    expect((await complete('select * from sales.accounts a join sales.orders o on |'))?.labels).toEqual([
      'o.account_id = a.id',
    ])
  })

  it('offers columns in scope, then tables, once something is typed', async () => {
    expect(await complete('select | from sales.orders')).toBeNull()
    const result = await complete('select a| from sales.orders')
    expect(result?.labels.slice(0, 2)).toEqual(['id', 'account_id'])
    expect(result?.labels).toContain('sales.accounts')
  })
})

describe('condition completion', () => {
  const labels = async (sql: string) => (await complete(sql))?.labels ?? null

  it('offers the operators a column’s type allows, once a space follows it', async () => {
    expect(await labels('select * from sales.accounts where status|')).not.toContain('=')
    const text = await labels('select * from sales.accounts where status |')
    expect(text).toEqual(expect.arrayContaining(['=', "ILIKE '%…%'", "LIKE '…%'", 'IN (…)', 'IS NULL']))
    const number = await labels('select * from sales.accounts a where a.balance |')
    expect(number).toEqual(expect.arrayContaining(['>', '<=', 'BETWEEN … AND …']))
    expect(number).not.toContain("ILIKE '%…%'")
    expect(await labels('select * from sales.accounts where active and created_at |')).toEqual(
      expect.arrayContaining(['>=', '<', 'BETWEEN … AND …']),
    )
    expect(await labels('select * from sales.accounts where active |')).toEqual(
      expect.arrayContaining(['IS TRUE', 'IS FALSE']),
    )
  })

  it('offers values that fit: the column’s own, true and false, dates', async () => {
    expect(await labels('select * from sales.accounts where status = |')).toEqual(["'active'", "'o''neil'"])
    expect(await labels("select * from sales.accounts where status in ('active', |")).toEqual([
      "'active'",
      "'o''neil'",
    ])
    expect(await labels('select * from sales.accounts where balance >= |')).toEqual(['0', '12.5'])
    expect(await labels('select * from sales.accounts where active = |')).toEqual(['TRUE', 'FALSE'])
    expect(await labels('select * from sales.accounts where created_at >= |')).toContain(
      "now() - interval '7 days'",
    )
    expect(await labels('select * from sales.accounts where name is not |')).toEqual(['NULL'])
    expect(await labels('select * from sales.accounts where balance between 0 and |')).toEqual(['0', '12.5'])
  })

  it('offers what follows a whole condition', async () => {
    expect(await labels("select * from sales.accounts where status = 'active' |")).toEqual([
      'AND',
      'OR',
      'ORDER BY',
      'LIMIT',
    ])
  })
})

describe('keyword completion', () => {
  /** The best options for what is typed, as the editor ranks them. */
  async function best(sql: string, schema: SchemaSource | null = source) {
    const pos = sql.indexOf('|')
    const state = EditorState.create({ doc: sql.slice(0, pos) + sql.slice(pos + 1) })
    const result = await schemaCompletion(() => schema)(new CompletionContext(state, pos, false))
    const typed = sql.slice(result?.from ?? pos, pos).toLowerCase()
    return (result?.options ?? [])
      .filter((o) => o.label.toLowerCase().startsWith(typed))
      .sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0))
      .map((o) => o.label)
  }

  it('starts statements, with or without a database', async () => {
    expect((await best('sel|'))[0]).toBe('SELECT')
    expect((await best('select 1; up|'))[0]).toBe('UPDATE')
    expect((await best('del|', null))[0]).toBe('DELETE FROM')
    expect((await best('ins|', null))[0]).toBe('INSERT INTO')
  })

  it('offers the clauses that may follow, ahead of names', async () => {
    expect((await best('select id f|'))[0]).toBe('FROM')
    expect((await best('select * from sales.orders w|'))[0]).toBe('WHERE')
    expect(await best('select * from sales.orders o l|')).toEqual(
      expect.arrayContaining(['LEFT JOIN', 'LIMIT']),
    )
    expect((await best('update sales.orders s|'))[0]).toBe('SET')
    expect((await best('select * from sales.orders order by id d|'))[0]).toBe('DESC')
    expect((await best('select * from sales.orders group by id h|'))[0]).toBe('HAVING')
    expect((await best('insert into sales.orders (id) v|'))[0]).toBe('VALUES')
    expect((await best("select * from sales.accounts where status = 'x' a|"))[0]).toBe('AND')
  })

  it('keeps columns ahead of keywords where a name belongs', async () => {
    expect((await best('select * from sales.orders where a|'))[0]).toBe('account_id')
  })
})

describe('links', () => {
  it('offers a saved link as the condition joining two sources', async () => {
    const linked: SchemaSource = {
      defaultSchema: '\u0000',
      dialect: 'postgres',
      tables: () => [
        { catalog: 'prod', schema: 'public', name: 'users', kind: 'table' },
        { catalog: 'crm', schema: 'main', name: 'accounts', kind: 'table' },
      ],
      columns: async () => [],
      foreignKeys: async () => [],
      values: async () => [],
      links: () => [
        {
          a: { catalog: 'crm', schema: 'main', table: 'accounts', column: 'user_id' },
          b: { catalog: 'prod', schema: 'public', table: 'users', column: 'id' },
        },
      ],
    }
    const sql = 'select * from prod.public.users u join crm.main.accounts a on '
    const result = await completeSql(linked, sql, sql.length, true)
    expect(result?.options.map((o) => o.label)).toContain('a.user_id = u.id')
  })
})
