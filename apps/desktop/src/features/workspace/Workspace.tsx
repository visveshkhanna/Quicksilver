import { useEffect, useMemo, useRef, useState } from 'react'
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels'
import { COMMANDS } from '../../app/commands'
import { EngineBadge } from '../../app/EngineBadge'
import { Icon, type IconName } from '../../app/icons'
import { HoldHint, Kbd, shortcutLabel } from '../../app/Kbd'
import { DropItem, DropMenu } from '../../app/menu'
import { Button } from '../../app/ui'
import { binding, keysFor } from '../../keymap/keymap'
import { COLORS } from '../../lib/target'
import {
  activateTab,
  applyFilter,
  cancelActive,
  closeTab,
  draftSize,
  explainActive,
  newTab,
  openDialog,
  renameTab,
  runActive,
  setTabCursor,
  setTabText,
  type Tab,
  useApp,
} from '../../state/app'
import { panelStorage } from '../../state/layoutStorage'
import { TableDesigner } from '../create/TableDesigner'
import { SqlEditor } from '../editor/SqlEditor'
import { schemaSourceFor } from '../editor/schemaSource'
import { FirstRunWelcome } from '../onboarding/FirstRun'
import { Results } from '../results/Results'
import { EditorMenu, TabMenu } from './menus'

const HINTS = [
  'switch-database',
  'go-to-object',
  'run-favourite',
  'show-history',
  'command-palette',
  'new-tab',
  'new-connection',
]

/** The tab strip, the editor and the results of the front tab. */
export function Workspace() {
  const tabs = useApp((s) => s.tabs)
  const activeId = useApp((s) => s.activeTabId)
  const hasConnections = useApp((s) => s.profiles.length > 0)
  const active = tabs.find((t) => t.id === activeId)
  // Each tab says where it runs only as far as the tabs differ: nothing
  // when all are on one database, the database when all are on one
  // connection, and both otherwise.
  const where: Where =
    new Set(tabs.map((t) => t.profileId)).size > 1
      ? 'full'
      : new Set(tabs.map((t) => t.database)).size > 1
        ? 'database'
        : 'none'

  return (
    <main className="flex h-full min-w-0 flex-col bg-bg">
      <TabStrip tabs={tabs} activeId={activeId} where={where} />
      {active ? (
        active.designer ? (
          <TableDesigner key={active.id} tab={active} />
        ) : (
          <TabBody key={active.id} tab={active} />
        )
      ) : hasConnections ? (
        <Welcome />
      ) : (
        <FirstRunWelcome />
      )}
    </main>
  )
}

type Where = 'none' | 'database' | 'full'

/**
 * The tabs, scrolling sideways without a scrollbar over them (the wheel
 * scrolls them too), and a list of every tab once they no longer fit.
 */
function TabStrip({ tabs, activeId, where }: { tabs: Tab[]; activeId: string | null; where: Where }) {
  const strip = useRef<HTMLDivElement>(null)
  const [hidden, setHidden] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: counts again when the tabs change
  useEffect(() => {
    const element = strip.current
    if (!element) return
    const count = () => {
      const box = element.getBoundingClientRect()
      let n = 0
      for (const tab of element.querySelectorAll<HTMLElement>('[role="tab"]')) {
        const r = tab.getBoundingClientRect()
        if (r.left < box.left - 1 || r.right > box.right + 1) n++
      }
      setHidden(n)
    }
    count()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(count)
    observer?.observe(element)
    element.addEventListener('scroll', count, { passive: true })
    return () => {
      observer?.disconnect()
      element.removeEventListener('scroll', count)
    }
  }, [tabs])
  return (
    <div className="flex h-8 shrink-0 items-stretch border-b border-border bg-panel">
      <div
        ref={strip}
        className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="tablist"
        aria-label="Query tabs"
        onWheel={(e) => {
          // A plain wheel scrolls the strip sideways.
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        {tabs.map((tab, i) => (
          <TabButton key={tab.id} tab={tab} index={i} active={tab.id === activeId} show={where} />
        ))}
      </div>
      <button
        type="button"
        onClick={() => newTab()}
        aria-label="New query tab"
        title="New query tab"
        className="relative shrink-0 px-2.5 text-[15px] text-muted hover:bg-raised hover:text-fg"
      >
        +
        <HoldHint id="new-tab" />
      </button>
      <span className="flex-1" />
      {hidden > 0 && (
        <DropMenu
          trigger={
            <button
              type="button"
              aria-label={`All tabs, ${hidden} out of sight`}
              title="All tabs"
              className="flex shrink-0 items-center gap-0.5 border-l border-border px-2 text-[12px] text-muted hover:bg-raised hover:text-fg"
            >
              »<span className="text-[10px]">{hidden}</span>
            </button>
          }
        >
          {tabs.map((tab) => (
            <DropItem key={tab.id} onSelect={() => activateTab(tab.id)}>
              <span className="flex min-w-0 items-center gap-2">
                <Icon name={kindIcon(tab)} className="text-muted" />
                <span className={`truncate ${tab.id === activeId ? 'font-semibold' : ''}`}>{tab.title}</span>
              </span>
            </DropItem>
          ))}
        </DropMenu>
      )}
    </div>
  )
}

/** The icon for what a tab holds: a table's rows, a design, or a query. */
function kindIcon(tab: Tab): IconName {
  return tab.designer ? 'design' : tab.table ? 'table' : 'query'
}

function TabButton({ tab, index, active, show }: { tab: Tab; index: number; active: boolean; show: Where }) {
  const profile = useApp((s) => s.profiles.find((p) => p.id === tab.profileId))
  const where = profile ? `${profile.name}${tab.database ? `/${tab.database}` : ''}` : 'no database'
  const label = show === 'none' ? null : show === 'database' || !profile ? (tab.database ?? where) : where
  const [renaming, setRenaming] = useState(false)
  const self = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active) self.current?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
  }, [active])
  const unsaved = draftSize(tab.draft)
  return (
    <TabMenu tab={tab} onRename={() => setTimeout(() => setRenaming(true), 0)}>
      <div
        ref={self}
        role="tab"
        tabIndex={0}
        aria-selected={active}
        title={`${tab.title} · ${where} (double-click to rename)`}
        onClick={() => activateTab(tab.id)}
        onKeyDown={(e) => e.key === 'Enter' && activateTab(tab.id)}
        onAuxClick={(e) => e.button === 1 && closeTab(tab.id)}
        onDoubleClick={() => setRenaming(true)}
        className={`group relative flex max-w-56 min-w-24 shrink-0 cursor-default items-center gap-1.5 border-r border-border pr-1.5 pl-2.5 ${
          active ? 'bg-bg text-fg shadow-[inset_0_-2px_0_var(--color-accent)]' : 'text-muted hover:bg-raised'
        }`}
      >
        {profile?.color && (
          <span
            aria-hidden
            className="absolute inset-x-0 top-0 h-0.5"
            style={{ background: COLORS[profile.color] }}
          />
        )}
        <Icon name={kindIcon(tab)} className={`size-3 ${active ? 'text-accent' : 'text-muted'}`} />
        {renaming ? (
          <input
            // biome-ignore lint/a11y/noAutofocus: renaming starts on a double-click
            autoFocus
            aria-label="Tab name"
            defaultValue={tab.title}
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') e.currentTarget.blur()
              else if (e.key === 'Escape') {
                e.currentTarget.value = tab.title
                e.currentTarget.blur()
              }
            }}
            onBlur={(e) => {
              renameTab(tab.id, e.currentTarget.value)
              setRenaming(false)
            }}
            className="w-32 rounded border border-accent bg-bg px-1 outline-none"
          />
        ) : (
          // The name wins the room; where it runs gives way first.
          <span className="max-w-[75%] shrink-0 truncate">{tab.title}</span>
        )}
        {label && <span className="min-w-0 truncate text-[11px] text-muted">{label}</span>}
        <span className="flex-1" />
        {unsaved > 0 && (
          <span
            className="text-[11px] text-warning"
            title={`${unsaved} unsaved row change${unsaved === 1 ? '' : 's'}`}
          >
            ●<span className="sr-only"> unsaved changes</span>
          </span>
        )}
        {tab.run?.status === 'running' && (
          <span className="text-[11px] text-accent" title="Running">
            ●<span className="sr-only"> running</span>
          </span>
        )}
        <button
          type="button"
          aria-label={`Close ${tab.title}`}
          onClick={(e) => {
            e.stopPropagation()
            closeTab(tab.id)
          }}
          className="grid size-5 shrink-0 place-items-center rounded text-muted opacity-0 hover:bg-border hover:text-fg group-hover:opacity-100 group-aria-selected:opacity-100"
        >
          <Icon name="close" className="size-3" />
        </button>
        {index < 9 && <HoldHint keys={`Mod+${index + 1}`} place="inside" />}
      </div>
    </TabMenu>
  )
}

function Welcome() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4">
      <p className="m-0 text-muted">No query tabs open.</p>
      <div className="flex flex-col gap-1">
        {HINTS.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => COMMANDS.find((c) => c.id === id)?.run()}
            className="flex min-w-72 items-center justify-between gap-6 rounded px-3 py-1.5 text-muted hover:bg-raised hover:text-fg"
          >
            {binding(id).title}
            <Kbd id={id} />
          </button>
        ))}
      </div>
    </div>
  )
}

function TabBody({ tab }: { tab: Tab }) {
  const profile = useApp((s) => s.profiles.find((p) => p.id === tab.profileId))
  const running = tab.run?.status === 'running'
  // A table's tab is mostly about its rows: its generated query gets a small editor.
  const layout = useDefaultLayout({
    id: tab.table ? 'table-editor-results' : 'editor-results',
    storage: panelStorage,
  })
  const engine = profile?.engine ?? null
  const target = useMemo(
    () => ({ profileId: tab.profileId, database: tab.database }),
    [tab.profileId, tab.database],
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="@container flex h-9 shrink-0 items-center gap-2 border-b border-border px-2">
        <button
          type="button"
          onClick={() => openDialog({ kind: 'switcher' })}
          data-tour="database"
          className="relative flex min-w-[7rem] items-center gap-1.5 rounded border border-border px-2 py-0.5 hover:bg-raised"
          title={
            profile
              ? `${profile.name} / ${tab.database ?? 'default database'}: switch database (${shortcutLabel(keysFor('switch-database', useApp.getState().overrides))})`
              : `Switch database (${shortcutLabel(keysFor('switch-database', useApp.getState().overrides))})`
          }
        >
          {profile && (
            <EngineBadge engine={profile.engine} color={profile.color ? COLORS[profile.color] : null} />
          )}
          <span className="min-w-0 truncate">
            {profile ? `${profile.name} / ${tab.database ?? 'default database'}` : 'Choose a database…'}
          </span>
          <HoldHint id="switch-database" />
        </button>
        {profile?.mode === 'readOnly' && (
          <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-muted @max-[480px]:hidden">
            READ-ONLY
          </span>
        )}
        <span className="ml-auto flex items-center gap-2">
          {running ? (
            <Button onClick={cancelActive}>Cancel</Button>
          ) : (
            <>
              <Button
                onClick={() => void explainActive()}
                disabled={!profile}
                title="Explain without running"
                className="relative @max-[640px]:hidden"
              >
                Explain
                <HoldHint id="explain-statement" />
              </Button>
              <Button
                onClick={() => void runActive('all')}
                disabled={!profile}
                title="Run everything"
                className="relative @max-[540px]:hidden"
              >
                Run all
                <HoldHint id="run-all" />
              </Button>
              <Button kind="primary" onClick={() => void runActive('statement')} disabled={!profile}>
                Run <Kbd id="run-statement" />
              </Button>
            </>
          )}
        </span>
      </div>
      {tab.table && profile && <FilterBar tab={tab} />}
      <Group
        orientation="vertical"
        className="min-h-0 flex-1"
        defaultLayout={layout.defaultLayout}
        onLayoutChanged={layout.onLayoutChanged}
      >
        <Panel id="editor" defaultSize={tab.table ? '18%' : '40%'} minSize="60px">
          <EditorMenu tabId={tab.id}>
            <div className="h-full" data-tour="editor">
              <SqlEditor
                tabId={tab.id}
                doc={tab.sql}
                cursor={tab.cursor}
                engine={engine}
                errorAt={tab.run?.errorAt ?? null}
                placeholderText={
                  profile ? 'SELECT …' : 'Choose a database with the switcher, then type SQL here.'
                }
                schema={() => schemaSourceFor(target)}
                onChange={(sql, cursor) => setTabText(tab.id, sql, cursor)}
                onCursor={(cursor) => setTabCursor(tab.id, cursor)}
              />
            </div>
          </EditorMenu>
        </Panel>
        <Separator className="h-px bg-border transition-colors hover:bg-accent data-[separator=active]:bg-accent" />
        <Panel id="results" minSize="80px">
          <Results tab={tab} engine={engine} />
        </Panel>
      </Group>
    </div>
  )
}

/** On a table's tab: a WHERE clause (or ORDER BY …) that rewrites the query and runs it. */
function FilterBar({ tab }: { tab: Tab }) {
  const [text, setText] = useState(tab.filter)
  return (
    <form
      className="flex h-9 shrink-0 items-center border-b border-border px-2"
      onSubmit={(e) => {
        e.preventDefault()
        void applyFilter(text)
      }}
    >
      <label
        htmlFor={`filter-${tab.id}`}
        className="flex h-6 shrink-0 items-center rounded-l border border-r-0 border-border bg-raised px-2 font-mono text-[11px] font-semibold text-muted"
      >
        WHERE
      </label>
      <input
        id={`filter-${tab.id}`}
        aria-label="Filter rows"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && text !== '') {
            e.preventDefault()
            setText('')
            void applyFilter('')
          }
        }}
        placeholder="a condition, or ORDER BY …  (Enter runs it, Esc clears)"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        className="h-6 min-w-0 flex-1 rounded-r border border-border bg-bg px-2 font-mono text-[12px] outline-none focus:border-accent"
      />
    </form>
  )
}
