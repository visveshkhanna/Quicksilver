// Right-click menus for a tab and for the SQL editor.

import * as Menu from '@radix-ui/react-context-menu'
import type { ReactNode } from 'react'
import { command } from '../../app/commands'
import { MenuContent, MenuItem, MenuSeparator } from '../../app/menu'
import { keysFor } from '../../keymap/keymap'
import { copyText, readText } from '../../lib/clipboard'
import {
  activateTab,
  closeTab,
  closeTabs,
  duplicateTab,
  errorText,
  say,
  type Tab,
  tabsBeside,
  useApp,
} from '../../state/app'
import { favouriteActiveTab } from '../../state/favourites'
import { editorFor } from '../editor/registry'

const keys = (id: string) => keysFor(id, useApp.getState().overrides) || undefined

/** Runs app command `id` if it can run now. */
function run(id: string) {
  const cmd = command(id)
  if (cmd?.enabled(useApp.getState())) cmd.run()
}

/** What a tab's right-click menu offers. */
export function TabMenu({
  tab,
  onRename,
  children,
}: {
  tab: Tab
  onRename: () => void
  children: ReactNode
}) {
  const tabs = useApp((s) => s.tabs)
  const at = tabs.findIndex((t) => t.id === tab.id)
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <MenuContent>
        <MenuItem onSelect={() => closeTab(tab.id)} keys={keys('close-tab')}>
          Close
        </MenuItem>
        <MenuItem disabled={tabs.length < 2} onSelect={() => closeTabs(tabsBeside(tab.id, 'others'), tab.id)}>
          Close others
        </MenuItem>
        <MenuItem disabled={at <= 0} onSelect={() => closeTabs(tabsBeside(tab.id, 'left'), tab.id)}>
          Close tabs to the left
        </MenuItem>
        <MenuItem
          disabled={at >= tabs.length - 1}
          onSelect={() => closeTabs(tabsBeside(tab.id, 'right'), tab.id)}
        >
          Close tabs to the right
        </MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => closeTabs(tabsBeside(tab.id, 'all'))}>Close all</MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={onRename}>Rename…</MenuItem>
        <MenuItem disabled={Boolean(tab.designer)} onSelect={() => duplicateTab(tab.id)}>
          Duplicate
        </MenuItem>
        <MenuItem
          disabled={Boolean(tab.designer) || tab.sql.trim() === ''}
          onSelect={() => {
            activateTab(tab.id)
            void favouriteActiveTab(null)
          }}
        >
          Add to favourites
        </MenuItem>
        <MenuItem
          disabled={Boolean(tab.designer) || tab.sql.trim() === ''}
          onSelect={() =>
            copyText(tab.sql).then(
              () => say('Copied the tab’s SQL'),
              (err) => say(`Could not copy: ${errorText(err)}`, true),
            )
          }
        >
          Copy SQL
        </MenuItem>
      </MenuContent>
    </Menu.Root>
  )
}

/** The SQL editor's right-click menu: running, editing and the clipboard. */
export function EditorMenu({ tabId, children }: { tabId: string; children: ReactNode }) {
  const view = () => editorFor(tabId)
  const selected = () => {
    const v = view()
    const range = v?.state.selection.main
    return v && range && !range.empty ? v.state.sliceDoc(range.from, range.to) : ''
  }
  const replace = (text: string) => {
    const v = view()
    if (!v) return
    v.dispatch(v.state.replaceSelection(text))
    v.focus()
  }
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{children}</Menu.Trigger>
      <MenuContent>
        <MenuItem onSelect={() => run('run-statement')} keys={keys('run-statement')}>
          Run statement
        </MenuItem>
        <MenuItem onSelect={() => run('run-all')} keys={keys('run-all')}>
          Run everything
        </MenuItem>
        <MenuItem onSelect={() => run('explain-statement')} keys={keys('explain-statement')}>
          Explain
        </MenuItem>
        <MenuItem onSelect={() => run('format-sql')} keys={keys('format-sql')}>
          Format
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          keys="Mod+X"
          onSelect={() => {
            const text = selected()
            if (text)
              copyText(text).then(
                () => replace(''),
                (err) => say(`Could not cut: ${errorText(err)}`, true),
              )
          }}
        >
          Cut
        </MenuItem>
        <MenuItem
          keys="Mod+C"
          onSelect={() => {
            const text = selected()
            if (text) copyText(text).catch((err) => say(`Could not copy: ${errorText(err)}`, true))
          }}
        >
          Copy
        </MenuItem>
        <MenuItem
          keys="Mod+V"
          onSelect={() =>
            readText().then(
              (text) => replace(text),
              (err) => say(`Could not paste: ${errorText(err)}`, true),
            )
          }
        >
          Paste
        </MenuItem>
        <MenuItem
          keys="Mod+A"
          onSelect={() => {
            const v = view()
            if (!v) return
            v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } })
            v.focus()
          }}
        >
          Select all
        </MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={() => void favouriteActiveTab(selected() || null)}>Add to favourites</MenuItem>
        <MenuItem onSelect={() => run('show-history')} keys={keys('show-history')}>
          Show history
        </MenuItem>
      </MenuContent>
    </Menu.Root>
  )
}
