// @vitest-environment jsdom
//
// First run: the welcome page's ways to start, the sample shop, and the
// tour that follows the first connection, once.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boot, resetApp, useApp } from '../state/app'
import { endTour, TOUR, useTour } from '../state/onboarding'
import { fakeBackend } from '../test/backend'
import { App } from './App'

beforeEach(() => resetApp())
afterEach(() => {
  cleanup()
  clearMocks()
})

describe('first run', () => {
  it('offers ways to start, agents among them, and the sample shop opens with a query run', async () => {
    const backend = fakeBackend({ profiles: [], catalog: [], tourSeen: false })
    await boot()
    const user = userEvent.setup()
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Welcome to Quicksilver' })).toBeTruthy()
    expect(await screen.findByRole('button', { name: /Import 2 connections from DBeaver/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Connect to a database/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Let AI agents use your databases/ })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: /Try the sample shop/ }))
    await waitFor(() => expect(backend.called('run')).toHaveLength(1))
    const created = backend.called('create_profile')[0]?.args.fields as { path: string; engine: string }
    expect(created).toMatchObject({ engine: 'sqlite', path: '/data/sample/shop.db' })
    const tab = useApp.getState().tabs[0]
    expect(tab?.title).toBe('Sample shop')
    expect(tab?.sql).toContain('from customers c')

    // The tour starts, once, and Escape ends it for good.
    const title = (t = '') => t.replaceAll('Mod', 'Ctrl')
    const first = await screen.findByRole('dialog', { name: title(TOUR[0]?.title) })
    expect(within(first).getByText(`1 of ${TOUR.length}`)).toBeTruthy()
    await waitFor(() =>
      expect(document.activeElement).toBe(within(first).getByRole('button', { name: 'Next' })),
    )
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('dialog', { name: title(TOUR[1]?.title) })).toBeTruthy()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(useTour.getState().step).toBeNull())
    expect(backend.called('set_layout').some((c) => c.args.key === 'tourSeen' && c.args.value === true)).toBe(
      true,
    )

    // Opening the sample again reuses its connection.
    await user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    await user.keyboard('sample shop')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(backend.called('run')).toHaveLength(2))
    expect(backend.called('create_profile')).toHaveLength(1)
  })

  it('walks every step to Done', async () => {
    fakeBackend({ profiles: [], catalog: [], tourSeen: false })
    await boot()
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /Try the sample shop/ }))
    for (const step of TOUR) {
      const dialog = await screen.findByRole('dialog', { name: step.title.replaceAll('Mod', 'Ctrl') })
      const next = within(dialog).getByRole('button', { name: /Next|Done/ })
      // It takes focus, so the tour runs from the keyboard.
      await waitFor(() => expect(document.activeElement).toBe(next))
      await user.keyboard('{Enter}')
    }
    await waitFor(() => expect(useTour.getState().step).toBeNull())
    act(() => endTour())
  })
})
