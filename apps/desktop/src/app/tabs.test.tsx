// @vitest-environment jsdom
//
// The tab strip's right-click menu, closing several tabs at once, the
// webview's own menu kept away, and searching saved and recent queries.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boot, newTab, resetApp, setTabText, updateTab, useApp } from '../state/app'
import { databaseEntry, fakeBackend, profile } from '../test/backend'
import { App } from './App'
import { guardContextMenu } from './nativeMenu'

const pg = profile('pg', 'prod-pg')
const catalog = [databaseEntry('pg', 'quicksilver_dev')]

async function start() {
  const backend = fakeBackend({ profiles: [pg], catalog })
  await boot()
  const user = userEvent.setup()
  render(<App />)
  return { backend, user }
}

const titles = () => useApp.getState().tabs.map((t) => t.title)
const tabNamed = (name: string) =>
  screen.getAllByRole('tab').find((t) => t.getAttribute('title')?.startsWith(`${name} ·`)) as HTMLElement

/** Four tabs, A to D, with B in front. */
function fourTabs() {
  act(() => {
    for (const title of ['A', 'B', 'C', 'D']) {
      const tab = newTab({ profileId: 'pg', database: 'quicksilver_dev' }, `select '${title}'`)
      updateTab(tab.id, { title })
    }
    const b = useApp.getState().tabs.find((t) => t.title === 'B')
    if (b) useApp.setState({ activeTabId: b.id })
  })
}

beforeEach(() => resetApp())
afterEach(() => {
  cleanup()
  clearMocks()
})

describe('the tab menu', () => {
  it('closes the others, or those to one side', async () => {
    const { user } = await start()
    fourTabs()
    fireEvent.contextMenu(tabNamed('C'))
    await user.click(await screen.findByRole('menuitem', { name: 'Close tabs to the right' }))
    expect(titles()).toEqual(['A', 'B', 'C'])

    fireEvent.contextMenu(tabNamed('B'))
    await user.click(await screen.findByRole('menuitem', { name: 'Close tabs to the left' }))
    expect(titles()).toEqual(['B', 'C'])

    fireEvent.contextMenu(tabNamed('C'))
    await user.click(await screen.findByRole('menuitem', { name: 'Close others' }))
    expect(titles()).toEqual(['C'])
    // The tab the menu was for is the one left in front.
    expect(useApp.getState().tabs.find((t) => t.id === useApp.getState().activeTabId)?.title).toBe('C')
  })

  it('asks once before closing tabs with unsaved row changes', async () => {
    const { user } = await start()
    fourTabs()
    act(() => {
      for (const title of ['C', 'D']) {
        const tab = useApp.getState().tabs.find((t) => t.title === title)
        if (tab)
          updateTab(tab.id, { draft: { resultId: 1, updates: { 0: { 1: 'x' } }, deletes: [], inserts: [] } })
      }
    })
    fireEvent.contextMenu(tabNamed('A'))
    await user.click(await screen.findByRole('menuitem', { name: 'Close all' }))
    const dialog = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' })
    expect(dialog.textContent).toContain('2 of these tabs have 2 unsaved changes')
    expect(titles()).toHaveLength(4)
    await user.click(within(dialog).getByRole('button', { name: 'Close 4 tabs' }))
    expect(titles()).toEqual([])
  })

  it('duplicates a tab beside it', async () => {
    const { user } = await start()
    fourTabs()
    fireEvent.contextMenu(tabNamed('B'))
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))
    expect(titles()).toEqual(['A', 'B', 'B copy', 'C', 'D'])
    expect(useApp.getState().tabs[2]?.sql).toBe("select 'B'")
  })

  it('keeps the webview’s own menu away, but not from text fields', async () => {
    await start()
    const plain = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    const remove = guardContextMenu()
    screen.getByRole('main').dispatchEvent(plain)
    expect(plain.defaultPrevented).toBe(true)
    const field = document.getElementById('navigator-filter') as HTMLElement
    const inField = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    field.dispatchEvent(inField)
    expect(inField.defaultPrevented).toBe(false)
    remove()
  })
})

describe('searching saved queries', () => {
  it('finds recent queries by their SQL and runs them', async () => {
    const { user, backend } = await start()
    await user.keyboard('{Control>}k{/Control}')
    await user.type(await screen.findByRole('combobox'), 'quicksilver')
    await user.keyboard('{Enter}')
    const front = () => useApp.getState().tabs.find((t) => t.id === useApp.getState().activeTabId)
    for (const sql of ['select * from people', 'select count(*) from orders']) {
      act(() => setTabText(front()?.id ?? '', sql, sql.length))
      await user.keyboard('{Control>}{Shift>}{Enter}{/Shift}{/Control}')
      await waitFor(() => expect(front()?.run?.status).toBe('done'))
    }
    const runs = backend.called('run').length
    await user.keyboard('{Control>}{Shift>}l{/Shift}{/Control}')
    await screen.findByRole('combobox', { name: 'Run favourite' })
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2))
    // The search has focus (a click in jsdom lands on a panel separator).
    await user.keyboard('orders')
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    expect(screen.getByText('select count(*) from orders', { selector: 'pre' })).toBeTruthy()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(backend.called('run').length).toBe(runs + 1))
    expect(front()?.sql).toBe('select count(*) from orders')
  })
})
