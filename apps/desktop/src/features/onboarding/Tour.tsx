// The tour: one popover at a time, pointing at the real control it is about.

import { useEffect, useLayoutEffect, useState } from 'react'
import { KeyCaps } from '../../app/Kbd'
import { keysFor } from '../../keymap/keymap'
import { useApp } from '../../state/app'
import { endTour, nextTourStep, TOUR, useTour } from '../../state/onboarding'

type Box = { top: number; left: number; width: number; height: number }

const WIDTH = 320

/** The step's text with `{binding}` as keycaps and Mod spelled for the platform. */
function Body({ text }: { text: string }) {
  const overrides = useApp((s) => s.overrides)
  const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '')
  return (
    <>
      {text.split(/(\{[a-z-]+\})/).map((part, i) => {
        const id = /^\{([a-z-]+)\}$/.exec(part)?.[1]
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts are positional
        if (id) return <KeyCaps key={i} keys={keysFor(id, overrides)} />
        return part.replaceAll('Mod+', mac ? '⌘' : 'Ctrl+').replaceAll('Mod', mac ? '⌘' : 'Ctrl')
      })}
    </>
  )
}

/** Where the popover goes: below the control, above it, or beside a tall one. */
function placeFor(box: Box): { top: number; left: number; above: boolean } {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const clampX = (x: number) => Math.max(12, Math.min(vw - WIDTH - 12, x))
  const room = 200
  if (box.height < vh * 0.4) {
    const left = clampX(box.left + box.width / 2 - WIDTH / 2)
    if (box.top + box.height + room < vh) return { top: box.top + box.height + 10, left, above: false }
    if (box.top - room > 0) return { top: box.top - 10, left, above: true }
  }
  // A tall control (a whole panel): beside it, near its top.
  const top = Math.max(12, Math.min(vh - room - 12, box.top + 40))
  if (box.left + box.width + 10 + WIDTH < vw) return { top, left: box.left + box.width + 10, above: false }
  return { top, left: clampX(box.left - WIDTH - 10), above: false }
}

/**
 * The ring: a few pixels around a small control, but inside the window, so a
 * panel against the window's edge is ringed along its inside instead of cut
 * off (or drawn over the status bar).
 */
function ringFor(box: Box): { top: number; left: number; width: number; height: number } {
  const pad = box.height < window.innerHeight * 0.4 ? 4 : 0
  const inset = 3
  const top = Math.max(inset, box.top - pad)
  const left = Math.max(inset, box.left - pad)
  const bottom = Math.min(window.innerHeight - inset, box.top + box.height + pad)
  const right = Math.min(window.innerWidth - inset, box.left + box.width + pad)
  return { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

export function Tour() {
  const step = useTour((s) => s.step)
  const [box, setBox] = useState<Box | null>(null)
  const current = step === null ? null : TOUR[step]

  // Steps whose control is not on screen (no tab open, panel hidden) are skipped.
  useLayoutEffect(() => {
    if (!current) return
    const find = () => document.querySelector<HTMLElement>(`[data-tour="${current.anchor}"]`)
    const element = find()
    if (!element) {
      nextTourStep()
      return
    }
    const measure = () => {
      const r = find()?.getBoundingClientRect()
      if (r) setBox({ top: r.top, left: r.left, width: r.width, height: r.height })
    }
    measure()
    // Panels resize and the layout settles: follow the control.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(element)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [current])

  useEffect(() => {
    if (step === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        endTour()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [step])

  if (step === null || !current || !box) return null
  const place = placeFor(box)
  const ring = ringFor(box)
  return (
    <>
      {/* A ring around the control the step is about, kept inside the window. */}
      <div
        aria-hidden
        className="pointer-events-none fixed z-50 rounded-md border-2 border-accent shadow-[0_0_0_4px_color-mix(in_oklab,var(--color-accent)_22%,transparent)] transition-all duration-300"
        style={ring}
      />
      <div
        role="dialog"
        aria-label={current.title.replaceAll(
          'Mod',
          /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? '⌘' : 'Ctrl',
        )}
        className="fixed z-50 rounded-lg border border-border bg-popover p-4 shadow-2xl transition-all duration-300"
        style={{
          top: place.top,
          left: place.left,
          width: WIDTH,
          transform: place.above ? 'translateY(-100%)' : undefined,
        }}
      >
        <p className="m-0 text-[11px] font-medium text-muted">
          {step + 1} of {TOUR.length}
        </p>
        <h2 className="m-0 mt-1 text-[14px] font-semibold">
          <Body text={current.title} />
        </h2>
        <p className="m-0 mt-1.5 leading-relaxed text-muted">
          <Body text={current.body} />
        </p>
        <div className="mt-3 flex items-center gap-2">
          <button type="button" onClick={endTour} className="text-[12px] text-muted hover:text-fg">
            Skip the tour
          </button>
          <button
            type="button"
            // biome-ignore lint/a11y/noAutofocus: the tour is driven from the keyboard too
            autoFocus
            onClick={nextTourStep}
            className="ml-auto rounded bg-accent-solid px-3 py-1 text-[12px] font-medium text-white hover:brightness-110"
          >
            {step + 1 === TOUR.length ? 'Done' : 'Next'}
          </button>
        </div>
      </div>
    </>
  )
}
