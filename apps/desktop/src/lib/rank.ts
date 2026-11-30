/**
 * Ranking for `Mod+P`: how well a query names a table, view or routine.
 *
 * Matches fall into tiers, and a better tier always wins, whatever the
 * fuzzy score says:
 *
 * 0. the name exactly (`orders` → `orders`)
 * 1. the start of the name (`ord` → `orders`)
 * 2. the start of a word in the name (`ord` → `recent_orders`)
 * 3. anywhere in the name (`rder` → `orders`)
 * 4. the name's letters in order (`ordr` → `orders`)
 * 5. `schema.name`'s letters in order (`slsord` → `sales.orders`)
 *
 * A query with a dot is `schema.name`: the part before the dot must start
 * the schema (or match it fuzzily), and the part after is ranked as above.
 * Within a tier the caller breaks ties: the front tab's database first,
 * then tables before views, shorter names, and the alphabet.
 */

import { fuzzyMatch } from './fuzzy'

export type Rank = {
  tier: number
  /** The fuzzy score within the tier; higher is better. */
  score: number
  /** Matched character indexes in `schema.name`, for highlighting. */
  positions: number[]
}

const WORD_START = /[\s._\-:/]/

function range(from: number, length: number): number[] {
  return Array.from({ length }, (_, i) => from + i)
}

/** Where lower-case `q` starts a word in `name` (past its first character), or -1. */
function wordStart(name: string, q: string): number {
  const lower = name.toLowerCase()
  for (let at = lower.indexOf(q, 1); at > 0; at = lower.indexOf(q, at + 1)) {
    const before = name[at - 1] ?? ''
    const first = name[at] ?? ''
    if (WORD_START.test(before)) return at
    // camelCase: `Orders` in `recentOrders`.
    if (before !== before.toUpperCase() && first !== first.toLowerCase()) return at
  }
  return -1
}

/** How `q` names `name`, with positions in `name`, or null. */
function rankInName(q: string, name: string): Rank | null {
  const lower = name.toLowerCase()
  if (lower === q) return { tier: 0, score: 0, positions: range(0, name.length) }
  if (lower.startsWith(q)) return { tier: 1, score: 0, positions: range(0, q.length) }
  const word = wordStart(name, q)
  if (word > 0) return { tier: 2, score: -word, positions: range(word, q.length) }
  const at = lower.indexOf(q)
  if (at >= 0) return { tier: 3, score: -at, positions: range(at, q.length) }
  const fuzzy = fuzzyMatch(q, name)
  return fuzzy ? { tier: 4, score: fuzzy.score, positions: fuzzy.positions } : null
}

/** How well `query` names `schema.name`, or `null` when it does not. */
export function rankObject(query: string, schema: string, name: string): Rank | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, '')
  if (q === '') return { tier: 0, score: 0, positions: [] }
  const offset = schema.length + 1
  const dot = q.lastIndexOf('.')
  if (dot >= 0) {
    const schemaPart = q.slice(0, dot)
    const namePart = q.slice(dot + 1)
    const s = schema.toLowerCase()
    let schemaPositions: number[] | null = null
    if (schemaPart === '' || s.startsWith(schemaPart)) schemaPositions = range(0, schemaPart.length)
    else schemaPositions = fuzzyMatch(schemaPart, schema)?.positions ?? null
    if (schemaPositions === null) return null
    if (namePart === '') return { tier: 1, score: 0, positions: schemaPositions }
    const inName = rankInName(namePart, name)
    if (!inName) return null
    return {
      tier: inName.tier,
      // A fuzzy schema costs a little against one that was typed exactly.
      score: inName.score - (s.startsWith(schemaPart) ? 0 : 1),
      positions: [...schemaPositions, ...inName.positions.map((p) => p + offset)],
    }
  }
  const inName = rankInName(q, name)
  if (inName) return { ...inName, positions: inName.positions.map((p) => p + offset) }
  const whole = fuzzyMatch(q, `${schema}.${name}`)
  return whole ? { tier: 5, score: whole.score, positions: whole.positions } : null
}

const KIND_ORDER: Record<string, number> = {
  table: 0,
  foreignTable: 1,
  view: 2,
  materializedView: 2,
  function: 3,
  procedure: 3,
  sequence: 4,
}

/** Orders two ranked objects: tier, then `near` (0 = the front tab's database), kind, score, length, name. */
export function compareRanked(
  a: { rank: Rank; near: number; kind: string; name: string },
  b: { rank: Rank; near: number; kind: string; name: string },
): number {
  return (
    a.rank.tier - b.rank.tier ||
    a.near - b.near ||
    (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) ||
    b.rank.score - a.rank.score ||
    a.name.length - b.name.length ||
    a.name.localeCompare(b.name)
  )
}
