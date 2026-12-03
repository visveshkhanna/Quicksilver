// Everything the app can do from the keyboard or the command palette. A
// shortcut and its palette entry are the same command, so they always agree.

import { useEffect } from 'react'
import { editorFor, selectionIn } from '../features/editor/registry'
import { formatIn } from '../features/editor/SqlEditor'
import * as ipc from '../ipc/commands'
import { bindingFor, currentPlatform, tabJump } from '../keymap/keymap'
import { engineInfo } from '../lib/engines'
import {
  activeTab,
  askDiscardDraft,
  cancelActive,
  closeTab,
  disconnectProfile,
  draftSize,
  errorText,
  explainActive,
  newLinkedTab,
  newTab,
  openDialog,
  profileById,
  reloadCatalog,
  reopenTab,
  reviewDraft,
  runActive,
  type State,
  say,
  setTheme,
  showSide,
  togglePanel,
  useApp,
} from '../state/app'
import { newDatabase, newSchema, openTableDesigner, reviewDesign } from '../state/create'
import { askClearHistory, favouriteActiveTab } from '../state/favourites'
import { openSample, startTour } from '../state/onboarding'
import { checkForUpdate, setAutomaticUpdates, useUpdate } from '../state/updates'

export type Command = {
  id: string
  title: string
  /** Whether it can run right now; the palette lists only those that can. */
  enabled: (state: State) => boolean
  run: () => void
}

const always = () => true
const hasTarget = (s: State) => Boolean(activeTab(s)?.profileId)
/** Whether the front tab has somewhere to run: a database, or a linked query's sources. */
const canRun = (s: State) => {
  const tab = activeTab(s)
  return Boolean(tab?.profileId || (tab?.linked && tab.linked.length > 0))
}
const isRunning = (s: State) => activeTab(s)?.run?.status === 'running'
const engineOf = (s: State) => {
  const engine = s.profiles.find((p) => p.id === activeTab(s)?.profileId)?.engine
  return engine ? engineInfo(engine) : null
}
/** Whether the front tab's connection can have things created on it. */
const canCreateHere = (s: State) => {
  const id = activeTab(s)?.profileId
  return Boolean(id && s.profiles.find((p) => p.id === id)?.mode !== 'readOnly')
}

/** Moves focus between the front tab's editor and its results grid. */
export function toggleFocus() {
  const tab = activeTab()
  if (!tab) return
  const grid = document.querySelector<HTMLElement>('[role="grid"][aria-label="Result rows"]')
  const editor = editorFor(tab.id)
  if (grid && !grid.contains(document.activeElement)) grid.focus()
  else editor?.focus()
}

/** Focuses the navigator filter (rendered by the navigator). */
export function focusNavigatorFilter() {
  const input = document.getElementById('navigator-filter')
  if (!input) {
    if (!useApp.getState().panels.navigator) togglePanel('navigator')
    setTimeout(() => document.getElementById('navigator-filter')?.focus(), 0)
    return
  }
  input.focus()
}

export const COMMANDS: readonly Command[] = [
  {
    id: 'switch-database',
    title: 'Switch database',
    enabled: always,
    run: () => openDialog({ kind: 'switcher' }),
  },
  {
    id: 'go-to-object',
    title: 'Go to table, view or function',
    enabled: hasTarget,
    run: () => openDialog({ kind: 'goto' }),
  },
  {
    id: 'command-palette',
    title: 'Command palette',
    enabled: always,
    run: () => openDialog({ kind: 'palette' }),
  },
  { id: 'new-tab', title: 'New query tab', enabled: always, run: () => void newTab() },
  {
    id: 'new-linked-query',
    title: 'New linked query (across databases)',
    enabled: (s) => s.profiles.length > 0,
    run: () => void newLinkedTab(),
  },
  { id: 'close-tab', title: 'Close tab', enabled: (s) => s.tabs.length > 0, run: () => closeTab() },
  { id: 'reopen-tab', title: 'Reopen closed tab', enabled: (s) => s.closedTabs.length > 0, run: reopenTab },
  {
    id: 'run-statement',
    title: 'Run statement under cursor',
    enabled: (s) => canRun(s) && !isRunning(s),
    run: () => void runActive('statement'),
  },
  {
    id: 'run-all',
    title: 'Run everything',
    enabled: (s) => canRun(s) && !isRunning(s),
    run: () => void runActive('all'),
  },
  { id: 'cancel-query', title: 'Cancel running query', enabled: isRunning, run: cancelActive },
  {
    id: 'explain-statement',
    title: 'Explain the statement under the cursor',
    enabled: canRun,
    run: () => void explainActive(),
  },
  {
    id: 'format-sql',
    title: 'Format the selection, or everything',
    enabled: (s) => Boolean(activeTab(s)),
    run: () => {
      const tab = activeTab()
      if (!tab) return
      formatIn(tab.id, profileById(tab.profileId)?.engine ?? null).catch((err) =>
        say(`Could not format: ${errorText(err)}`, true),
      )
    },
  },
  {
    id: 'review-changes',
    title: 'Review and save the changes to the rows',
    enabled: (s) =>
      draftSize(activeTab(s)?.draft ?? null) > 0 || Boolean(activeTab(s)?.designer?.created === false),
    run: () => {
      if (activeTab()?.designer) reviewDesign()
      else void reviewDraft()
    },
  },
  {
    id: 'discard-changes',
    title: 'Discard the unsaved changes to the rows',
    enabled: (s) => draftSize(activeTab(s)?.draft ?? null) > 0,
    run: () => {
      const tab = activeTab()
      if (tab) askDiscardDraft(tab.id)
    },
  },
  {
    id: 'toggle-focus',
    title: 'Switch focus between the editor and the results',
    enabled: (s) => Boolean(activeTab(s)),
    run: toggleFocus,
  },
  { id: 'focus-navigator', title: 'Focus navigator filter', enabled: always, run: focusNavigatorFilter },
  {
    id: 'new-connection',
    title: 'New connection',
    enabled: always,
    run: () => openDialog({ kind: 'connection', profileId: null }),
  },
  {
    id: 'import-connections',
    title: 'Import connections from other clients (DBeaver)…',
    enabled: always,
    run: () => openDialog({ kind: 'importConnections' }),
  },
  {
    id: 'toggle-navigator',
    title: 'Show or hide the navigator',
    enabled: always,
    run: () => togglePanel('navigator'),
  },
  {
    id: 'toggle-inspector',
    title: 'Show or hide the inspector',
    enabled: always,
    run: () => togglePanel('inspector'),
  },
  ...(
    [
      ['system', 'Appearance: match the system'],
      ['light', 'Appearance: light'],
      ['dark', 'Appearance: dark'],
    ] as const
  ).map(([theme, title]) => ({
    id: `theme-${theme}`,
    title,
    enabled: (s: State) => s.theme !== theme,
    run: () => setTheme(theme),
  })),
  {
    id: 'show-chat',
    title: 'Chat with your agent',
    enabled: always,
    run: () => {
      showSide('chat')
      setTimeout(() => document.getElementById('chat-input')?.focus(), 0)
    },
  },
  {
    id: 'show-history',
    title: 'History and favourites',
    enabled: always,
    run: () => {
      showSide('history')
      setTimeout(() => document.getElementById('history-search')?.focus(), 0)
    },
  },
  {
    id: 'run-favourite',
    title: 'Search favourites and recent queries to run',
    enabled: always,
    run: () => openDialog({ kind: 'favourites' }),
  },
  {
    id: 'add-favourite',
    title: 'Add the query to favourites',
    enabled: (s) => Boolean(activeTab(s)?.sql.trim()),
    run: () => {
      const tab = activeTab()
      if (!tab) return
      const range = selectionIn(tab.id)
      void favouriteActiveTab(range ? tab.sql.slice(range.from, range.to) : null)
    },
  },
  {
    id: 'new-table',
    title: 'New table…',
    enabled: canCreateHere,
    run: () => {
      const tab = activeTab()
      if (tab?.profileId) openTableDesigner(tab.profileId, tab.database, null)
    },
  },
  {
    id: 'new-schema',
    title: 'New schema…',
    enabled: (s) => canCreateHere(s) && engineOf(s)?.schemas === true,
    run: () => {
      const tab = activeTab()
      if (tab?.profileId) newSchema(tab.profileId, tab.database)
    },
  },
  {
    id: 'new-database',
    title: 'New database…',
    enabled: (s) => canCreateHere(s) && Boolean(engineOf(s)?.databases || engineOf(s)?.fileBased),
    run: () => {
      const tab = activeTab()
      if (tab?.profileId) newDatabase(tab.profileId)
    },
  },
  {
    id: 'clear-history',
    title: 'Clear history…',
    enabled: always,
    run: () => askClearHistory(null),
  },
  {
    id: 'keyboard-shortcuts',
    title: 'Keyboard shortcuts',
    enabled: always,
    run: () => openDialog({ kind: 'shortcuts' }),
  },
  // Palette only.
  {
    id: 'disconnect',
    title: 'Disconnect this tab’s connection',
    enabled: (s) => {
      const id = activeTab(s)?.profileId
      return Boolean(id && Object.keys(s.sessions).some((k) => k.startsWith(`${id}\u0000`)))
    },
    run: () => {
      const id = activeTab()?.profileId
      if (id) void disconnectProfile(id)
    },
  },
  {
    id: 'about',
    title: 'About Quicksilver',
    enabled: always,
    run: () => openDialog({ kind: 'about' }),
  },
  {
    id: 'agents',
    title: 'AI agents (MCP)…',
    enabled: always,
    run: () => openDialog({ kind: 'agents' }),
  },
  {
    id: 'take-tour',
    title: 'Take the tour',
    enabled: always,
    run: startTour,
  },
  {
    id: 'open-sample',
    title: 'Open the sample shop database',
    enabled: always,
    run: () => void openSample(),
  },
  {
    id: 'check-updates',
    title: 'Check for updates',
    enabled: always,
    run: () => void checkForUpdate(true),
  },
  {
    id: 'update-checks-off',
    title: 'Turn automatic update checks off',
    enabled: () => useUpdate.getState().automatic,
    run: () => setAutomaticUpdates(false),
  },
  {
    id: 'update-checks-on',
    title: 'Turn automatic update checks on',
    enabled: () => !useUpdate.getState().automatic,
    run: () => setAutomaticUpdates(true),
  },
  {
    id: 'open-log-folder',
    title: 'Open the log folder',
    enabled: always,
    run: () => {
      ipc.openLogFolder().catch((err) => say(`Could not open the log folder: ${errorText(err)}`, true))
    },
  },
  {
    id: 'reload-catalog',
    title: 'Reload the database list for switching',
    enabled: always,
    run: () => void reloadCatalog(),
  },
]

export function command(id: string): Command | undefined {
  return COMMANDS.find((c) => c.id === id)
}

const platform = currentPlatform()

/**
 * Listens for shortcuts on the whole window, before anything inside it
 * sees the key. While a dialog is open, only
 * the dialog's own keys apply, except the switchers, which replace each
 * other.
 */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return
      const state = useApp.getState()
      if (state.passwordRequest) return
      const jump = tabJump(event, platform)
      if (jump !== null && !state.dialog) {
        event.preventDefault()
        const tab = state.tabs[jump]
        if (tab) useApp.setState({ activeTabId: tab.id })
        return
      }
      const found = bindingFor(event, state.overrides, platform)
      if (!found) return
      // A list can keep a command's keys for itself (Mod+Enter runs the
      // highlighted history entry, not the editor's statement).
      const local = (event.target as Element | null)?.closest?.('[data-local-commands]')
      if (local?.getAttribute('data-local-commands')?.split(' ').includes(found.id)) return
      const switcher = ['switch-database', 'go-to-object', 'command-palette', 'run-favourite']
      if (
        state.dialog &&
        !(
          switcher.includes(found.id) &&
          ['switcher', 'goto', 'palette', 'favourites'].includes(state.dialog.kind)
        )
      ) {
        return
      }
      const cmd = command(found.id)
      if (!cmd) return
      event.preventDefault()
      if (cmd.enabled(state)) cmd.run()
    }
    // Capture, so app shortcuts come before the editor's own keys: CodeMirror
    // leaves alone any key whose default was already prevented.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}
