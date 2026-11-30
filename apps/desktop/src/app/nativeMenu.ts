// The webview's own right-click menu (Reload, Inspect Element) is never
// what anyone wants here. Places with something to offer have their own
// menu, which prevents the default first; text fields keep the system one
// for cut, copy and paste.

export function keepNativeMenuAway(event: MouseEvent) {
  if (event.defaultPrevented) return
  const target = event.target as Element | null
  if (target?.closest?.('input, textarea, [data-native-menu]')) return
  event.preventDefault()
}

/** Installs the guard on `doc`; returns how to remove it. */
export function guardContextMenu(doc: Document = document): () => void {
  doc.addEventListener('contextmenu', keepNativeMenuAway)
  return () => doc.removeEventListener('contextmenu', keepNativeMenuAway)
}
