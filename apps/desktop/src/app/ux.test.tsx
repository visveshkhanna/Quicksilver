// @vitest-environment jsdom
//
// Everyday rough edges: connections that drop or will not open, passwords
// the server refuses, throwing away row changes, naming tabs, the empty
// workspace, a new connection, and an empty result.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatMs } from '../lib/target'
import {
  askDeleteProfile,
  boot,
  newTab,
  resetApp,
  setTabText,
  setTheme,
  toggleDeleteRows,
  useApp,
} from '../state/app'
import { addFavourite } from '../state/favourites'
import { databaseEntry, fakeBackend, profile } from '../test/backend'
import { App } from './App'

const pg = profile('pg', 'prod-pg')
const catalog = [databaseEntry('pg', 'quicksilver_dev')]

async function start(options: Parameters<typeof fakeBackend>[0] = { profiles: [pg], catalog }) {
  const backend = fakeBackend(options)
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

/** A tab on prod-pg with `sql` in it, run once. */
async function ran(user: ReturnType<typeof userEvent.setup>, sql = 'select 1') {
  await user.keyboard('{Control>}k{/Control}')
  await user.type(await screen.findByRole('combobox'), 'quicksilver')
  await user.keyboard('{Enter}')
  act(() => setTabText(front().id, sql, sql.length))
  await user.keyboard('{Control>}{Enter}{/Control}')
  await waitFor(() => expect(front().run?.status).toBe('done'))
}

beforeEach(() => resetApp())
afterEach(() => {
  cleanup()
  clearMocks()
})

describe('connections', () => {
  it('reconnects after the server closed the session', async () => {
    const { user, backend } = await start()
    await ran(user)
    backend.dropSessions()
    await user.keyboard('{Control>}{Enter}{/Control}')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The connection was closed')
    // The dead session is forgotten, so running again opens a new one.
    expect(Object.keys(useApp.getState().sessions)).toHaveLength(0)
    await user.click(within(alert).getByRole('button', { name: 'Reconnect and run' }))
    await waitFor(() => expect(front().run?.status).toBe('done'))
    expect(backend.called('connect_profile')).toHaveLength(2)
  })

  it('shows a failure to connect in the results, with Try again', async () => {
    await start({ profiles: [profile('bad', 'broken', { host: 'unreachable.example' })], catalog: [] })
    const user = userEvent.setup()
    await user.keyboard('{Control>}k{/Control}')
    await user.type(await screen.findByRole('combobox'), 'broken')
    await user.keyboard('{Enter}')
    act(() => setTabText(front().id, 'select 1', 8))
    await user.keyboard('{Control>}{Enter}{/Control}')
    const text = await screen.findByText(/Could not connect to broken: could not connect to server/)
    const alert = text.closest('[role="alert"]') as HTMLElement
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(within(alert).getByRole('button', { name: 'Copy' })).toBeTruthy()
  })

  it('asks again, saying why, when the password is refused', async () => {
    const { user } = await start({ profiles: [pg], catalog, needsPassword: new Set(['pg']) })
    await user.keyboard('{Control>}k{/Control}')
    await user.type(await screen.findByRole('combobox'), 'quicksilver')
    await user.keyboard('{Enter}')
    let ask = await screen.findByRole('dialog', { name: 'Password for prod-pg' })
    await user.type(within(ask).getByLabelText('Password'), 'wrong{Enter}')
    ask = await screen.findByRole('dialog', { name: 'Password for prod-pg' })
    expect(within(ask).getByRole('alert').textContent).toContain('password authentication failed')
    await user.type(within(ask).getByLabelText('Password'), 'right{Enter}')
    await waitFor(() => expect(Object.keys(useApp.getState().sessions).length).toBeGreaterThan(0))
  })

  it('opens a tab on a connection once it is created', async () => {
    const { user } = await start({ profiles: [], catalog: [] })
    await user.keyboard('{Control>}{Shift>}n{/Shift}{/Control}')
    const form = await screen.findByRole('dialog', { name: 'New connection' })
    await user.type(within(form).getByLabelText('Name'), 'fresh')
    await user.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(useApp.getState().tabs).toHaveLength(1))
    const id = useApp.getState().profiles[0]?.id
    expect(front().profileId).toBe(id)
    expect(useApp.getState().current).toBe(`c:${id}`)
  })
})

describe('dialogs', () => {
  it('close with the cross in their header', async () => {
    const { user } = await start()
    await user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    await user.keyboard('About Quicksilver')
    await user.keyboard('{Enter}')
    const about = await screen.findByRole('dialog', { name: 'About Quicksilver' })
    act(() => within(about).getByRole('button', { name: 'Close' }).focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'About Quicksilver' })).toBeNull())
  })
})

describe('deleting a connection', () => {
  it('says what goes with it, then closes its tabs and forgets its favourites and history', async () => {
    const { user, backend } = await start({ profiles: [pg, profile('other', 'other-pg')], catalog })
    act(() => void newTab({ profileId: 'pg', database: 'quicksilver_dev' }, 'select 1'))
    act(() => void newTab({ profileId: 'pg', database: null }, 'select 2'))
    act(() => void newTab({ profileId: 'other', database: null }, 'select 3'))
    await act(() => addFavourite('select 1', 'pg', null, 'mine'))
    await act(() => askDeleteProfile('pg'))
    const confirm = await screen.findByRole('dialog', { name: 'Delete prod-pg?' })
    expect(confirm.textContent).toContain('2 open tabs (closed) and 1 favourite.')
    act(() => within(confirm).getByRole('button', { name: 'Delete connection' }).focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(backend.called('delete_profile')).toHaveLength(1))
    await waitFor(() => expect(useApp.getState().tabs.map((t) => t.sql)).toEqual(['select 3']))
    expect(useApp.getState().favourites).toEqual([])
    expect(useApp.getState().profiles.map((p) => p.id)).toEqual(['other'])
  })
})

describe('tabs and results', () => {
  it('asks before Discard throws row changes away', async () => {
    const { user } = await start()
    await ran(user)
    const result = front().run?.results[0]
    if (!result) throw new Error('no result')
    act(() => toggleDeleteRows(front().id, result.resultId, [0]))
    await user.click(await screen.findByRole('button', { name: 'Discard' }))
    const ask = await screen.findByRole('dialog', { name: 'Discard unsaved changes?' })
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }))
    expect(front().draft).not.toBeNull()
    expect(screen.getByText('unsaved changes', { exact: false })).toBeTruthy()
  })

  it('renames a tab with a double-click', async () => {
    const { user } = await start()
    await ran(user)
    const strip = screen.getByRole('tablist', { name: 'Query tabs' })
    await user.dblClick(within(strip).getByRole('tab', { selected: true }))
    // The name is selected, so typing replaces it.
    expect(document.activeElement).toBe(screen.getByLabelText('Tab name'))
    await user.keyboard('Monthly report{Enter}')
    expect(front().title).toBe('Monthly report')
  })

  it('offers commands from the empty workspace', async () => {
    const { user } = await start()
    await user.click(screen.getByRole('button', { name: /New query tab.*Ctrl/ }))
    expect(useApp.getState().tabs).toHaveLength(1)
  })

  it('names tabs by where they differ: nothing, the database, or both', async () => {
    const { user } = await start({
      profiles: [pg],
      catalog: [databaseEntry('pg', 'quicksilver_dev'), databaseEntry('pg', 'analytics')],
    })
    await ran(user)
    const strip = screen.getByRole('tablist', { name: 'Query tabs' })
    const tab = () => within(strip).getByRole('tab', { selected: true })
    // One tab on one database: no location.
    expect(tab().textContent).not.toContain('quicksilver_dev')
    act(() => newTab({ profileId: 'pg', database: 'analytics' }))
    expect(tab().textContent).toContain('analytics')
    expect(tab().textContent).not.toContain('prod-pg')
  })

  it('switches between light and dark, and remembers it', async () => {
    const { user, backend } = await start()
    // Radix menus open from the keyboard in jsdom.
    act(() => screen.getByRole('button', { name: 'Appearance' }).focus())
    await user.keyboard('{Enter}')
    await user.click(await screen.findByRole('menuitem', { name: /Dark/ }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(backend.called('set_layout').some((c) => c.args.key === 'theme' && c.args.value === 'dark')).toBe(
      true,
    )
    act(() => setTheme('light'))
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('formats durations for people', () => {
    expect(formatMs(0.4321)).toBe('0.4 ms')
    expect(formatMs(12.346)).toBe('12 ms')
    expect(formatMs(1250)).toBe('1.25 s')
    expect(formatMs(125_000)).toBe('2 min 5 s')
  })
})

describe('damaged password files', () => {
  it('says once that saved passwords will be asked for again, for both files', async () => {
    const kept = (file: string) => ({
      kind: 'recovered' as const,
      file: `/data/${file}`,
      keptAs: `/data/${file}.corrupt-1`,
      reason: file.endsWith('key') ? 'it is not a key' : 'its key could not be read',
    })
    const { user } = await start({
      profiles: [pg],
      catalog,
      notices: [kept('passwords.key'), kept('passwords.json')],
    })
    const notice = await screen.findByText(/Saved passwords could not be read \(it is not a key\)/)
    await user.click(notice)
    expect(screen.queryByText(/Saved passwords could not be read/)).toBeNull()
    expect(useApp.getState().notices).toEqual([])
  })
})
