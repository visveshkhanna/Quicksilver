// Favourites (saved queries) and history: the actions behind the History
// panel and the Run favourite picker.

import { create } from 'zustand'
import type { HistoryEntry, SavedQuery } from '../ipc/store'
import * as saved from '../ipc/store'
import {
  activeTab,
  errorText,
  historyChanged,
  openDialog,
  openQuery,
  profileById,
  say,
  showSide,
  useApp,
} from './app'

const get = useApp.getState
const set = useApp.setState

/** A name for a new favourite: the start of its first line that says something. */
export function nameFor(sql: string): string {
  const line =
    sql
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '' && !l.startsWith('--')) ?? 'Query'
  const flat = line.replace(/\s+/g, ' ')
  return flat.length > 48 ? `${flat.slice(0, 47)}…` : flat
}

/** Reads the favourites again. */
export async function loadFavourites() {
  try {
    set({ favourites: await saved.savedQueries() })
  } catch (err) {
    say(`Could not read the favourites: ${errorText(err)}`, true)
  }
}

/**
 * Saves `sql` as a favourite for `profileId` and `database` (or for any
 * connection), first in the list. Returns it, or null when it failed.
 */
export async function addFavourite(
  sql: string,
  profileId: string | null,
  database: string | null,
  name = nameFor(sql),
): Promise<SavedQuery | null> {
  try {
    const query = await saved.saveQuery({ name, profileId, database, sql })
    set((s) => ({ favourites: [query, ...s.favourites] }))
    return query
  } catch (err) {
    say(`Could not save the favourite: ${errorText(err)}`, true)
    return null
  }
}

/** The favourite holding exactly this script on this connection and database, if any. */
export function favouriteFor(sql: string, profileId: string | null, database: string | null) {
  return get().favourites.find(
    (f) => f.sql === sql && (f.profileId === null || (f.profileId === profileId && f.database === database)),
  )
}

async function update(
  query: SavedQuery,
  change: Partial<Pick<SavedQuery, 'name' | 'profileId' | 'database'>>,
) {
  const next = { ...query, ...change }
  set((s) => ({ favourites: s.favourites.map((f) => (f.id === query.id ? next : f)) }))
  try {
    const stored = await saved.saveQuery({
      id: query.id,
      name: next.name,
      profileId: next.profileId,
      database: next.database,
      sql: next.sql,
    })
    set((s) => ({ favourites: s.favourites.map((f) => (f.id === query.id ? stored : f)) }))
  } catch (err) {
    say(`Could not change the favourite: ${errorText(err)}`, true)
    void loadFavourites()
  }
}

export function renameFavourite(query: SavedQuery, name: string) {
  const trimmed = name.trim()
  if (trimmed === '' || trimmed === query.name) return
  void update(query, { name: trimmed })
}

/** Runs `query` on a connection and database, or (`null`) wherever the tab is. */
export function scopeFavourite(
  query: SavedQuery,
  where: { profileId: string; database: string | null } | null,
) {
  void update(query, where ? where : { profileId: null, database: null })
}

/** Asks, then removes a favourite. */
export function askRemoveFavourite(query: SavedQuery) {
  openDialog({
    kind: 'confirm',
    title: 'Remove favourite',
    message: `Remove “${query.name}” from the favourites? Its runs stay in the history.`,
    confirmLabel: 'Remove',
    run: () => void removeFavourite(query),
  })
}

async function removeFavourite(query: SavedQuery) {
  set((s) => ({ favourites: s.favourites.filter((f) => f.id !== query.id) }))
  try {
    await saved.deleteQuery(query.id)
  } catch (err) {
    say(`Could not remove the favourite: ${errorText(err)}`, true)
    void loadFavourites()
  }
}

/** Moves favourite `id` to `index` in the list. */
export function moveFavourite(id: string, index: number) {
  const list = [...get().favourites]
  const from = list.findIndex((f) => f.id === id)
  if (from < 0) return
  const [moving] = list.splice(from, 1)
  if (!moving) return
  const to = Math.max(0, Math.min(index, list.length))
  if (to === from) return
  list.splice(to, 0, moving)
  set({ favourites: list })
  saved.reorderQueries(list.map((f) => f.id)).catch((err) => {
    say(`Could not reorder the favourites: ${errorText(err)}`, true)
    void loadFavourites()
  })
}

/** Where a favourite runs: its own connection, or the front tab's. */
function favouriteTarget(query: SavedQuery) {
  if (query.profileId === null) return undefined
  if (!profileById(query.profileId)) return null
  return { profileId: query.profileId, database: query.database }
}

/** Opens a favourite in a new tab; with `run`, runs it there and counts the run. */
export async function openFavourite(query: SavedQuery, run: boolean) {
  const target = favouriteTarget(query)
  if (run && target === undefined && !activeTab()?.profileId) {
    say('Pick a database first: this favourite runs wherever the tab is.')
  }
  if (run) {
    const now = Date.now()
    set((s) => ({
      favourites: s.favourites.map((f) =>
        f.id === query.id ? { ...f, runCount: f.runCount + 1, lastRunMs: now } : f,
      ),
    }))
    void saved.queryRan(query.id).catch(() => {})
  }
  await openQuery(target, query.sql, run, query.name)
}

/** Opens a history entry in a new tab on its connection and database; with `run`, runs it. */
export async function openHistoryEntry(entry: HistoryEntry, run: boolean) {
  const target =
    entry.profileId && profileById(entry.profileId)
      ? { profileId: entry.profileId, database: entry.database }
      : null
  if (entry.profileId && !target) say('Its connection was deleted, so the tab has none.')
  await openQuery(target, entry.sql, run)
}

/** Asks, then forgets the history (favourites stay). */
export function askClearHistory(profileId: string | null) {
  const name = profileId ? profileById(profileId)?.name : null
  openDialog({
    kind: 'confirm',
    title: 'Clear history',
    message: name
      ? `Forget every query run on ${name}? Favourites are kept.`
      : 'Forget every query run on every connection? Favourites are kept.',
    confirmLabel: 'Clear history',
    run: () => {
      saved.clearHistory(profileId).then(
        () => {
          historyChanged()
          say('History cleared')
        },
        (err) => say(`Could not clear the history: ${errorText(err)}`, true),
      )
    },
  })
}

/** Saves the front tab's selection (or all its text) as a favourite for its database. */
export async function favouriteActiveTab(selection: string | null) {
  const tab = activeTab()
  if (!tab) return
  const sql = (selection ?? tab.sql).trim()
  if (sql === '') {
    say('There is no query to add.')
    return
  }
  const existing = favouriteFor(sql, tab.profileId, tab.database)
  if (existing) {
    say(`Already a favourite: ${existing.name}`)
    return
  }
  const query = await addFavourite(sql, tab.profileId, tab.profileId ? tab.database : null)
  if (query) {
    showSide('history')
    startRenaming(query.id)
  }
}

/** The favourite whose name is being edited in the panel. */
export const useRenaming = create<{ id: string | null }>(() => ({ id: null }))

export function startRenaming(id: string | null) {
  useRenaming.setState({ id })
}
