// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOLD_MS, useHold, watchHold } from './hold'

const key = (type: 'keydown' | 'keyup', key: string, extra: KeyboardEventInit = {}) =>
  window.dispatchEvent(new KeyboardEvent(type, { key, ...extra }))

afterEach(() => vi.useRealTimers())

describe('holding Mod', () => {
  it('shows shortcut hints after a moment, and hides them on release or another key', () => {
    vi.useFakeTimers()
    const stop = watchHold(window, 'mac')
    key('keydown', 'Meta')
    vi.advanceTimersByTime(HOLD_MS - 50)
    expect(useHold.getState().held).toBe(false)
    vi.advanceTimersByTime(100)
    expect(useHold.getState().held).toBe(true)
    key('keyup', 'Meta')
    expect(useHold.getState().held).toBe(false)

    // Using a shortcut (Mod, then K) never flashes the hints.
    key('keydown', 'Meta')
    key('keydown', 'k', { metaKey: true })
    vi.advanceTimersByTime(HOLD_MS * 2)
    expect(useHold.getState().held).toBe(false)

    // Nor does Mod held with Shift, the start of Mod+Shift shortcuts.
    key('keydown', 'Meta', { shiftKey: true })
    vi.advanceTimersByTime(HOLD_MS * 2)
    expect(useHold.getState().held).toBe(false)
    stop()
  })
})
