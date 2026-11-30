// @vitest-environment jsdom
//
// The History panel and favourites: runs listed and grouped, searched and
// filtered, opened and run again from the keyboard, starred, named,
// reordered and removed, and run from the Run favourite picker.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boot, resetApp, setTabText, useApp } from '../state/app'
import { databaseEntry, fakeBackend, profile } from '../test/backend'
import { App } from './App'

const pg = profile('pg', 'prod-pg')
const catalog = [databaseEntry('pg', 'quicksilver_dev')]

type User = ReturnType<typeof userEvent.setup>

async function start() {
  const backend = fakeBackend({ profiles: [pg], catalog })
  await boot()
  const user = userEvent.setup()
  render(<App />)
  return { backend, user }
}

const front = () => {
  const s = useApp.getState()
  const tab = s.tabs.find((t) => t.id === s.activeTabId)
  if (!tab) throw new Error('no front tab')
  return tab
}

/** Runs each of `scripts` in a tab on prod-pg / quicksilver_dev. */
async function run(user: User, ...scripts: string[]) {
  await user.keyboard('{Control>}k{/Control}')
  await user.type(await screen.findByRole('combobox'), 'quicksilver')
  await user.keyboard('{Enter}')
  for (const sql of scripts) {
    act(() => setTabText(front().id, sql, sql.length))
    await user.keyboard('{Control>}{Shift>}{Enter}{/Shift}{/Control}')
    await waitFor(() => expect(front().run?.status).toMatch(/done|failed/))
  }
}

/** Opens the History panel with its shortcut. */
async function history(user: User) {
  await user.keyboard('{Control>}{Shift>}h{/Shift}{/Control}')
  const panel = await screen.findByRole('complementary', { name: 'History' })
  await waitFor(() => expect(document.activeElement?.id).toBe('history-search'))
  return panel
}

const options = (panel: HTMLElement) => within(panel).queryAllByRole('option')

beforeEach(() => resetApp())
afterEach(() => {
  cleanup()
  clearMocks()
})

describe('history', () => {
  it('lists runs newest first, identical ones once with a count', async () => {
    const { user } = await start()
    await run(user, 'select 1', 'select 2', 'select 1')
    const panel = await history(user)
    await waitFor(() => expect(options(panel)).toHaveLength(2))
    const [first, second] = options(panel)
    expect(first?.textContent).toContain('select 1')
    expect(first?.textContent).toContain('×2')
    expect(second?.textContent).toContain('select 2')
    expect(within(panel).getByRole('region', { name: 'Today' })).toBeTruthy()
  })

  it('searches, and shows only failed runs on request', async () => {
    const { user } = await start()
    await run(user, 'select name from people', 'select error', 'select 3')
    const panel = await history(user)
    await waitFor(() => expect(options(panel)).toHaveLength(3))
    // Typed straight into the search, which has focus (a click in jsdom lands on a panel separator).
    await user.keyboard('people')
    await waitFor(() => expect(options(panel)).toHaveLength(1))
    await user.keyboard('{Escape}')
    await user.click(within(panel).getByRole('button', { name: 'Failed only' }))
    await waitFor(() => expect(options(panel)).toHaveLength(1))
    expect(options(panel)[0]?.textContent).toContain('failed')
  })

  it('opens a run in a new tab with Enter, and runs it with Mod+Enter', async () => {
    const { user, backend } = await start()
    await run(user, 'select 42')
    const panel = await history(user)
    await waitFor(() => expect(options(panel)).toHaveLength(1))
    const before = useApp.getState().tabs.length
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(useApp.getState().tabs.length).toBe(before + 1))
    expect(front().sql).toBe('select 42')
    expect(front().database).toBe('quicksilver_dev')
    expect(front().run).toBeNull()

    const runs = backend.called('run').length
    within(panel).getByRole('listbox', { name: 'Queries' }).focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() => expect(backend.called('run').length).toBe(runs + 1))
    expect(useApp.getState().tabs.length).toBe(before + 2)
  })

  it('asks before clearing, and keeps favourites', async () => {
    const { user } = await start()
    await run(user, 'select 1', 'select 2')
    const panel = await history(user)
    await waitFor(() => expect(options(panel)).toHaveLength(2))
    await user.keyboard('{ArrowDown}f')
    await user.keyboard('{Enter}')
    await user.click(within(panel).getByRole('button', { name: 'Clear…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Clear history' })
    await user.click(within(dialog).getByRole('button', { name: 'Clear history' }))
    await waitFor(() => expect(options(panel)).toHaveLength(1))
    expect(within(panel).getByRole('region', { name: 'Favourites' })).toBeTruthy()
  })
})

describe('favourites', () => {
  it('stars a run with F and names it in place', async () => {
    const { user, backend } = await start()
    await run(user, 'select count(*) from people')
    const panel = await history(user)
    await waitFor(() => expect(options(panel)).toHaveLength(1))
    await user.keyboard('{ArrowDown}f')
    const name = await within(panel).findByRole('textbox', { name: 'Favourite name' })
    expect((name as HTMLInputElement).value).toBe('select count(*) from people')
    await user.keyboard('{Control>}a{/Control}People count{Enter}')
    const favourites = await within(panel).findByRole('region', { name: 'Favourites' })
    await waitFor(() => expect(favourites.textContent).toContain('People count'))
    const saves = backend.called('save_query')
    expect(saves.at(-1)?.args.fields).toMatchObject({
      name: 'People count',
      profileId: 'pg',
      database: 'quicksilver_dev',
    })
    // Its run is marked as a favourite too.
    const runs = within(panel).getByRole('region', { name: 'Today' })
    expect(within(runs).getByRole('button', { name: 'Already a favourite' })).toBeTruthy()
  })

  it('moves with Alt+arrows and is removed after asking', async () => {
    const { user, backend } = await start()
    await run(user, 'select 1', 'select 2')
    const panel = await history(user)
    await waitFor(() => expect(options(panel)).toHaveLength(2))
    // Star both: the newest favourite goes first.
    await user.keyboard('{ArrowDown}f{Enter}')
    await user.keyboard('{End}f{Enter}')
    const names = () => useApp.getState().favourites.map((f) => f.sql)
    await waitFor(() => expect(names()).toEqual(['select 1', 'select 2']))
    within(panel).getByRole('listbox', { name: 'Queries' }).focus()
    await user.keyboard('{Home}{Alt>}{ArrowDown}{/Alt}')
    await waitFor(() => expect(names()).toEqual(['select 2', 'select 1']))
    expect(backend.called('reorder_queries').at(-1)?.args.ids).toHaveLength(2)

    await user.keyboard('{Delete}')
    const dialog = await screen.findByRole('dialog', { name: 'Remove favourite' })
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(names()).toEqual(['select 2']))
  })

  it('runs from the picker and counts the run', async () => {
    const { user, backend } = await start()
    await run(user, 'select 7')
    const panel = await history(user)
    await waitFor(() => expect(options(panel)).toHaveLength(1))
    await user.keyboard('{ArrowDown}f')
    await user.keyboard('{Control>}a{/Control}Seven{Enter}')
    await waitFor(() => expect(useApp.getState().favourites[0]?.name).toBe('Seven'))

    const runs = backend.called('run').length
    await user.keyboard('{Control>}{Shift>}l{/Shift}{/Control}')
    await user.type(await screen.findByRole('combobox', { name: 'Run favourite' }), 'sev')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(backend.called('run').length).toBe(runs + 1))
    expect(front().title).toBe('Seven')
    expect(backend.called('query_ran')).toHaveLength(1)
    await waitFor(() =>
      expect(within(panel).getByRole('region', { name: 'Favourites' }).textContent).toContain('1×'),
    )
  })
})
