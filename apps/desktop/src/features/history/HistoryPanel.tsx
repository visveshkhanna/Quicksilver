// The History tab of the right panel: favourites pinned on top, then every
// run, newest first, with identical runs as one entry. Everything works from
// the keyboard: arrows move, Enter opens in a new tab, Mod+Enter runs, F
// stars, Mod+C copies.

import * as ContextMenu from '@radix-ui/react-context-menu'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../app/icons'
import { DropItem, DropMenu, MenuContent, MenuItem, MenuSeparator } from '../../app/menu'
import { ColorDot } from '../../app/ui'
import type { HistoryEntry, SavedQuery } from '../../ipc/store'
import * as saved from '../../ipc/store'
import { currentPlatform } from '../../keymap/keymap'
import { copyText } from '../../lib/clipboard'
import { formatMs } from '../../lib/target'
import { activeTab, errorText, profileById, say, useApp } from '../../state/app'
import {
  addFavourite,
  askClearHistory,
  askRemoveFavourite,
  favouriteFor,
  moveFavourite,
  openFavourite,
  openHistoryEntry,
  renameFavourite,
  scopeFavourite,
  startRenaming,
  useRenaming,
} from '../../state/favourites'
import { historyView } from './view'

const PAGE = 100
const platform = currentPlatform()

type Row =
  | { key: string; kind: 'favourite'; query: SavedQuery }
  | { key: string; kind: 'run'; entry: HistoryEntry }

export function HistoryPanel() {
  const tab = useApp((s) => activeTab(s))
  const favourites = useApp((s) => s.favourites)
  const version = useApp((s) => s.historyVersion)
  const renamingId = useRenaming((s) => s.id)
  const [text, setText] = useState(historyView.text)
  const [query, setQuery] = useState(historyView.text)
  const [scope, setScope] = useState(historyView.scope)
  const [failed, setFailed] = useState(historyView.failed)
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const list = useRef<HTMLDivElement>(null)

  historyView.scope = scope
  historyView.failed = failed
  historyView.text = text

  const here = tab?.profileId ?? null
  const profileId = scope === 'connection' ? here : null

  // Typing settles before the history is searched.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 150)
    return () => clearTimeout(timer)
  }, [text])

  const fetchPage = useCallback(
    (beforeId: number | null) =>
      saved.history({
        profileId,
        text: query || null,
        failedOnly: failed,
        grouped: true,
        limit: PAGE,
        beforeId,
      }),
    [profileId, query, failed],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` changes when a run is added
  useEffect(() => {
    let current = true
    fetchPage(null).then(
      (page) => {
        if (!current) return
        setEntries(page)
        setMore(page.length === PAGE)
        setError(null)
      },
      (err) => current && setError(errorText(err)),
    )
    return () => {
      current = false
    }
  }, [fetchPage, version])

  const loadMore = () => {
    const last = entries[entries.length - 1]
    if (!last) return
    fetchPage(last.id).then(
      (page) => {
        setEntries((e) => [...e, ...page])
        setMore(page.length === PAGE)
      },
      (err) => setError(errorText(err)),
    )
  }

  const shownFavourites = useMemo(() => {
    if (failed) return []
    const needle = query.toLowerCase()
    return favourites.filter(
      (f) =>
        (profileId === null || f.profileId === null || f.profileId === profileId) &&
        (needle === '' || f.name.toLowerCase().includes(needle) || f.sql.toLowerCase().includes(needle)),
    )
  }, [favourites, profileId, query, failed])

  const rows: Row[] = useMemo(
    () => [
      ...shownFavourites.map((query) => ({ key: `f:${query.id}`, kind: 'favourite' as const, query })),
      ...entries.map((entry) => ({ key: `h:${entry.id}`, kind: 'run' as const, entry })),
    ],
    [shownFavourites, entries],
  )
  const activeIndex = rows.findIndex((r) => r.key === active)

  // A favourite just starred shows with its name being edited.
  useEffect(() => {
    if (renamingId) setActive(`f:${renamingId}`)
  }, [renamingId])

  useEffect(() => {
    if (active)
      list.current?.querySelector(`[data-key="${CSS.escape(active)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const star = async (row: Row) => {
    if (row.kind === 'favourite') {
      askRemoveFavourite(row.query)
      return
    }
    const { entry } = row
    const existing = favouriteFor(entry.sql, entry.profileId, entry.database)
    if (existing) {
      setActive(`f:${existing.id}`)
      say(`Already a favourite: ${existing.name}`)
      return
    }
    const query = await addFavourite(entry.sql, entry.profileId, entry.profileId ? entry.database : null)
    if (query) startRenaming(query.id)
  }

  const open = (row: Row, run: boolean) =>
    row.kind === 'favourite' ? void openFavourite(row.query, run) : void openHistoryEntry(row.entry, run)

  const sqlOf = (row: Row) => (row.kind === 'favourite' ? row.query.sql : row.entry.sql)

  const onListKey = (event: React.KeyboardEvent) => {
    if (renamingId) return
    const mod = platform === 'mac' ? event.metaKey : event.ctrlKey
    const row = rows[activeIndex]
    const go = (index: number) => {
      const next = rows[Math.max(0, Math.min(index, rows.length - 1))]
      if (next) setActive(next.key)
    }
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && row?.kind === 'favourite') {
      event.preventDefault()
      const at = favourites.findIndex((f) => f.id === row.query.id)
      moveFavourite(row.query.id, at + (event.key === 'ArrowUp' ? -1 : 1))
      return
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        go(activeIndex + 1)
        return
      case 'ArrowUp':
        event.preventDefault()
        if (activeIndex <= 0) document.getElementById('history-search')?.focus()
        else go(activeIndex - 1)
        return
      case 'Home':
        event.preventDefault()
        go(0)
        return
      case 'End':
        event.preventDefault()
        go(rows.length - 1)
        return
    }
    if (!row) return
    if (event.key === 'Enter') {
      event.preventDefault()
      open(row, mod)
    } else if (mod && event.key.toLowerCase() === 'c') {
      event.preventDefault()
      copyText(sqlOf(row)).then(
        () => say('Copied the query'),
        (err) => say(`Could not copy: ${errorText(err)}`, true),
      )
    } else if (!mod && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      void star(row)
    } else if (event.key === 'F2' && row.kind === 'favourite') {
      event.preventDefault()
      startRenaming(row.query.id)
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && row.kind === 'favourite') {
      event.preventDefault()
      askRemoveFavourite(row.query)
    }
  }

  const onSearchKey = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || (event.key === 'Enter' && rows.length > 0)) {
      event.preventDefault()
      if (!active && rows[0]) setActive(rows[0].key)
      list.current?.focus()
    } else if (event.key === 'Escape' && text !== '') {
      event.preventDefault()
      event.stopPropagation()
      setText('')
    }
  }

  const days = groupByDay(entries)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-1.5 border-b border-border p-2">
        <input
          id="history-search"
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onSearchKey}
          placeholder="Search queries"
          aria-label="Search history"
          className="w-full rounded border border-border bg-bg px-2 py-1 text-[12px]"
        />
        <div className="flex items-center gap-1 text-[11px]">
          <fieldset className="m-0 flex rounded border border-border p-0" aria-label="Which connections">
            <Seg on={scope === 'connection'} onClick={() => setScope('connection')} disabled={!here}>
              This connection
            </Seg>
            <Seg on={scope === 'all' || !here} onClick={() => setScope('all')}>
              All
            </Seg>
          </fieldset>
          <button
            type="button"
            aria-pressed={failed}
            onClick={() => setFailed((f) => !f)}
            className={`rounded border px-1.5 py-0.5 ${failed ? 'border-danger/50 bg-danger/10 text-danger' : 'border-border text-muted hover:text-fg'}`}
          >
            Failed only
          </button>
          <button
            type="button"
            onClick={() => askClearHistory(profileId)}
            className="ml-auto rounded px-1.5 py-0.5 text-muted hover:bg-raised hover:text-fg"
            title={profileId ? 'Forget the history of this connection' : 'Forget all history'}
          >
            Clear…
          </button>
        </div>
      </div>
      <div
        ref={list}
        role="listbox"
        aria-label="Queries"
        data-local-commands="run-statement run-all"
        tabIndex={0}
        aria-activedescendant={active ? `history-${active}` : undefined}
        onKeyDown={onListKey}
        onFocus={() => {
          if (!active && rows[0]) setActive(rows[0].key)
        }}
        className="min-h-0 flex-1 overflow-auto outline-none"
      >
        {shownFavourites.length > 0 && (
          <Section title="Favourites" count={shownFavourites.length}>
            <FavouriteList
              favourites={shownFavourites}
              all={favourites}
              active={active}
              setActive={setActive}
              here={tab ? { profileId: tab.profileId, database: tab.database } : null}
              showWhere={scope === 'all' || !here}
            />
          </Section>
        )}
        {error && <p className="m-0 p-3 text-danger">{error}</p>}
        {days.map(([day, group]) => (
          <Section key={day} title={day}>
            {group.map((entry) => (
              <RunRow
                key={entry.id}
                entry={entry}
                rowKey={`h:${entry.id}`}
                active={active === `h:${entry.id}`}
                starred={Boolean(favouriteFor(entry.sql, entry.profileId, entry.database))}
                showWhere={scope === 'all' || !here || entry.database !== tab?.database}
                onActive={setActive}
                onOpen={(run) => void openHistoryEntry(entry, run)}
                onStar={() => void star({ key: `h:${entry.id}`, kind: 'run', entry })}
              />
            ))}
          </Section>
        ))}
        {more && (
          <button
            type="button"
            onClick={loadMore}
            className="m-2 w-[calc(100%-16px)] rounded border border-border py-1 text-[12px] text-muted hover:bg-raised hover:text-fg"
          >
            Show older
          </button>
        )}
        {!error && rows.length === 0 && <Empty query={query} failed={failed} scoped={profileId !== null} />}
      </div>
      <p className="m-0 border-t border-border px-2 py-1 text-[11px] text-muted">
        <b className="font-medium">Enter</b> opens ·{' '}
        <b className="font-medium">{platform === 'mac' ? '⌘' : 'Ctrl+'}Enter</b> runs ·{' '}
        <b className="font-medium">F</b> stars
      </p>
    </div>
  )
}

function Seg({
  on,
  onClick,
  disabled,
  children,
}: {
  on: boolean
  onClick: () => void
  disabled?: boolean
  children: string
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`px-1.5 py-0.5 first:rounded-l last:rounded-r disabled:opacity-40 ${on ? 'bg-raised font-medium text-fg' : 'text-muted hover:text-fg'}`}
    >
      {children}
    </button>
  )
}

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="sticky top-0 z-10 m-0 bg-panel px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
        {title}
        {count !== undefined && <span className="ml-1.5 font-normal">{count}</span>}
      </h3>
      <div>{children}</div>
    </section>
  )
}

function Empty({ query, failed, scoped }: { query: string; failed: boolean; scoped: boolean }) {
  const what = query ? `Nothing matches “${query}”` : failed ? 'No failed runs' : 'No queries run yet'
  return (
    <p className="m-0 p-3 text-muted">
      {what}
      {scoped ? ' on this connection.' : '.'} Every query you run is kept here.
    </p>
  )
}

function copySql(sql: string) {
  copyText(sql).then(
    () => say('Copied the query'),
    (err) => say(`Could not copy: ${errorText(err)}`, true),
  )
}

/** One line of SQL, its whitespace collapsed, for a list row. */
function preview(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim()
}

function whereLabel(profileId: string | null, database: string | null): string {
  const profile = profileById(profileId)
  if (!profile) return profileId ? 'deleted connection' : 'no connection'
  return database ? `${profile.name} / ${database}` : profile.name
}

function Where({ profileId, database }: { profileId: string | null; database: string | null }) {
  const profile = profileById(profileId)
  const name = whereLabel(profileId, database)
  return (
    <span className="flex min-w-0 items-center gap-1">
      <ColorDot color={profile?.color} />
      <span className="truncate">{name}</span>
    </span>
  )
}

function RunRow({
  entry,
  rowKey,
  active,
  starred,
  showWhere,
  onActive,
  onOpen,
  onStar,
}: {
  entry: HistoryEntry
  rowKey: string
  active: boolean
  starred: boolean
  showWhere: boolean
  onActive: (key: string) => void
  onOpen: (run: boolean) => void
  onStar: () => void
}) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          id={`history-${rowKey}`}
          data-key={rowKey}
          role="option"
          tabIndex={-1}
          aria-selected={active}
          onMouseDown={() => onActive(rowKey)}
          onDoubleClick={() => onOpen(false)}
          className={`group relative cursor-default border-l-2 px-3 py-1.5 ${active ? 'border-accent bg-accent/10' : 'border-transparent hover:bg-raised/60'}`}
          title={entry.sql}
        >
          <div className="line-clamp-2 pr-12 font-mono text-[12px] leading-[1.45] [overflow-wrap:anywhere]">
            {preview(entry.sql)}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
            {showWhere && (
              <>
                <Where profileId={entry.profileId} database={entry.database} />
                <span aria-hidden>·</span>
              </>
            )}
            <span className="shrink-0">{clock(entry.startedMs)}</span>
            {entry.source && (
              <span
                className="shrink-0 rounded bg-accent/12 px-1 text-accent"
                title={`Run by ${entry.source} through MCP`}
              >
                {entry.source}
              </span>
            )}
            {entry.error !== null ? (
              <span className="shrink-0 text-danger" title={entry.error}>
                failed
              </span>
            ) : (
              <>
                {entry.elapsedMs !== null && <span className="shrink-0">{formatMs(entry.elapsedMs)}</span>}
                {entry.rows !== null && (
                  <span className="shrink-0">
                    {entry.rows.toLocaleString()} row{entry.rows === 1 ? '' : 's'}
                  </span>
                )}
              </>
            )}
            {entry.runs > 1 && (
              <span
                className="shrink-0 rounded bg-raised px-1 font-medium text-fg"
                title={`Run ${entry.runs} times; this is the latest`}
              >
                ×{entry.runs}
              </span>
            )}
          </div>
          <RowActions
            active={active}
            starred={starred}
            starLabel={starred ? 'Already a favourite' : 'Add to favourites'}
            onStar={onStar}
            onRun={() => onOpen(true)}
          />
        </div>
      </ContextMenu.Trigger>
      <MenuContent>
        <MenuItem onSelect={() => onOpen(true)}>Run in a new tab</MenuItem>
        <MenuItem onSelect={() => onOpen(false)}>Open in a new tab</MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={onStar}>{starred ? 'Show the favourite' : 'Add to favourites'}</MenuItem>
        <MenuItem onSelect={() => copySql(entry.sql)}>Copy SQL</MenuItem>
      </MenuContent>
    </ContextMenu.Root>
  )
}

function RowActions({
  active,
  starred,
  starLabel,
  onStar,
  onRun,
}: {
  active: boolean
  starred: boolean
  starLabel: string
  onStar: () => void
  onRun: () => void
}) {
  return (
    <span
      className={`absolute top-1 right-1.5 flex gap-0.5 rounded bg-panel/90 ${active ? '' : 'opacity-0 group-hover:opacity-100'} ${starred ? 'opacity-100' : ''}`}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={starLabel}
        title={`${starLabel} (F)`}
        onClick={onStar}
        className={`rounded p-1 hover:bg-raised ${starred ? 'text-warning' : 'text-muted hover:text-fg'}`}
      >
        <Icon name={starred ? 'starFilled' : 'star'} className="size-3" />
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Run in a new tab"
        title={`Run in a new tab (${platform === 'mac' ? '⌘' : 'Ctrl+'}Enter)`}
        onClick={onRun}
        className={`rounded p-1 text-muted hover:bg-raised hover:text-fg ${active ? '' : 'hidden group-hover:block'}`}
      >
        <Icon name="play" className="size-3" />
      </button>
    </span>
  )
}

function FavouriteList({
  favourites,
  all,
  active,
  setActive,
  here,
  showWhere,
}: {
  favourites: SavedQuery[]
  all: SavedQuery[]
  active: string | null
  setActive: (key: string) => void
  here: { profileId: string | null; database: string | null } | null
  showWhere: boolean
}) {
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null)
  const drop = () => {
    if (!drag) return
    const target = favourites[drag.over]
    // Indexes here are among the favourites shown; place it in the whole list.
    let to = target ? all.findIndex((f) => f.id === target.id) : all.length
    const from = all.findIndex((f) => f.id === drag.id)
    if (from < to) to -= 1
    moveFavourite(drag.id, to)
    setDrag(null)
  }
  return (
    <>
      {favourites.map((query, i) => (
        <FavouriteRow
          key={query.id}
          query={query}
          active={active === `f:${query.id}`}
          onActive={setActive}
          here={here}
          showWhere={showWhere}
          dropLine={dropLineAt(drag, query.id, i, favourites.length)}
          onDragStart={() => setDrag({ id: query.id, over: i })}
          onDragOver={(after) => drag && setDrag({ ...drag, over: after ? i + 1 : i })}
          onDrop={drop}
          onDragEnd={() => setDrag(null)}
        />
      ))}
    </>
  )
}

/** Where the drop line shows on row `i`, while a favourite is dragged over the list. */
function dropLineAt(
  drag: { id: string; over: number } | null,
  id: string,
  i: number,
  count: number,
): 'above' | 'below' | null {
  if (!drag || drag.id === id) return null
  if (drag.over === i) return 'above'
  return drag.over === i + 1 && i === count - 1 ? 'below' : null
}

function FavouriteRow({
  query,
  active,
  onActive,
  here,
  showWhere,
  dropLine,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  query: SavedQuery
  active: boolean
  onActive: (key: string) => void
  here: { profileId: string | null; database: string | null } | null
  showWhere: boolean
  dropLine: 'above' | 'below' | null
  onDragStart: () => void
  onDragOver: (after: boolean) => void
  onDrop: () => void
  onDragEnd: () => void
}) {
  const key = `f:${query.id}`
  const renaming = useRenaming((s) => s.id === query.id)
  const anywhere = query.profileId === null
  const canPin = here?.profileId && (query.profileId !== here.profileId || query.database !== here.database)
  const hereName = here?.profileId ? whereLabel(here.profileId, here.database) : ''
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          id={`history-${key}`}
          data-key={key}
          role="option"
          tabIndex={-1}
          aria-selected={active}
          draggable={!renaming}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', query.sql)
            onDragStart()
          }}
          onDragOver={(e) => {
            e.preventDefault()
            const box = e.currentTarget.getBoundingClientRect()
            onDragOver(e.clientY > box.top + box.height / 2)
          }}
          onDrop={(e) => {
            e.preventDefault()
            onDrop()
          }}
          onDragEnd={onDragEnd}
          onMouseDown={() => onActive(key)}
          onDoubleClick={() => !renaming && void openFavourite(query, false)}
          className={`group relative cursor-default border-l-2 py-1.5 pr-3 pl-1.5 ${active ? 'border-accent bg-accent/10' : 'border-transparent hover:bg-raised/60'}`}
          title={query.sql}
        >
          {dropLine && (
            <span
              aria-hidden
              className={`absolute inset-x-2 h-0.5 rounded bg-accent ${dropLine === 'above' ? '-top-px' : '-bottom-px'}`}
            />
          )}
          <div className="flex items-start gap-1">
            <span className="mt-0.5 cursor-grab text-muted opacity-0 group-hover:opacity-60" aria-hidden>
              <Icon name="grip" className="size-3" />
            </span>
            <div className="min-w-0 flex-1 pr-12">
              {renaming ? (
                <NameInput query={query} />
              ) : (
                <div className="truncate font-medium">{query.name}</div>
              )}
              <div className="truncate font-mono text-[11px] text-muted">{preview(query.sql)}</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
                {anywhere ? (
                  <span className="shrink-0 rounded border border-border px-1">any connection</span>
                ) : (
                  showWhere && <Where profileId={query.profileId} database={query.database} />
                )}
                {query.runCount > 0 && (
                  <span
                    className="shrink-0"
                    title={
                      query.lastRunMs ? `Last run ${new Date(query.lastRunMs).toLocaleString()}` : undefined
                    }
                  >
                    {query.runCount}× · {query.lastRunMs ? ago(query.lastRunMs) : ''}
                  </span>
                )}
              </div>
            </div>
          </div>
          <span
            className={`absolute top-1 right-1.5 flex gap-0.5 rounded bg-panel/90 ${active ? '' : 'opacity-0 group-hover:opacity-100'}`}
          >
            <button
              type="button"
              tabIndex={-1}
              aria-label="Run in a new tab"
              title={`Run in a new tab (${platform === 'mac' ? '⌘' : 'Ctrl+'}Enter)`}
              onClick={() => void openFavourite(query, true)}
              className="rounded p-1 text-muted hover:bg-raised hover:text-fg"
            >
              <Icon name="play" className="size-3" />
            </button>
            <DropMenu
              trigger={
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`More for ${query.name}`}
                  className="rounded p-1 text-muted hover:bg-raised hover:text-fg"
                >
                  <Icon name="more" className="size-3" />
                </button>
              }
            >
              <DropItem onSelect={() => void openFavourite(query, false)}>Open in a new tab</DropItem>
              <DropItem onSelect={() => startRenaming(query.id)}>Rename</DropItem>
              {canPin && here?.profileId && (
                <DropItem
                  onSelect={() =>
                    scopeFavourite(query, { profileId: here.profileId as string, database: here.database })
                  }
                >
                  Run only on {hereName}
                </DropItem>
              )}
              {!anywhere && (
                <DropItem onSelect={() => scopeFavourite(query, null)}>Run on any connection</DropItem>
              )}
              <DropItem
                onSelect={() =>
                  copyText(query.sql).then(
                    () => say('Copied the query'),
                    (err) => say(`Could not copy: ${errorText(err)}`, true),
                  )
                }
              >
                Copy SQL
              </DropItem>
              <DropItem onSelect={() => askRemoveFavourite(query)}>Remove from favourites</DropItem>
            </DropMenu>
          </span>
        </div>
      </ContextMenu.Trigger>
      <MenuContent>
        <MenuItem onSelect={() => void openFavourite(query, true)}>Run in a new tab</MenuItem>
        <MenuItem onSelect={() => void openFavourite(query, false)}>Open in a new tab</MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => startRenaming(query.id)}>Rename</MenuItem>
        <MenuItem onSelect={() => copySql(query.sql)}>Copy SQL</MenuItem>
        <MenuSeparator />
        <MenuItem danger onSelect={() => askRemoveFavourite(query)}>
          Remove from favourites
        </MenuItem>
      </MenuContent>
    </ContextMenu.Root>
  )
}

function NameInput({ query }: { query: SavedQuery }) {
  const [value, setValue] = useState(query.name)
  const finished = useRef(false)
  const done = (keep: boolean) => {
    if (finished.current) return
    finished.current = true
    if (keep) renameFavourite(query, value)
    startRenaming(null)
    document.querySelector<HTMLElement>('[role="listbox"][aria-label="Queries"]')?.focus()
  }
  return (
    <input
      // biome-ignore lint/a11y/noAutofocus: naming starts as soon as the query is starred
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      value={value}
      aria-label="Favourite name"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          done(true)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          done(false)
        }
      }}
      onBlur={() => done(true)}
      className="w-full rounded border border-accent bg-bg px-1 py-0 font-medium"
    />
  )
}

/** Entries by day, newest first: "Today", "Yesterday", then dates. */
function groupByDay(entries: HistoryEntry[]): [string, HistoryEntry[]][] {
  const groups = new Map<string, HistoryEntry[]>()
  for (const entry of entries) {
    const label = dayLabel(entry.startedMs)
    const group = groups.get(label)
    if (group) group.push(entry)
    else groups.set(label, [entry])
  }
  return [...groups]
}

function dayLabel(ms: number): string {
  const day = new Date(ms)
  const today = new Date()
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((start(today) - start(day)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return day.toLocaleDateString(undefined, {
    weekday: days < 7 ? 'long' : undefined,
    month: 'short',
    day: 'numeric',
    year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric',
  })
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

/** How long ago `ms` was, roughly: "just now", "5 min ago", "3 h ago", "2 d ago". */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86_400)} d ago`
}
