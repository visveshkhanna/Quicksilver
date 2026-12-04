// For a selected row: the rows its linked columns point at in other
// databases, each a click away in a new tab.

import { Icon } from '../../app/icons'
import * as ipc from '../../ipc/commands'
import type { LinkEnd } from '../../ipc/store'
import type { Column } from '../../ipc/types'
import { activeTab, errorText, openQuery, profileById, say, useApp } from '../../state/app'
import { useLinks } from '../../state/links'

type Hop = { column: string; value: string; to: LinkEnd }

/** Where a column's value leads, through the links of the row's table. */
function hops(columns: Column[], row: (string | null)[]): Hop[] {
  const tab = activeTab()
  const result = tab?.run?.results[tab.run.shown]
  const profile = profileById(tab?.profileId ?? null)
  const schema = result?.edit?.schema
  const table = result?.edit?.table
  if (!tab || tab.linked || !profile || !schema || !table) return []
  const database = tab.database ?? profile.database
  const here = (end: LinkEnd) =>
    end.profileId === profile.id &&
    (end.database ?? profileById(end.profileId)?.database ?? null) === database &&
    end.schema.toLowerCase() === schema.toLowerCase() &&
    end.table.toLowerCase() === table.toLowerCase()
  const out: Hop[] = []
  for (const link of useLinks.getState().links) {
    const [mine, other] = here(link.from) ? [link.from, link.to] : here(link.to) ? [link.to, link.from] : []
    if (!mine || !other) continue
    const index = columns.findIndex((c) => c.name.toLowerCase() === mine.column.toLowerCase())
    const value = row[index]
    if (index < 0 || value === null || value === undefined) continue
    out.push({ column: columns[index]?.name ?? mine.column, value, to: other })
  }
  return out
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

/** Opens the linked rows in a new tab, with a query built and checked in Rust. */
async function follow(hop: Hop) {
  const profile = profileById(hop.to.profileId)
  if (!profile) return
  // Quoted even when it looks like a number: Postgres reads '42' as the
  // column's own type, and SQLite applies the column's affinity, while a
  // bare 42 against a text column is an error in Postgres.
  const literal = `'${hop.value.replace(/'/g, "''")}'`
  try {
    const sql = await ipc.filterQuery(
      profile.engine,
      hop.to.schema,
      hop.to.table,
      `${quote(hop.to.column)} = ${literal}`,
    )
    await openQuery(
      { profileId: profile.id, database: hop.to.database },
      sql,
      true,
      `${hop.to.table} · ${hop.to.column} = ${hop.value}`,
    )
  } catch (err) {
    say(errorText(err), true)
  }
}

export function LinkedRows({ columns, row }: { columns: Column[]; row: (string | null)[] }) {
  // Read again when links or tabs change.
  useLinks((s) => s.links)
  useApp((s) => s.activeTabId)
  const found = hops(columns, row)
  if (found.length === 0) return null
  return (
    <section aria-label="Linked rows" className="border-t border-border p-3">
      <h3 className="m-0 mb-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase">Linked rows</h3>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {found.map((hop) => {
          const name = profileById(hop.to.profileId)?.name ?? '?'
          return (
            <li key={`${hop.column}\u0000${name}\u0000${hop.to.table}\u0000${hop.to.column}`}>
              <button
                type="button"
                onClick={() => void follow(hop)}
                title="Open these rows in a new tab"
                className="flex w-full items-center gap-2 rounded border border-border px-2 py-1 text-left text-[12px] hover:border-accent hover:bg-raised"
              >
                <Icon name="link" className="size-3 shrink-0 text-accent" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono">
                    {name} · {hop.to.schema}.{hop.to.table}
                  </span>
                  <span className="block truncate text-[11px] text-muted">
                    where {hop.to.column} = {hop.value}
                  </span>
                </span>
                <span className="text-muted">↗</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
