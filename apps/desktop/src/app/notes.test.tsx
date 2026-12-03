// @vitest-environment jsdom
//
// Notes: written in the Inspector for a connection or table, and suggested
// by agents, waiting in Chat and the Inspector until kept or dismissed.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Note } from '../ipc/store'
import { boot, resetApp, select, showSide } from '../state/app'
import { resetChat } from '../state/chat'
import { noteSuggested, resetNotes, useNotes } from '../state/notes'
import { databaseEntry, fakeBackend, profile } from '../test/backend'
import { App } from './App'

const pg = profile('pg', 'prod-pg')
const orders = {
  kind: 'object' as const,
  profileId: 'pg',
  database: 'quicksilver_dev',
  schema: 'sales',
  object: { name: 'orders', kind: 'table' as const },
}

const suggestion: Note = {
  id: 90,
  profileId: 'pg',
  database: null,
  subject: 'sales.orders.status',
  text: 'Status 3 means refunded.',
  source: 'Claude Code',
  kept: false,
  createdMs: 1,
  updatedMs: 1,
}

async function start(notes: Note[] = []) {
  const backend = fakeBackend({ profiles: [pg], catalog: [databaseEntry('pg', 'quicksilver_dev')], notes })
  await boot()
  const user = userEvent.setup()
  render(<App />)
  await waitFor(() => expect(useNotes.getState().loaded).toBe(true))
  return { backend, user }
}

beforeEach(() => {
  resetApp()
  resetChat()
  resetNotes()
})
afterEach(() => {
  cleanup()
  clearMocks()
})

describe('notes', () => {
  it('are written about a table in the Inspector', async () => {
    const { backend, user } = await start()
    act(() => {
      showSide('inspector')
      select({ kind: 'node', node: orders })
    })
    const notes = await screen.findByRole('region', { name: 'Notes' })
    await user.click(within(notes).getByRole('button', { name: '+ Add' }))
    const box = within(notes).getByRole('textbox', { name: 'Note' })
    box.focus()
    await user.keyboard('Totals include VAT')
    await user.click(within(notes).getByRole('button', { name: 'Save' }))
    expect(await within(notes).findByText('Totals include VAT')).toBeTruthy()
    expect(backend.called('save_note')[0]?.args.fields).toMatchObject({
      profileId: 'pg',
      database: 'quicksilver_dev',
      subject: 'sales.orders',
      text: 'Totals include VAT',
    })
  })

  it('suggested by an agent wait in Chat until kept, edited or dismissed', async () => {
    const { backend, user } = await start()
    act(() => {
      showSide('chat')
      noteSuggested(suggestion)
    })
    const waiting = await screen.findByRole('region', { name: 'Suggested notes' })
    expect(within(waiting).getByText('Status 3 means refunded.')).toBeTruthy()
    expect(within(waiting).getByText('prod-pg · sales.orders.status')).toBeTruthy()
    await user.click(within(waiting).getByRole('button', { name: 'Keep' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Suggested notes' })).toBeNull())
    expect(backend.called('keep_note')[0]?.args.id).toBe(90)

    act(() => noteSuggested({ ...suggestion, id: 91, text: 'Use the replica.' }))
    const again = await screen.findByRole('region', { name: 'Suggested notes' })
    await user.click(within(again).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(useNotes.getState().notes.map((n) => n.id)).toEqual([90]))
    expect(backend.called('delete_note')[0]?.args.id).toBe(91)
  })

  it('show a table’s suggestions with its notes in the Inspector', async () => {
    await start([suggestion])
    act(() => {
      showSide('inspector')
      select({ kind: 'node', node: orders })
    })
    const notes = await screen.findByRole('region', { name: 'Notes' })
    expect(within(notes).getByText('Status 3 means refunded.')).toBeTruthy()
    expect(within(notes).getByRole('button', { name: 'Keep' })).toBeTruthy()
  })
})
