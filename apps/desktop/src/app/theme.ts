// Light, dark, or whatever the OS uses. The palette is CSS (styles.css,
// keyed on `data-theme` on <html>); this module decides which one is on and
// tells the few things that draw colours themselves (the grid's canvas) to
// repaint.

import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

export type ThemeChoice = 'system' | 'light' | 'dark'

const dark = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined
let choice: ThemeChoice = 'system'
const listeners = new Set<() => void>()

/** The palette in use: the choice, or the OS's for `system`. */
export function resolvedTheme(): 'light' | 'dark' {
  if (choice !== 'system') return choice
  return dark?.matches ? 'dark' : 'light'
}

/** Puts `next` in use. */
export function applyTheme(next: ThemeChoice) {
  choice = next
  const theme = resolvedTheme()
  const root = document.documentElement
  if (root.dataset.theme !== theme) {
    root.dataset.theme = theme
    for (const listener of listeners) listener()
  }
  // The window's own frame (traffic lights, native menus) follows too.
  if (isTauri()) {
    void getCurrentWindow()
      .setTheme(next === 'system' ? null : next)
      .catch(() => {})
  }
}

/** Calls `listener` whenever the palette changes; returns how to stop. */
export function onThemeChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

dark?.addEventListener('change', () => {
  if (choice === 'system') applyTheme('system')
})
