// @vitest-environment jsdom
//
// Creating a schema from the navigator and a table in the designer: each
// shows the SQL Rust generates, is reviewed, and then created. A read-only
// connection offers neither.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boot, resetApp, reveal, useApp } from '../state/app'
import { openTableDesigner } from '../state/create'
import { databaseEntry, fakeBackend, profile } from '../test/backend'
import { App } from './App'

const catalog = [databaseEntry('pg', 'quicksilver_dev')]

async function start(mode: 'readWrite' | 'readOnly' = 'readWrite') {
  const backend = fakeBackend({ profiles: [profile('pg', 'prod-pg', { mode })], catalog })
  await boot()
  const user = userEvent.setup()
  render(<App />)
  return { backend, user }
}

const tree = () => screen.getByRole('tree')
const row = (name: string) => within(tree()).findByText(name, { selector: '[role=treeitem] *' })

const front = () => {
  const s = useApp.getState()
  return s.tabs.find((t) => t.id === s.activeTabId)
}

beforeEach(() => resetApp())
afterEach(() => {
  cleanup()
  clearMocks()
})

describe('creating', () => {
  it('makes a schema by name, after showing and reviewing its SQL', async () => {
    const { user, backend } = await start()
    await act(() => reveal({ kind: 'database', profileId: 'pg', database: 'quicksilver_dev' }))
    fireEvent.contextMenu(await row('quicksilver_dev'))
    await user.click(await screen.findByRole('menuitem', { name: 'New schema…' }))
    const dialog = await screen.findByRole('dialog', { name: 'New schema' })
    await user.keyboard('reports')
    await waitFor(() => expect(dialog.textContent).toContain('CREATE SCHEMA "reports";'))
    await user.keyboard('{Enter}')
    const review = await screen.findByRole('dialog', { name: 'Create schema reports' })
    expect(backend.called('create_object')).toHaveLength(0)
    await user.click(within(review).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(backend.called('create_object')).toHaveLength(1))
    expect(backend.called('create_object')[0]?.args.object).toEqual({ kind: 'schema', name: 'reports' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('designs a table in a tab and creates it with Mod+S', async () => {
    const { user, backend } = await start()
    act(() => openTableDesigner('pg', 'quicksilver_dev', 'sales'))
    const name = await screen.findByRole('textbox', { name: 'Table name' })
    expect(front()?.title).toBe('New table')
    // Nothing to create until it has a name; the preview says why.
    const preview = screen.getByRole('complementary', { name: 'SQL preview' })
    await waitFor(() => expect(preview.textContent).toContain('the table needs a name'))
    // The name has focus (a click in jsdom lands on a panel separator).
    expect(document.activeElement).toBe(name)
    await user.keyboard('invoices')
    await user.click(screen.getByRole('button', { name: '+ Add column' }))
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Column 2 name'))
    await user.keyboard('amount')
    await waitFor(() =>
      expect(preview.textContent).toContain(
        'CREATE TABLE "sales"."invoices" ("id" bigint generated always as identity, "amount" text)',
      ),
    )

    // An index on the new column.
    await user.click(screen.getByRole('button', { name: '+ Add index' }))
    await user.click(
      within(screen.getByRole('group', { name: 'Index 1 columns' })).getByRole('button', { name: 'amount' }),
    )
    await waitFor(() => expect(preview.textContent).toContain('CREATE INDEX ON "invoices" (amount)'))

    await user.keyboard('{Control>}s{/Control}')
    const review = await screen.findByRole('dialog', { name: 'Create table invoices' })
    expect(review.textContent).toContain('2 statements will run in one transaction')
    await user.click(within(review).getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(backend.called('create_object')).toHaveLength(1))
    const sent = backend.called('create_object')[0]?.args.object as {
      design: { name: string; columns: unknown[] }
    }
    expect(sent.design.name).toBe('invoices')
    expect(sent.design.columns).toHaveLength(2)
    expect(await screen.findByRole('button', { name: 'Open table' })).toBeTruthy()
    expect(front()?.title).toBe('invoices')
  })

  it('offers nothing to create on a read-only connection', async () => {
    const { user } = await start('readOnly')
    await act(() => reveal({ kind: 'database', profileId: 'pg', database: 'quicksilver_dev' }))
    fireEvent.contextMenu(await row('quicksilver_dev'))
    const item = await screen.findByRole('menuitem', { name: 'New schema (read-only)' })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    await user.keyboard('{Escape}')
    act(() => openTableDesigner('pg', 'quicksilver_dev', 'sales'))
    expect(front()?.designer ?? null).toBeNull()
  })
})
