// How the History panel was left (filters and search), kept while it is
// closed so it reopens the same way.

export const historyView = {
  scope: 'connection' as 'connection' | 'all',
  failed: false,
  text: '',
}

/** Back to the defaults (tests). */
export function forgetHistoryView() {
  historyView.scope = 'connection'
  historyView.failed = false
  historyView.text = ''
}
