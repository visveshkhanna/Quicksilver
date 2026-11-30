// The table designer: a workspace tab that describes a new table (columns,
// keys, indexes, foreign keys, checks) and shows the SQL Rust generates for
// it as it changes. Mod+S reviews and creates it.

import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { Icon } from '../../app/icons'
import { Kbd } from '../../app/Kbd'
import { Button, ColorDot } from '../../app/ui'
import * as ipc from '../../ipc/commands'
import type { ColumnDesign, ColumnInfo, ForeignKeyDesign, OnDelete, TableDesign } from '../../ipc/types'
import { engineInfo } from '../../lib/engines'
import { ensureSession, nodeKey, type Tab, useApp } from '../../state/app'
import { createError, editDesign, openCreated, planFor, reviewDesign } from '../../state/create'

const TYPES: Record<string, string[]> = {
  postgres: [
    'bigint generated always as identity',
    'bigint',
    'integer',
    'smallint',
    'numeric(10, 2)',
    'double precision',
    'boolean',
    'text',
    'varchar(255)',
    'uuid',
    'date',
    'timestamp',
    'timestamptz',
    'jsonb',
    'bytea',
  ],
  sqlite: ['integer', 'real', 'text', 'blob', 'numeric'],
  mysql: ['bigint', 'int', 'decimal(10, 2)', 'varchar(255)', 'text', 'boolean', 'date', 'datetime', 'json'],
}

const ON_DELETE: [OnDelete, string][] = [
  ['noAction', 'No action'],
  ['cascade', 'Cascade'],
  ['setNull', 'Set NULL'],
  ['restrict', 'Restrict'],
]

const INPUT = 'h-7 min-w-0 rounded border border-border bg-bg px-1.5 text-[12px]'

export function TableDesigner({ tab }: { tab: Tab }) {
  const designer = tab.designer
  const profile = useApp((s) => s.profiles.find((p) => p.id === designer?.profileId))
  const [sql, setSql] = useState<string[]>([])
  const [problem, setProblem] = useState<string | null>(null)
  const design = designer?.design

  // Rust writes the SQL; it is asked again a moment after each change.
  useEffect(() => {
    if (!designer || !design || designer.created) return
    let current = true
    const timer = setTimeout(() => {
      planFor(designer.profileId, designer.database, { kind: 'table', design }).then(
        (statements) => {
          if (!current) return
          setSql(statements)
          setProblem(null)
        },
        (err) => current && setProblem(createError(err)),
      )
    }, 200)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [designer, design])

  if (!designer || !design || !profile) return null
  const info = engineInfo(profile.engine)
  const change = (f: (d: TableDesign) => TableDesign) => editDesign(tab.id, f)
  const where = `${profile.name}${designer.database ? ` / ${designer.database}` : ''}`

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="@container flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <span className="flex shrink-0 items-center gap-1.5 text-muted">
          <ColorDot color={profile.color} />
          <span className="max-w-48 truncate @max-[640px]:hidden">{where}</span>
          <span aria-hidden>›</span>
        </span>
        {info.schemas && (
          <SchemaPicker
            profileId={designer.profileId}
            database={designer.database}
            value={design.schema}
            disabled={designer.created}
            onChange={(schema) => change((d) => ({ ...d, schema }))}
          />
        )}
        <input
          // biome-ignore lint/a11y/noAutofocus: naming the table is the first thing to do
          autoFocus
          aria-label="Table name"
          placeholder="table_name"
          value={design.name}
          disabled={designer.created}
          onChange={(e) => change((d) => ({ ...d, name: e.target.value }))}
          className="h-7 w-56 min-w-0 rounded border border-border bg-bg px-2 font-medium"
        />
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {designer.created ? (
            <>
              <span role="status" className="text-success">
                Created
              </span>
              <Button small kind="primary" onClick={() => void openCreated(tab.id)}>
                Open table
              </Button>
            </>
          ) : (
            <Button small kind="primary" onClick={reviewDesign} disabled={problem !== null}>
              Review and create{' '}
              <span className="@max-[520px]:hidden">
                <Kbd id="review-changes" />
              </span>
            </Button>
          )}
        </span>
      </div>
      <div className="flex min-h-0 flex-1">
        <fieldset
          disabled={designer.created}
          className="m-0 min-h-0 min-w-0 flex-1 overflow-auto border-0 p-0"
          aria-label="Design"
        >
          <Columns design={design} engine={profile.engine} change={change} />
          <Indexes design={design} change={change} />
          <ForeignKeys
            design={design}
            profileId={designer.profileId}
            database={designer.database}
            change={change}
          />
          <Checks design={design} change={change} />
        </fieldset>
        <aside
          aria-label="SQL preview"
          className="flex w-[38%] max-w-[560px] min-w-[260px] shrink-0 flex-col border-l border-border bg-panel"
        >
          <h3 className="m-0 flex items-center gap-2 border-b border-border px-3 py-2 text-[11px] font-semibold tracking-wide text-muted uppercase">
            SQL
            <span className="font-normal normal-case tracking-normal">
              {info.transactionalDdl ? 'runs in one transaction' : 'each statement commits as it runs'}
            </span>
          </h3>
          {problem && (
            <p
              role="status"
              className="m-2 rounded border border-warning/40 bg-warning/10 px-2 py-1.5 text-[12px]"
            >
              {problem}
            </p>
          )}
          <pre
            className={`m-0 min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap select-text ${problem ? 'opacity-50' : ''}`}
          >
            {sql.map((s) => `${s};`).join('\n\n')}
          </pre>
          {!info.transactionalDdl && (
            <p className="m-0 border-t border-border px-3 py-2 text-[11px] text-muted">
              {info.name} cannot undo schema changes, so if a later statement fails, the earlier ones stay.
            </p>
          )}
        </aside>
      </div>
    </div>
  )
}

function SchemaPicker({
  profileId,
  database,
  value,
  disabled,
  onChange,
}: {
  profileId: string
  database: string | null
  value: string | null
  disabled: boolean
  onChange: (schema: string) => void
}) {
  const loaded = useApp((s) => s.tree[nodeKey({ kind: 'database', profileId, database: database ?? '' })])
  const schemas = loaded?.status === 'ready' ? (loaded.schemas ?? []) : []
  const options = value && !schemas.includes(value) ? [value, ...schemas] : schemas
  return (
    <select
      aria-label="Schema"
      value={value ?? ''}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className="h-7 max-w-40 rounded border border-border bg-bg px-1"
    >
      {options.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
    </select>
  )
}

function Section({
  title,
  count,
  action,
  onAction,
  children,
}: {
  title: string
  count: number
  action: string
  onAction: () => void
  children: ReactNode
}) {
  return (
    <section aria-label={title} className="border-b border-border px-3 py-3">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="m-0 text-[11px] font-semibold tracking-wide text-muted uppercase">
          {title} <span className="font-normal">{count}</span>
        </h3>
        <button
          type="button"
          onClick={onAction}
          className="ml-auto rounded px-1.5 py-0.5 text-[12px] text-accent hover:bg-accent/10"
        >
          + {action}
        </button>
      </div>
      {children}
    </section>
  )
}

function Remove({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid size-7 shrink-0 place-items-center rounded text-muted hover:bg-danger/10 hover:text-danger"
    >
      <Icon name="close" className="size-3" />
    </button>
  )
}

function Columns({
  design,
  engine,
  change,
}: {
  design: TableDesign
  engine: string
  change: (f: (d: TableDesign) => TableDesign) => void
}) {
  const types = TYPES[engine] ?? TYPES.postgres ?? []
  // The row just added, whose name field takes focus as it is drawn.
  const [added, setAdded] = useState<number | null>(null)
  const set = (i: number, patch: Partial<ColumnDesign>) =>
    change((d) => ({ ...d, columns: d.columns.map((c, j) => (j === i ? { ...c, ...patch } : c)) }))
  const add = () => {
    change((d) => ({
      ...d,
      columns: [
        ...d.columns,
        {
          name: '',
          dataType: types.includes('text') ? 'text' : (types[0] ?? 'text'),
          nullable: true,
          default: null,
          primaryKey: false,
        },
      ],
    }))
    setAdded(design.columns.length)
  }
  const remove = (i: number) => {
    const name = design.columns[i]?.name
    change((d) => ({
      ...d,
      columns: d.columns.filter((_, j) => j !== i),
      // Indexes and keys lose the column too.
      indexes: d.indexes
        .map((x) => ({ ...x, columns: x.columns.filter((c) => c !== name) }))
        .filter((x) => x.columns.length > 0),
      foreignKeys: d.foreignKeys.filter((f) => !f.columns.includes(name ?? '')),
    }))
  }
  const move = (i: number, by: number) =>
    change((d) => {
      const columns = [...d.columns]
      const [c] = columns.splice(i, 1)
      if (!c) return d
      columns.splice(Math.max(0, Math.min(columns.length, i + by)), 0, c)
      return { ...d, columns }
    })
  return (
    <Section title="Columns" count={design.columns.length} action="Add column" onAction={add}>
      <datalist id="column-types">
        {types.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <div className="grid grid-cols-[minmax(110px,1.2fr)_minmax(150px,1.5fr)_auto_auto_minmax(90px,1fr)_auto] items-center gap-x-2 gap-y-1 text-[12px]">
        <span className="text-[11px] text-muted">Name</span>
        <span className="text-[11px] text-muted">Type</span>
        <span className="text-center text-[11px] text-muted" title="Not null">
          Not null
        </span>
        <span className="text-center text-[11px] text-muted" title="Part of the primary key">
          Key
        </span>
        <span className="text-[11px] text-muted">Default</span>
        <span />
        {design.columns.map((c, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional while being named
          <div key={i} className="contents">
            <input
              // biome-ignore lint/a11y/noAutofocus: a column just added is named next
              autoFocus={i === added}
              aria-label={`Column ${i + 1} name`}
              value={c.name}
              placeholder="column_name"
              onChange={(e) => set(i, { name: e.target.value })}
              onKeyDown={(e) => {
                if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                  e.preventDefault()
                  move(i, e.key === 'ArrowUp' ? -1 : 1)
                }
              }}
              title="Alt+Up and Alt+Down move the column"
              className={`${INPUT} w-full font-mono`}
            />
            <input
              aria-label={`Column ${i + 1} type`}
              list="column-types"
              value={c.dataType}
              onChange={(e) => set(i, { dataType: e.target.value })}
              className={`${INPUT} w-full font-mono`}
            />
            <input
              type="checkbox"
              aria-label={`Column ${i + 1} not null`}
              checked={!c.nullable || c.primaryKey}
              disabled={c.primaryKey}
              onChange={(e) => set(i, { nullable: !e.target.checked })}
              className="justify-self-center"
            />
            <input
              type="checkbox"
              aria-label={`Column ${i + 1} in the primary key`}
              checked={c.primaryKey}
              onChange={(e) => set(i, { primaryKey: e.target.checked })}
              className="justify-self-center"
            />
            <input
              aria-label={`Column ${i + 1} default`}
              value={c.default ?? ''}
              placeholder="none"
              onChange={(e) => set(i, { default: e.target.value === '' ? null : e.target.value })}
              className={`${INPUT} w-full font-mono`}
            />
            <Remove label={`Remove column ${c.name || i + 1}`} onClick={() => remove(i)} />
          </div>
        ))}
      </div>
    </Section>
  )
}

/** Toggle chips, one per column, for picking an ordered list of columns. */
function ColumnChips({
  columns,
  picked,
  onChange,
  label,
}: {
  columns: string[]
  picked: string[]
  onChange: (picked: string[]) => void
  label: string
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0" aria-label={label}>
      {columns.map((c) => {
        const at = picked.indexOf(c)
        return (
          <button
            key={c}
            type="button"
            aria-pressed={at >= 0}
            onClick={() => onChange(at >= 0 ? picked.filter((p) => p !== c) : [...picked, c])}
            className={`rounded border px-1.5 py-0.5 font-mono text-[11px] ${at >= 0 ? 'border-accent bg-accent/15 text-fg' : 'border-border text-muted hover:text-fg'}`}
          >
            {at >= 0 && picked.length > 1 && <span className="mr-1 font-sans text-accent">{at + 1}</span>}
            {c}
          </button>
        )
      })}
    </fieldset>
  )
}

function named(design: TableDesign): string[] {
  return design.columns.map((c) => c.name).filter((n) => n.trim() !== '')
}

function Indexes({
  design,
  change,
}: {
  design: TableDesign
  change: (f: (d: TableDesign) => TableDesign) => void
}) {
  const columns = named(design)
  return (
    <Section
      title="Indexes"
      count={design.indexes.length}
      action="Add index"
      onAction={() =>
        change((d) => ({ ...d, indexes: [...d.indexes, { name: null, columns: [], unique: false }] }))
      }
    >
      {design.indexes.length === 0 && (
        <p className="m-0 text-[12px] text-muted">No indexes besides the primary key.</p>
      )}
      <div className="flex flex-col gap-2">
        {design.indexes.map((index, i) => {
          const set = (patch: Partial<typeof index>) =>
            change((d) => ({ ...d, indexes: d.indexes.map((x, j) => (j === i ? { ...x, ...patch } : x)) }))
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: indexes are positional while being made
            <div key={i} className="flex items-start gap-2 rounded border border-border/70 p-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <ColumnChips
                  label={`Index ${i + 1} columns`}
                  columns={columns}
                  picked={index.columns}
                  onChange={(picked) => set({ columns: picked })}
                />
                <div className="flex items-center gap-2 text-[12px]">
                  <label className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={index.unique}
                      onChange={(e) => set({ unique: e.target.checked })}
                    />
                    Unique
                  </label>
                  <input
                    aria-label={`Index ${i + 1} name`}
                    value={index.name ?? ''}
                    placeholder={
                      index.columns.length > 0
                        ? `${design.name || 'table'}_${index.columns.join('_')}_${index.unique ? 'key' : 'idx'}`
                        : 'name (optional)'
                    }
                    onChange={(e) => set({ name: e.target.value || null })}
                    className={`${INPUT} w-full max-w-72 font-mono`}
                  />
                </div>
              </div>
              <Remove
                label={`Remove index ${i + 1}`}
                onClick={() => change((d) => ({ ...d, indexes: d.indexes.filter((_, j) => j !== i) }))}
              />
            </div>
          )
        })}
      </div>
    </Section>
  )
}

type Table = { schema: string; name: string }

/** Tables in the database, from the navigator and the catalog cache. */
function useTables(profileId: string, database: string | null): Table[] {
  const tree = useApp((s) => s.tree)
  const catalog = useApp((s) => s.catalog)
  return useMemo(() => {
    const seen = new Map<string, Table>()
    for (const e of catalog) {
      if (e.profileId === profileId && e.database === database && e.schema && e.name && e.kind === 'table') {
        seen.set(`${e.schema}.${e.name}`, { schema: e.schema, name: e.name })
      }
    }
    const prefix = `${nodeKey({ kind: 'database', profileId, database: database ?? '' })}/s:`
    for (const [key, loaded] of Object.entries(tree)) {
      if (!key.startsWith(prefix) || key.slice(prefix.length).includes('/') || loaded.status !== 'ready')
        continue
      const schema = key.slice(prefix.length)
      for (const o of loaded.objects ?? []) {
        if (o.kind === 'table') seen.set(`${schema}.${o.name}`, { schema, name: o.name })
      }
    }
    return [...seen.values()].sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`))
  }, [tree, catalog, profileId, database])
}

/** A table's columns, read once it is picked. */
function useColumnsOf(profileId: string, database: string | null, table: Table | null): ColumnInfo[] {
  const [columns, setColumns] = useState<ColumnInfo[]>([])
  useEffect(() => {
    if (!table) {
      setColumns([])
      return
    }
    let current = true
    ensureSession(profileId, database)
      .then((session) => ipc.listColumns(session.id, table.schema, table.name))
      .then(
        (found) => current && setColumns(found),
        () => current && setColumns([]),
      )
    return () => {
      current = false
    }
  }, [profileId, database, table])
  return columns
}

function ForeignKeys({
  design,
  profileId,
  database,
  change,
}: {
  design: TableDesign
  profileId: string
  database: string | null
  change: (f: (d: TableDesign) => TableDesign) => void
}) {
  const tables = useTables(profileId, database)
  const columns = named(design)
  const add = () =>
    change((d) => ({
      ...d,
      foreignKeys: [
        ...d.foreignKeys,
        { name: null, columns: [], refSchema: null, refTable: '', refColumns: [], onDelete: 'noAction' },
      ],
    }))
  return (
    <Section title="Foreign keys" count={design.foreignKeys.length} action="Add foreign key" onAction={add}>
      {design.foreignKeys.length === 0 && (
        <p className="m-0 text-[12px] text-muted">No references to other tables.</p>
      )}
      <div className="flex flex-col gap-2">
        {design.foreignKeys.map((fk, i) => (
          <ForeignKeyRow
            // biome-ignore lint/suspicious/noArrayIndexKey: keys are positional while being made
            key={i}
            index={i}
            fk={fk}
            columns={columns}
            tables={tables}
            profileId={profileId}
            database={database}
            change={change}
          />
        ))}
      </div>
    </Section>
  )
}

function ForeignKeyRow({
  index,
  fk,
  columns,
  tables,
  profileId,
  database,
  change,
}: {
  index: number
  fk: ForeignKeyDesign
  columns: string[]
  tables: Table[]
  profileId: string
  database: string | null
  change: (f: (d: TableDesign) => TableDesign) => void
}) {
  const picked = useMemo(
    () => (fk.refTable ? { schema: fk.refSchema ?? '', name: fk.refTable } : null),
    [fk.refSchema, fk.refTable],
  )
  const refColumns = useColumnsOf(profileId, database, picked)
  const set = (patch: Partial<ForeignKeyDesign>) =>
    change((d) => ({
      ...d,
      foreignKeys: d.foreignKeys.map((x, j) => (j === index ? { ...x, ...patch } : x)),
    }))
  // Point at the referred table's primary key unless a column was picked.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the referred columns arrive
  useEffect(() => {
    if (fk.refColumns.length > 0 || refColumns.length === 0) return
    const key = refColumns.find((c) => c.primaryKeyPosition !== null) ?? refColumns[0]
    if (key) set({ refColumns: [key.name] })
  }, [refColumns])
  const local = fk.columns[0] ?? ''
  return (
    <div className="flex flex-wrap items-center gap-2 rounded border border-border/70 p-2 text-[12px]">
      <select
        aria-label={`Foreign key ${index + 1} column`}
        value={local}
        onChange={(e) => set({ columns: e.target.value ? [e.target.value] : [] })}
        className={`${INPUT} w-auto max-w-44 min-w-24 font-mono`}
      >
        <option value="">column…</option>
        {columns.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      <span className="text-muted">→</span>
      <select
        aria-label={`Foreign key ${index + 1} table`}
        value={picked ? `${picked.schema}.${picked.name}` : ''}
        onChange={(e) => {
          const t = tables.find((x) => `${x.schema}.${x.name}` === e.target.value)
          set({ refSchema: t?.schema ?? null, refTable: t?.name ?? '', refColumns: [] })
        }}
        className={`${INPUT} w-auto max-w-60 min-w-28 font-mono`}
      >
        <option value="">table…</option>
        {tables.map((t) => (
          <option key={`${t.schema}.${t.name}`} value={`${t.schema}.${t.name}`}>
            {t.schema}.{t.name}
          </option>
        ))}
      </select>
      <select
        aria-label={`Foreign key ${index + 1} referred column`}
        value={fk.refColumns[0] ?? ''}
        disabled={refColumns.length === 0}
        onChange={(e) => set({ refColumns: e.target.value ? [e.target.value] : [] })}
        className={`${INPUT} w-auto max-w-44 min-w-24 font-mono`}
      >
        {refColumns.length === 0 && <option value="">column…</option>}
        {refColumns.map((c) => (
          <option key={c.name} value={c.name}>
            {c.name}
          </option>
        ))}
      </select>
      <label className="ml-1 flex shrink-0 items-center gap-1 whitespace-nowrap text-muted">
        on delete
        <select
          aria-label={`Foreign key ${index + 1} on delete`}
          value={fk.onDelete}
          onChange={(e) => set({ onDelete: e.target.value as OnDelete })}
          className={`${INPUT} w-auto`}
        >
          {ON_DELETE.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <span className="ml-auto" />
      <Remove
        label={`Remove foreign key ${index + 1}`}
        onClick={() => change((d) => ({ ...d, foreignKeys: d.foreignKeys.filter((_, j) => j !== index) }))}
      />
    </div>
  )
}

function Checks({
  design,
  change,
}: {
  design: TableDesign
  change: (f: (d: TableDesign) => TableDesign) => void
}) {
  // The check just added, whose condition takes focus as it is drawn.
  const [added, setAdded] = useState<number | null>(null)
  return (
    <Section
      title="Checks"
      count={design.checks.length}
      action="Add check"
      onAction={() => {
        setAdded(design.checks.length)
        change((d) => ({ ...d, checks: [...d.checks, { name: null, expression: '' }] }))
      }}
    >
      {design.checks.length === 0 && <p className="m-0 text-[12px] text-muted">No checks.</p>}
      <div className="flex flex-col gap-1">
        {design.checks.map((check, i) => {
          const set = (patch: Partial<typeof check>) =>
            change((d) => ({ ...d, checks: d.checks.map((x, j) => (j === i ? { ...x, ...patch } : x)) }))
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: checks are positional while being made
            <div key={i} className="flex items-center gap-2">
              <input
                // biome-ignore lint/a11y/noAutofocus: a check just added is written next
                autoFocus={i === added}
                aria-label={`Check ${i + 1} condition`}
                value={check.expression}
                placeholder="price >= 0"
                onChange={(e) => set({ expression: e.target.value })}
                className={`${INPUT} flex-1 font-mono`}
              />
              <input
                aria-label={`Check ${i + 1} name`}
                value={check.name ?? ''}
                placeholder="name (optional)"
                onChange={(e) => set({ name: e.target.value || null })}
                className={`${INPUT} w-44 font-mono`}
              />
              <Remove
                label={`Remove check ${i + 1}`}
                onClick={() => change((d) => ({ ...d, checks: d.checks.filter((_, j) => j !== i) }))}
              />
            </div>
          )
        })}
      </div>
    </Section>
  )
}
