// @vitest-environment jsdom
//
// Linked queries: one query across several databases. Sources are added,
// renamed and removed above the editor; runs say what each source read;
// the rows are read-only; the tab and its sources survive a restart.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  activeTab,
  aliasFor,
  boot,
  deleteProfile,
  errorText,
  explainActive,
  newLinkedTab,
  newTab,
  resetApp,
  runActive,
  select,
  setTabText,
  showSide,
  useApp,
} from '../state/app'
import { loadLinks, resetLinks, useLinks } from '../state/links'
import { databaseEntry, fakeBackend, profile } from '../test/backend'
import { App } from './App'

const pg = profile('pg', 'Prod PG')
const notes = profile('notes', 'notes', { engine: 'sqlite', host: null, port: null, database: null })
const catalog = [databaseEntry('pg', 'quicksilver_dev'), databaseEntry('notes', 'main')]

async function start() {
  const backend = fakeBackend({ profiles: [pg, notes], catalog })
  await boot()
  const user = userEvent.setup()
  render(<App />)
  return { backend, user }
}

const sources = () => activeTab()?.linked?.map((l) => l.alias)

beforeEach(() => {
  resetApp()
  resetLinks()
})
afterEach(() => {
  cleanup()
  clearMocks()
})

describe('aliases', () => {
  it('are plain lower-case SQL names', () => {
    expect(aliasFor('Prod DB (eu-west)')).toBe('prod_db_eu_west')
    expect(aliasFor('2024 archive')).toBe('_2024_archive')
    expect(aliasFor('——')).toBe('source')
  })
})

describe('a linked query tab', () => {
  it('starts from the front tab and adds sources with the picker', async () => {
    const { user } = await start()
    act(() => {
      newTab({ profileId: 'pg', database: 'quicksilver_dev' })
    })
    await user.click(screen.getByRole('button', { name: 'New linked query, across databases' }))
    expect(activeTab()?.title).toBe('Linked query')
    // Named after the connection, since it reads the connection's own database.
    expect(sources()).toEqual(['prod_pg'])
    expect(screen.getByText('LINKED · READ-ONLY')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '+ Add source' }))
    const picker = await screen.findByRole('dialog')
    expect(within(picker).getByText('added as prod_pg')).toBeTruthy()
    await user.click(within(picker).getByText('notes / main'))
    expect(sources()).toEqual(['prod_pg', 'notes'])
    const bar = screen.getByRole('toolbar', { name: 'Sources' })
    expect(within(bar).getByRole('button', { name: 'Remove notes' })).toBeTruthy()
  })

  it('renames a source only to a plain, unused name', async () => {
    const { user } = await start()
    act(() => {
      newLinkedTab([
        { profileId: 'pg', database: null, alias: 'prod' },
        { profileId: 'notes', database: null, alias: 'notes' },
      ])
    })
    await user.click(screen.getByRole('button', { name: 'prod' }))
    // Typed only: in jsdom a click lands on the panel separator (see AGENTS.md).
    const input = screen.getByRole('textbox', { name: 'Name for Prod PG' }) as HTMLInputElement
    expect(document.activeElement).toBe(input)
    await user.keyboard('Bad-Name{Enter}')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(input)
    expect(sources()).toEqual(['prod', 'notes'])

    input.select()
    await user.keyboard('notes{Enter}')
    expect(screen.getByRole('alert').textContent).toContain('already names another source')

    input.select()
    await user.keyboard('live{Enter}')
    expect(sources()).toEqual(['live', 'notes'])
  })

  it('runs across its sources and says what each one read', async () => {
    const { backend, user } = await start()
    act(() => {
      const tab = newLinkedTab([
        { profileId: 'pg', database: 'quicksilver_dev', alias: 'prod' },
        { profileId: 'notes', database: null, alias: 'notes' },
      ])
      setTabText(tab.id, 'select * from prod.public.people p join notes.main.flags f on f.id = p.id', 10)
    })
    await user.click(screen.getByRole('button', { name: /^Run ⌘|^Run Ctrl|^Run$/ }))
    await waitFor(() => expect(activeTab()?.run?.status).toBe('done'))

    // Every source connected first (asking for a password there), then the
    // sources opened together.
    expect(backend.called('connect_profile').map((c) => c.args.id)).toEqual(['pg', 'notes'])
    expect(backend.called('open_linked')[0]?.args.sources).toEqual([
      { profileId: 'pg', database: 'quicksilver_dev', alias: 'prod' },
      { profileId: 'notes', database: null, alias: 'notes' },
    ])
    const run = backend.called('run_linked')[0]
    expect(run?.args.rowCap).toBe(100_000)
    const status = screen.getByRole('status')
    expect(status.textContent).toContain('prod 1,204')
    expect(status.textContent).toContain('notes 48')
    expect(within(status).getByText('prod 1,204').getAttribute('title')).toContain('SELECT "id"')

    const result = activeTab()?.run?.results[0]
    await waitFor(() =>
      expect(result && activeTab()?.run?.results[0]?.edit?.reason).toContain('several databases'),
    )

    // Running again reuses the open sources.
    await act(() => runActive('statement'))
    await waitFor(() => expect(backend.called('run_linked')).toHaveLength(2))
    expect(backend.called('open_linked')).toHaveLength(1)
  })

  it('explains with the statements each source would be sent', async () => {
    const { user } = await start()
    act(() => {
      const tab = newLinkedTab([
        { profileId: 'pg', database: null, alias: 'prod' },
        { profileId: 'notes', database: null, alias: 'notes' },
      ])
      setTabText(tab.id, 'select * from prod.public.people', 5)
    })
    await act(() => explainActive())
    const sent = await screen.findByRole('list', { name: 'What each source is sent' })
    expect(within(sent).getByText('SELECT "id", "name" FROM "public"."people"')).toBeTruthy()
    expect(within(sent).getByText('not read by this query')).toBeTruthy()
    await user.click(screen.getByText('Query engine plan'))
    expect(screen.getByText(/HashJoinExec/)).toBeTruthy()
  })

  it('needs a source before it runs', async () => {
    await start()
    act(() => {
      const tab = newLinkedTab([])
      setTabText(tab.id, 'select 1', 3)
    })
    await act(() => runActive('statement'))
    expect(errorText(activeTab()?.run?.error)).toContain('Add a source first')
  })

  it('loses a deleted connection from its sources, and comes back after a restart', async () => {
    const { backend } = await start()
    act(() => {
      newLinkedTab([
        { profileId: 'pg', database: null, alias: 'prod' },
        { profileId: 'notes', database: null, alias: 'notes' },
      ])
    })
    await act(() => deleteProfile('notes'))
    expect(sources()).toEqual(['prod'])
    const saved = backend.called('save_buffer').at(-1)?.args.buffer as { linked: unknown }
    expect(saved.linked).toEqual([{ profileId: 'pg', database: null, alias: 'prod' }])

    cleanup()
    resetApp()
    await boot()
    const tab = useApp.getState().tabs[0]
    expect(tab?.linked).toEqual([{ profileId: 'pg', database: null, alias: 'prod' }])
  })

  it('offers to remember a join across sources, then lists it', async () => {
    const { backend, user } = await start()
    act(() => {
      const tab = newLinkedTab([
        { profileId: 'pg', database: 'quicksilver_dev', alias: 'prod' },
        { profileId: 'notes', database: null, alias: 'notes' },
      ])
      setTabText(
        tab.id,
        'select * from prod.public.people p join notes.main.flags f on f.person_id = p.id',
        5,
      )
    })
    await act(() => runActive('all'))
    const bar = await screen.findByRole('toolbar', { name: 'Sources' })
    expect(await within(bar).findByText('notes.main.flags.person_id = prod.public.people.id')).toBeTruthy()
    await user.click(within(bar).getByRole('button', { name: 'Remember' }))
    await waitFor(() => expect(useLinks.getState().links).toHaveLength(1))
    expect(backend.called('save_link')[0]?.args).toEqual({
      from: { profileId: 'notes', database: null, schema: 'main', table: 'flags', column: 'person_id' },
      to: { profileId: 'pg', database: 'quicksilver_dev', schema: 'public', table: 'people', column: 'id' },
    })
    // Remembered: no longer offered after another run, and counted.
    await act(() => runActive('all'))
    await waitFor(() => expect(within(bar).queryByText(/Remember this join/)).toBeNull())
    await user.click(within(bar).getByRole('button', { name: /1 link/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Links' })
    await user.click(within(dialog).getByRole('button', { name: 'Forget' }))
    await waitFor(() => expect(useLinks.getState().links).toHaveLength(0))
  })

  it('follows a selected row through a link to the rows it points at', async () => {
    const { backend } = await start()
    await act(async () => {
      // A link from prod-pg's people.id to the notes file's flags.person_id.
      await import('../ipc/store').then((store) =>
        store.saveLink(
          { profileId: 'pg', database: 'quicksilver_dev', schema: 'public', table: 'people', column: 'id' },
          { profileId: 'notes', database: null, schema: 'main', table: 'flags', column: 'person_id' },
        ),
      )
      await loadLinks()
    })
    act(() => {
      const tab = newTab({ profileId: 'pg', database: 'quicksilver_dev' })
      setTabText(tab.id, 'select * from people', 5)
      showSide('inspector')
    })
    await act(() => runActive('all'))
    await waitFor(() => expect(activeTab()?.run?.results[0]?.edit?.table).toBe('people'))
    const run = activeTab()?.run
    act(() => select({ kind: 'row', columns: run?.results[0]?.columns ?? [], row: ['2', 'b'] }))
    const linked = await screen.findByRole('region', { name: 'Linked rows' })
    expect(within(linked).getByText('where person_id = 2')).toBeTruthy()
    const before = useApp.getState().tabs.length
    await act(async () => {
      within(linked).getByRole('button').click()
    })
    await waitFor(() => expect(useApp.getState().tabs.length).toBe(before + 1))
    expect(backend.called('filter_query').at(-1)?.args).toMatchObject({
      engine: 'sqlite',
      schema: 'main',
      table: 'flags',
      filter: `"person_id" = '2'`,
    })
    expect(activeTab()?.profileId).toBe('notes')
  })

  it('shows its sources at the top of the navigator, by their names', async () => {
    await start()
    expect(screen.queryByTestId('linked-sources')).toBeNull()
    act(() => {
      newLinkedTab([
        { profileId: 'pg', database: 'quicksilver_dev', alias: 'prod' },
        { profileId: 'notes', database: null, alias: 'notes' },
      ])
    })
    const sources = await screen.findByTestId('linked-sources')
    expect(within(sources).getByText('prod')).toBeTruthy()
    expect(within(sources).getByText('Prod PG / quicksilver_dev')).toBeTruthy()
    // Each with its database's tree, from the same nodes as below.
    expect(within(sources).getAllByRole('treeitem').length).toBeGreaterThanOrEqual(2)
  })
})
