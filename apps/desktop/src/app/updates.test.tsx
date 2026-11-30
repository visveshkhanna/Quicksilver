// @vitest-environment jsdom
//
// Updates: found on a check, downloaded with progress, then a restart.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boot, resetApp, useApp } from '../state/app'
import { checkForUpdate, setUpdater, type Updater, useUpdate } from '../state/updates'
import { fakeBackend } from '../test/backend'
import { App } from './App'

function fakeUpdater(version: string | null) {
  const relaunch = vi.fn(async () => {})
  let finish: () => void = () => {}
  const updater: Updater = {
    check: async () =>
      version === null
        ? null
        : {
            version,
            body: 'Faster grids.',
            downloadAndInstall: (progress) =>
              new Promise<void>((resolve) => {
                progress({ event: 'Started', data: { contentLength: 200 } })
                progress({ event: 'Progress', data: { chunkLength: 50 } })
                finish = resolve
              }),
          },
    relaunch,
  }
  return { updater, relaunch, finish: () => finish() }
}

beforeEach(() => resetApp())
afterEach(() => {
  setUpdater(null)
  cleanup()
  clearMocks()
})

describe('updates', () => {
  it('offers a newer version, shows the download, then restarts into it', async () => {
    fakeBackend()
    await boot()
    const user = userEvent.setup()
    render(<App />)
    const fake = fakeUpdater('0.2.0')
    setUpdater(fake.updater)
    await act(() => checkForUpdate())
    await user.click(await screen.findByRole('button', { name: 'Update to 0.2.0' }))
    expect(await screen.findByText('Downloading 0.2.0… 25%')).toBeTruthy()
    act(() => fake.finish())
    await user.click(await screen.findByRole('button', { name: 'Restart to update' }))
    await waitFor(() => expect(fake.relaunch).toHaveBeenCalledOnce())
  })

  it('says so when asked and there is nothing newer, and stays quiet otherwise', async () => {
    fakeBackend()
    await boot()
    setUpdater(fakeUpdater(null).updater)
    await act(() => checkForUpdate())
    expect(useApp.getState().message).toBeNull()
    await act(() => checkForUpdate(true))
    expect(useApp.getState().message?.text).toBe('Quicksilver is up to date.')
    expect(useUpdate.getState().status).toBe('idle')
  })

  it('has an About window that checks for updates and installs them', async () => {
    fakeBackend()
    await boot()
    const user = userEvent.setup()
    render(<App />)
    const fake = fakeUpdater('0.2.0')
    setUpdater(fake.updater)
    await user.keyboard('{Control>}{Shift>}p{/Shift}{/Control}')
    await user.keyboard('About Quicksilver')
    await user.keyboard('{Enter}')
    const about = await screen.findByRole('dialog', { name: 'About Quicksilver' })
    expect(within(about).getByText('Not checked yet.')).toBeTruthy()
    expect(within(about).getByRole('switch', { name: 'Check for updates automatically' })).toBeTruthy()
    act(() => within(about).getByRole('button', { name: 'Check for updates' }).focus())
    await user.keyboard('{Enter}')
    expect(await within(about).findByText('Quicksilver 0.2.0 is available.')).toBeTruthy()
    act(() => within(about).getByRole('button', { name: 'Download and install' }).focus())
    await user.keyboard('{Enter}')
    expect(await within(about).findByText('Downloading 0.2.0… 25%')).toBeTruthy()
  })
})
