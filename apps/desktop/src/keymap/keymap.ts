/**
 * Every keyboard shortcut, in one place.
 *
 * `Mod` is Cmd on macOS and Ctrl elsewhere. The docs site's shortcut page is
 * generated from this list, so it is the only place a default binding is
 * written. People can rebind any of them; their changes are kept in the
 * state database as overrides on top of these defaults.
 */
export type Binding = {
  id: string
  /** The default keys, such as `Mod+Shift+P`. */
  keys: string
  title: string
  /**
   * Where it applies: everywhere (the default), or only while the results
   * grid has focus.
   */
  scope?: 'grid'
}

export const BINDINGS: readonly Binding[] = [
  { id: 'switch-database', keys: 'Mod+K', title: 'Switch database' },
  { id: 'go-to-object', keys: 'Mod+P', title: 'Go to table, view or function' },
  { id: 'command-palette', keys: 'Mod+Shift+P', title: 'Command palette' },
  { id: 'new-tab', keys: 'Mod+T', title: 'New query tab' },
  { id: 'new-linked-query', keys: 'Mod+Shift+J', title: 'New linked query, across databases' },
  { id: 'close-tab', keys: 'Mod+W', title: 'Close tab' },
  { id: 'reopen-tab', keys: 'Mod+Shift+T', title: 'Reopen closed tab' },
  { id: 'run-statement', keys: 'Mod+Enter', title: 'Run the selection, or the statement under the cursor' },
  { id: 'run-all', keys: 'Mod+Shift+Enter', title: 'Run everything' },
  { id: 'cancel-query', keys: 'Mod+.', title: 'Cancel running query' },
  { id: 'focus-navigator', keys: 'Mod+Shift+E', title: 'Focus navigator filter' },
  { id: 'new-connection', keys: 'Mod+Shift+N', title: 'New connection' },
  { id: 'toggle-navigator', keys: 'Mod+B', title: 'Show or hide the navigator' },
  { id: 'toggle-inspector', keys: 'Mod+Shift+I', title: 'Show or hide the inspector' },
  { id: 'keyboard-shortcuts', keys: 'Mod+,', title: 'Keyboard shortcuts' },
  { id: 'show-history', keys: 'Mod+Shift+H', title: 'History and favourites' },
  { id: 'show-chat', keys: 'Mod+L', title: 'Chat with your agent' },
  { id: 'run-favourite', keys: 'Mod+Shift+L', title: 'Search favourites and recent queries to run' },
  { id: 'explain-statement', keys: 'Mod+E', title: 'Explain the statement under the cursor' },
  { id: 'format-sql', keys: 'Mod+Shift+F', title: 'Format the selection, or everything' },
  { id: 'toggle-focus', keys: 'Mod+J', title: 'Switch focus between the editor and the results' },
  { id: 'review-changes', keys: 'Mod+S', title: 'Review and save the changes to the rows' },
  { id: 'copy-cells', keys: 'Mod+C', title: 'Copy the selected cells', scope: 'grid' },
  {
    id: 'copy-cells-with-header',
    keys: 'Mod+Shift+C',
    title: 'Copy the selected cells with column names',
    scope: 'grid',
  },
  { id: 'select-all-cells', keys: 'Mod+A', title: 'Select every cell', scope: 'grid' },
  { id: 'inspect-row', keys: 'Space', title: 'Show the row in the inspector', scope: 'grid' },
  { id: 'column-menu', keys: 'Alt+ArrowDown', title: 'Open the menu of the cursor’s column', scope: 'grid' },
  { id: 'edit-cell', keys: 'Enter', title: 'Edit the cell', scope: 'grid' },
  { id: 'set-null', keys: 'Mod+Shift+Backspace', title: 'Set the selected cells to NULL', scope: 'grid' },
  {
    id: 'delete-rows',
    keys: 'Mod+Backspace',
    title: 'Delete the selected rows, or keep them',
    scope: 'grid',
  },
]

/** Keys the grid handles that cannot be rebound. */
export const GRID_FIXED_KEYS = [
  ['Arrows', 'Move the cell cursor; with Shift, extend the selection'],
  ['PageUp PageDown', 'Move a screen at a time'],
  ['Mod+Up Mod+Down', 'First or last row'],
  ['Home End', 'First or last column'],
  ['F2', 'Edit the cell'],
  ['Shift+F10', 'Open the menu of the cursor’s column (also the Menu key)'],
  ['Any character', 'Replace the cell’s value, starting with what was typed'],
  ['Enter Tab Escape', 'While editing: keep the value and move down or right, or cancel'],
] as const

/** `Mod+1` … `Mod+9` jump to tab N. Fixed, so not in `BINDINGS`. */
export const TAB_JUMP_KEYS = 'Mod+1…9'

/** Keys the navigator handles itself. */
export const NAVIGATOR_FIXED_KEYS = [
  ['ArrowUp', 'Move up a row (ArrowDown: down)'],
  ['ArrowRight', 'Expand (ArrowLeft: collapse)'],
  ['Enter', 'Open a table or view; expand anything else'],
  ['Mod+Enter', 'Open a query on a connection, database or schema'],
] as const

/**
 * Keys that cannot be given to a command, because something else always
 * takes them: tab jumps, the editor's own editing keys, and (for grid
 * commands) the grid's fixed keys.
 */
const RESERVED: Record<string, string> = {
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`Mod+${i + 1}`, `jumping to tab ${i + 1}`])),
  'Mod+Z': 'undo in the editor',
  'Mod+Shift+Z': 'redo in the editor',
  'Mod+Y': 'redo in the editor',
  'Mod+A': 'select all',
  'Mod+C': 'copy',
  'Mod+X': 'cut',
  'Mod+V': 'paste',
  'Mod+F': 'find in the editor',
  'Mod+/': 'commenting lines in the editor',
}

const GRID_RESERVED: Record<string, string> = {
  Enter: 'editing in the grid',
  Tab: 'moving in the grid',
  Escape: 'cancelling in the grid',
  F2: 'editing a cell',
  ArrowUp: 'moving the cursor',
  ArrowDown: 'moving the cursor',
  ArrowLeft: 'moving the cursor',
  ArrowRight: 'moving the cursor',
}

/** What always takes `keys`, when a command cannot have them. */
export function reservedFor(keys: string, scope: Binding['scope']): string | null {
  return RESERVED[keys] ?? (scope === 'grid' ? (GRID_RESERVED[keys] ?? null) : null)
}

/** The user's changes: binding id to keys (`''` unbinds). */
export type Overrides = Record<string, string>

export type Platform = 'mac' | 'other'

/** Detects the platform from the webview's user agent. */
export function currentPlatform(userAgent = globalThis.navigator?.userAgent ?? ''): Platform {
  return /Mac|iPhone|iPad/.test(userAgent) ? 'mac' : 'other'
}

const MAC_SYMBOLS: Record<string, string> = {
  Mod: '⌘',
  Shift: '⇧',
  Alt: '⌥',
  Ctrl: '⌃',
  Enter: '↩',
  Backspace: '⌫',
  Delete: '⌦',
  Escape: '⎋',
  Tab: '⇥',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
}

/** Formats a binding the way the platform writes shortcuts: `⌘⇧P` or `Ctrl+Shift+P`. */
export function formatKeys(keys: string, platform: Platform): string {
  if (keys === '') return ''
  const parts = keys.split('+')
  if (platform === 'mac') return parts.map((part) => MAC_SYMBOLS[part] ?? part).join('')
  return parts.map((part) => (part === 'Mod' ? 'Ctrl' : part)).join('+')
}

/** The binding with this id. Throws on an unknown id, which is a typo in the caller. */
export function binding(id: string): Binding {
  const found = BINDINGS.find((b) => b.id === id)
  if (!found) throw new Error(`no binding with id ${id}`)
  return found
}

/** Whether `id` is a binding (some commands are only in the palette). */
export function hasBinding(id: string): boolean {
  return BINDINGS.some((b) => b.id === id)
}

/** The keys bound to `id` once the user's overrides apply. */
export function keysFor(id: string, overrides: Overrides): string {
  return overrides[id] ?? binding(id).keys
}

/** The other binding already using `keys`, if any. */
export function conflictFor(id: string, keys: string, overrides: Overrides): Binding | undefined {
  if (keys === '') return undefined
  return BINDINGS.find((b) => b.id !== id && keysFor(b.id, overrides) === keys)
}

type KeyEventLike = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>

const CODE_KEYS: Record<string, string> = {
  Period: '.',
  Comma: ',',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Space: 'Space',
  Escape: 'Escape',
  Tab: 'Tab',
  Backspace: 'Backspace',
}

/**
 * The key an event names, independent of Shift and keyboard layout quirks:
 * `K`, `1`, `.`, `Enter`. Uses the physical key code where it identifies
 * the key, because Shift turns `.` into `>` in `event.key`.
 */
export function keyName(event: Pick<KeyboardEvent, 'key' | 'code'>): string | null {
  const code = event.code ?? ''
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6)
  if (CODE_KEYS[code]) return CODE_KEYS[code]
  if (/^F[0-9]{1,2}$/.test(code)) return code
  const key = event.key ?? ''
  if (['Shift', 'Control', 'Alt', 'Meta', 'OS', 'Dead', 'Unidentified', ''].includes(key)) return null
  return key.length === 1 ? key.toUpperCase() : key
}

/** The keys an event spells, as a binding string, or `null` for a bare modifier. */
export function eventToKeys(event: KeyEventLike, platform: Platform): string | null {
  const key = keyName(event)
  if (!key) return null
  const parts: string[] = []
  const mod = platform === 'mac' ? event.metaKey : event.ctrlKey
  if (mod) parts.push('Mod')
  if (platform === 'mac' && event.ctrlKey) parts.push('Ctrl')
  if (event.altKey) parts.push('Alt')
  if (event.shiftKey) parts.push('Shift')
  parts.push(key)
  return parts.join('+')
}

/** Canonical order, so `Shift+Mod+K` and `Mod+Shift+K` compare equal. */
function canonical(keys: string): string {
  const parts = keys.split('+')
  const key = parts.pop() ?? ''
  const order = ['Mod', 'Ctrl', 'Alt', 'Shift']
  return [...order.filter((m) => parts.includes(m)), key.length === 1 ? key.toUpperCase() : key].join('+')
}

/** Whether `event` is exactly `keys` (no extra modifiers). */
export function matches(keys: string, event: KeyEventLike, platform: Platform): boolean {
  if (keys === '') return false
  const spelled = eventToKeys(event, platform)
  return spelled !== null && canonical(spelled) === canonical(keys)
}

/** The binding `event` triggers in `scope` (the whole app by default), if any. */
export function bindingFor(
  event: KeyEventLike,
  overrides: Overrides,
  platform: Platform,
  scope: 'app' | 'grid' = 'app',
): Binding | undefined {
  return BINDINGS.find(
    (b) => (b.scope ?? 'app') === scope && matches(keysFor(b.id, overrides), event, platform),
  )
}

/** For `Mod+1` … `Mod+9`, the tab index (0-based); otherwise `null`. */
export function tabJump(event: KeyEventLike, platform: Platform): number | null {
  const key = keyName(event)
  const mod = platform === 'mac' ? event.metaKey : event.ctrlKey
  if (!mod || event.shiftKey || event.altKey || !key || !/^[1-9]$/.test(key)) return null
  return Number(key) - 1
}
