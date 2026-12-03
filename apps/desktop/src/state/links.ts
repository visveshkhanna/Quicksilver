// Links: columns of tables on different connections (or databases) that hold
// the same values. They are learned from the joins of linked queries, with
// the user's say, and come back as ready-made JOIN conditions.

import { create } from 'zustand'
import { statementTokens, type TableRef, tablesInScope } from '../features/editor/sqlContext'
import type { Link, LinkEnd } from '../ipc/store'
import * as saved from '../ipc/store'
import type { LinkedSource } from '../ipc/types'
import { errorText, profileById, say } from './app'

/** A join a linked query used that is not a link yet, on one of its tabs. */
export type LinkSuggestion = { from: LinkEnd; to: LinkEnd; text: string }

export type LinksState = {
  links: Link[]
  /** Joins worth remembering, by the tab whose run used them. */
  suggestions: Record<string, LinkSuggestion[]>
}

export const useLinks = create<LinksState>(() => ({ links: [], suggestions: {} }))
const get = useLinks.getState
const set = useLinks.setState

export function resetLinks() {
  set({ links: [], suggestions: {} }, true)
}

export async function loadLinks() {
  try {
    set({ links: await saved.links() })
  } catch (err) {
    say(`Could not read the links: ${errorText(err)}`, true)
  }
}

const sameEnd = (a: LinkEnd, b: LinkEnd) =>
  a.profileId === b.profileId &&
  (a.database ?? null) === (b.database ?? null) &&
  a.schema.toLowerCase() === b.schema.toLowerCase() &&
  a.table.toLowerCase() === b.table.toLowerCase() &&
  a.column.toLowerCase() === b.column.toLowerCase()

/** Whether a link joins these two columns, either way round. */
export function isLinked(links: Link[], a: LinkEnd, b: LinkEnd): boolean {
  return links.some(
    (l) => (sameEnd(l.from, a) && sameEnd(l.to, b)) || (sameEnd(l.from, b) && sameEnd(l.to, a)),
  )
}

/**
 * The equalities between columns of two different sources in `sql`
 * (`a.id = b.account_id`), as link ends. Only plain `alias.column` (or
 * `table.column`) on both sides count.
 */
export function crossSourceJoins(sql: string, sources: LinkedSource[]): { from: LinkEnd; to: LinkEnd }[] {
  const tokens = statementTokens(sql, sql.length)
  const scope = tablesInScope(tokens)
  const refFor = (name: string): TableRef | undefined =>
    scope.find((r) => (r.alias ?? r.name).toLowerCase() === name.toLowerCase())
  const endFor = (qualifier: string, column: string): LinkEnd | null => {
    const ref = refFor(qualifier)
    if (!ref?.catalog || !ref.schema) return null
    const source = sources.find((s) => s.alias === ref.catalog)
    if (!source) return null
    return {
      profileId: source.profileId,
      database: source.database,
      schema: ref.schema,
      table: ref.name,
      column,
    }
  }
  const out: { from: LinkEnd; to: LinkEnd }[] = []
  for (let i = 3; i + 3 < tokens.length; i++) {
    const t = tokens
    if (t[i]?.text !== '=' || t[i - 2]?.text !== '.' || t[i + 2]?.text !== '.') continue
    const left = endFor(t[i - 3]?.text ?? '', unquote(t[i - 1]?.text ?? ''))
    const right = endFor(t[i + 1]?.text ?? '', unquote(t[i + 3]?.text ?? ''))
    if (!left || !right) continue
    // Only across sources: within one, foreign keys say it already.
    if (left.profileId === right.profileId && (left.database ?? null) === (right.database ?? null)) continue
    if (out.some((o) => sameEnd(o.from, left) && sameEnd(o.to, right))) continue
    out.push({ from: left, to: right })
  }
  return out
}

function unquote(name: string): string {
  return name.startsWith('"') && name.endsWith('"') ? name.slice(1, -1).replace(/""/g, '"') : name
}

/** How an end reads, with the source's alias. */
export function endText(end: LinkEnd, sources: LinkedSource[] | null): string {
  const source = sources?.find(
    (s) => s.profileId === end.profileId && (s.database ?? null) === (end.database ?? null),
  )
  const owner = source?.alias ?? profileById(end.profileId)?.name ?? '?'
  return `${owner}.${end.schema}.${end.table}.${end.column}`
}

/** After a linked run: offers to remember the joins across sources it used that are not links yet. */
export function noticeJoins(tabId: string, sql: string, sources: LinkedSource[]) {
  const fresh = crossSourceJoins(sql, sources).filter((j) => !isLinked(get().links, j.from, j.to))
  set((s) => ({
    suggestions: {
      ...s.suggestions,
      [tabId]: fresh.map((j) => ({ ...j, text: `${endText(j.from, sources)} = ${endText(j.to, sources)}` })),
    },
  }))
}

export async function rememberJoin(tabId: string, suggestion: LinkSuggestion) {
  try {
    const link = await saved.saveLink(suggestion.from, suggestion.to)
    set((s) => ({
      links: s.links.some((l) => l.id === link.id) ? s.links : [...s.links, link],
      suggestions: {
        ...s.suggestions,
        [tabId]: (s.suggestions[tabId] ?? []).filter((x) => x !== suggestion),
      },
    }))
  } catch (err) {
    say(errorText(err), true)
  }
}

export function dismissJoin(tabId: string, suggestion: LinkSuggestion) {
  set((s) => ({
    suggestions: { ...s.suggestions, [tabId]: (s.suggestions[tabId] ?? []).filter((x) => x !== suggestion) },
  }))
}

export async function forgetLink(id: number) {
  try {
    await saved.deleteLink(id)
    set((s) => ({ links: s.links.filter((l) => l.id !== id) }))
  } catch (err) {
    say(errorText(err), true)
  }
}

/** The links between a tab's sources, with each end's alias. */
export function linksAmong(links: Link[], sources: LinkedSource[]) {
  const alias = (end: LinkEnd) =>
    sources.find((s) => s.profileId === end.profileId && (s.database ?? null) === (end.database ?? null))
      ?.alias
  return links.flatMap((link) => {
    const from = alias(link.from)
    const to = alias(link.to)
    return from && to && from !== to ? [{ link, from, to }] : []
  })
}
