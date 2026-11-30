import { currentPlatform, formatKeys, keysFor } from '../keymap/keymap'
import { useApp } from '../state/app'
import { useHold } from './hold'

const platform = currentPlatform()

/** A shortcut hint for binding `id`, as the user has it bound, spelled for the platform. */
export function Kbd({ id }: { id: string }) {
  const keys = useApp((s) => keysFor(id, s.overrides))
  if (keys === '') return null
  return <KeyCaps keys={keys} />
}

/**
 * Keys such as `Mod+K`, spelled for the platform. Drawn in a faint tint of
 * the surrounding text, so a hint is quiet on a toolbar and on a primary
 * button alike.
 */
export function KeyCaps({ keys }: { keys: string }) {
  return (
    <kbd className="inline-flex h-[18px] items-center rounded-[4px] bg-current/10 px-1.5 font-sans text-[11px] leading-none tracking-wide whitespace-nowrap opacity-65">
      {formatKeys(keys, platform)}
    </kbd>
  )
}

/** Keys such as `Mod+K` as plain text for a tooltip, or `''` when unbound. */
export function shortcutLabel(keys: string): string {
  return keys === '' ? '' : formatKeys(keys, platform)
}

/**
 * A shortcut that shows only while Mod is held (see hold.ts), floating over
 * its button so nothing moves. The button must be `relative`. `keys` gives
 * keys directly when they are not a binding (tab jumps).
 */
export function HoldHint({
  id,
  keys: given,
  place = 'below',
}: {
  id?: string
  keys?: string
  place?: 'below' | 'below-end' | 'inside'
}) {
  const held = useHold((s) => s.held)
  const bound = useApp((s) => (id ? keysFor(id, s.overrides) : ''))
  const keys = given ?? bound
  if (keys === '') return null
  const where =
    place === 'below' ? 'top-full left-1/2 mt-1 -translate-x-1/2' : 'top-1/2 right-1 -translate-y-1/2'
  return (
    <span
      aria-hidden
      data-hold-hint
      className={`pointer-events-none absolute z-40 rounded-md border border-border bg-popover px-1.5 py-0.5 font-sans text-[11px] leading-none whitespace-nowrap text-fg shadow-lg transition-[opacity,transform] duration-150 ease-out ${where} ${
        held ? 'scale-100 opacity-100' : 'scale-90 opacity-0'
      }`}
    >
      {formatKeys(keys, platform)}
    </span>
  )
}
