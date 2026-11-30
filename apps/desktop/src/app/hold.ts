// Hold Mod (Cmd on macOS, Ctrl elsewhere) on its own for a moment, and every
// button with a shortcut shows it. Pressing any other key (using a
// shortcut), letting go, or leaving the window hides them again.

import { create } from 'zustand'
import { currentPlatform } from '../keymap/keymap'

/** How long Mod must be held alone before the hints show. */
export const HOLD_MS = 450

export const useHold = create<{ held: boolean }>(() => ({ held: false }))

const show = (held: boolean) => {
  if (useHold.getState().held !== held) useHold.setState({ held })
}

/** Watches the keyboard on `target`; returns how to stop. */
export function watchHold(target: Window = window, platform = currentPlatform()): () => void {
  const mod = platform === 'mac' ? 'Meta' : 'Control'
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
    show(false)
  }
  const down = (event: KeyboardEvent) => {
    if (event.key === mod && !event.shiftKey && !event.altKey && !event.repeat) {
      clearTimeout(timer)
      timer = setTimeout(() => show(true), HOLD_MS)
    } else if (event.key !== mod) {
      cancel()
    }
  }
  const up = (event: KeyboardEvent) => {
    if (event.key === mod) cancel()
  }
  const hidden = () => cancel()
  target.addEventListener('keydown', down, true)
  target.addEventListener('keyup', up, true)
  target.addEventListener('blur', hidden)
  target.addEventListener('mousedown', hidden, true)
  return () => {
    cancel()
    target.removeEventListener('keydown', down, true)
    target.removeEventListener('keyup', up, true)
    target.removeEventListener('blur', hidden)
    target.removeEventListener('mousedown', hidden, true)
  }
}
