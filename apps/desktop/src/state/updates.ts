// Updates: Quicksilver asks GitHub for a newer release (Tauri's updater,
// signed with the project's own update key), says so in the status bar,
// downloads it when asked, and restarts into it.

import { create } from 'zustand'
import * as saved from '../ipc/store'
import { errorText, flushTabs, say } from './app'

export type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'available'; version: string; notes: string | null }
  | { status: 'downloading'; version: string; percent: number | null }
  | { status: 'ready'; version: string }

export const useUpdate = create<UpdateState & { automatic: boolean; checkedMs: number | null }>(() => ({
  status: 'idle',
  automatic: true,
  checkedMs: null,
}))

/** What the updater needs from Tauri; tests swap in their own. */
export type Updater = {
  check: () => Promise<{
    version: string
    body?: string | null
    downloadAndInstall: (
      progress: (event: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void,
    ) => Promise<void>
  } | null>
  relaunch: () => Promise<void>
}

let updater: Updater | null = null
let pending: Awaited<ReturnType<Updater['check']>> = null

async function tauriUpdater(): Promise<Updater> {
  const [{ check }, { relaunch }] = await Promise.all([
    import('@tauri-apps/plugin-updater'),
    import('@tauri-apps/plugin-process'),
  ])
  return { check: () => check(), relaunch }
}

/** Uses `next` instead of Tauri's updater (tests). */
export function setUpdater(next: Updater | null) {
  updater = next
  pending = null
  useUpdate.setState({ status: 'idle', checkedMs: null })
}

const set = (state: UpdateState) => useUpdate.setState(state, false)

/**
 * Asks for a newer version. `manual` says the result either way; an
 * automatic check stays quiet unless there is one.
 */
export async function checkForUpdate(manual = false) {
  const now = useUpdate.getState()
  if (now.status === 'checking' || now.status === 'downloading' || now.status === 'ready') return
  set({ status: 'checking' })
  try {
    updater ??= await tauriUpdater()
    pending = await updater.check()
    useUpdate.setState({ checkedMs: Date.now() })
    if (pending) {
      set({ status: 'available', version: pending.version, notes: pending.body ?? null })
      if (manual) say(`Quicksilver ${pending.version} is available.`)
    } else {
      set({ status: 'idle' })
      if (manual) say('Quicksilver is up to date.')
    }
  } catch (err) {
    set({ status: 'idle' })
    if (manual) say(`Could not check for updates: ${errorText(err)}`, true)
  }
}

/** Downloads and installs the update found, then offers the restart. */
export async function installUpdate() {
  const now = useUpdate.getState()
  if (now.status !== 'available' || !pending) return
  const version = now.version
  let total = 0
  let received = 0
  set({ status: 'downloading', version, percent: null })
  try {
    await pending.downloadAndInstall((event) => {
      if (event.event === 'Started') total = event.data?.contentLength ?? 0
      if (event.event === 'Progress') {
        received += event.data?.chunkLength ?? 0
        set({ status: 'downloading', version, percent: total ? Math.round((received / total) * 100) : null })
      }
    })
    set({ status: 'ready', version })
  } catch (err) {
    set({ status: 'available', version, notes: null })
    say(`Could not install the update: ${errorText(err)}`, true)
  }
}

/** Restarts into the installed update, after saving the tabs' text. */
export async function restartToUpdate() {
  if (useUpdate.getState().status !== 'ready') return
  await flushTabs().catch(() => {})
  updater ??= await tauriUpdater()
  await updater.relaunch()
}

const SIX_HOURS = 6 * 60 * 60 * 1000
let timer: ReturnType<typeof setInterval> | undefined

/** Reads whether to check by itself, and starts checking when it should. */
export async function startUpdateChecks({ delay = 4000 } = {}) {
  const automatic = (await saved.getLayout<boolean>('updateChecks').catch(() => null)) ?? true
  useUpdate.setState({ automatic })
  clearInterval(timer)
  if (!automatic) return
  setTimeout(() => void checkForUpdate(), delay)
  timer = setInterval(() => void checkForUpdate(), SIX_HOURS)
}

/** Turns the checks on launch and every six hours on or off, and remembers. */
export function setAutomaticUpdates(automatic: boolean) {
  useUpdate.setState({ automatic })
  void saved.setLayout('updateChecks', automatic).catch(() => {})
  clearInterval(timer)
  if (automatic) {
    void checkForUpdate()
    timer = setInterval(() => void checkForUpdate(), SIX_HOURS)
  }
  say(automatic ? 'Quicksilver will check for updates.' : 'Automatic update checks are off.')
}
