// The WHERE bar on a table's tab: one line of SQL with the editor's colours
// and completion, as if it were the WHERE clause of `SELECT * FROM table`.
// Columns come first, then the operators that fit the column's type, then
// values that fit it (its most frequent ones among them). Enter runs the
// filter unless a suggestion was picked with the arrow keys; Esc clears it.

import { autocompletion, type CompletionContext, startCompletion } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { sql } from '@codemirror/lang-sql'
import { syntaxHighlighting } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { useEffect, useRef } from 'react'
import type { Engine } from '../../ipc/types'
import { completeSql, type SchemaSource } from './completion'
import { conditionCompletion, dialectFor, highlight, theme } from './SqlEditor'
import { ident } from './sqlContext'

const oneLine = EditorView.theme({
  '&': { height: '24px', fontSize: '12px', backgroundColor: 'transparent' },
  '.cm-scroller': { lineHeight: '22px', overflow: 'hidden' },
  '.cm-content': { padding: '0' },
  '.cm-line': { padding: '0 8px' },
})

type Props = {
  id: string
  value: string
  engine: Engine | null
  table: { schema: string | null; name: string }
  schema: () => SchemaSource | null
  onChange: (text: string) => void
  onSubmit: (text: string) => void
  onClear: () => void
}

export function FilterEditor({ id, value, engine, table, schema, onChange, onSubmit, onClear }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const latest = useRef({ schema, onChange, onSubmit, onClear, table })
  latest.current = { schema, onChange, onSubmit, onClear, table }

  // biome-ignore lint/correctness/useExhaustiveDependencies: the view is made once per tab
  useEffect(() => {
    const element = host.current
    if (!element) return
    const prefix = () => {
      const t = latest.current.table
      return `SELECT * FROM ${t.schema ? `${ident(t.schema)}.` : ''}${ident(t.name)} WHERE `
    }
    const complete = async (context: CompletionContext) => {
      const source = latest.current.schema()
      if (!source) return null
      const head = prefix()
      const text = context.state.doc.toString()
      // An empty filter lists the columns straight away.
      const result = await completeSql(
        source,
        head + text,
        head.length + context.pos,
        context.explicit || text === '',
      )
      if (!result) return null
      // Columns, operators and values: tables are no use in a WHERE clause.
      const options = result.options.filter((o) => o.type !== 'class' && o.type !== 'interface')
      return options.length > 0 ? { ...result, options, from: result.from - head.length } : null
    }
    const editor = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          sql({ dialect: dialectFor(engine), upperCaseKeywords: true }),
          syntaxHighlighting(highlight),
          // Enter runs the filter unless a suggestion was chosen with the arrows.
          autocompletion({ override: [complete], icons: false, selectOnOpen: false }),
          conditionCompletion,
          EditorState.transactionFilter.of((tr) => (tr.docChanged && tr.newDoc.lines > 1 ? [] : tr)),
          keymap.of([
            {
              key: 'Enter',
              run: (v) => {
                latest.current.onSubmit(v.state.doc.toString())
                return true
              },
            },
            {
              key: 'Escape',
              run: (v) => {
                if (v.state.doc.length === 0) return false
                v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: '' } })
                latest.current.onClear()
                return true
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          placeholder('a condition, or ORDER BY …  (Enter runs it, Esc clears)'),
          theme,
          oneLine,
          EditorView.contentAttributes.of({
            id,
            'aria-label': 'Filter rows',
            spellcheck: 'false',
            autocorrect: 'off',
            autocapitalize: 'off',
          }),
          EditorView.domEventHandlers({
            focus: (_e, v) => {
              if (v.state.doc.length === 0) queueMicrotask(() => startCompletion(v))
              return false
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) latest.current.onChange(update.state.doc.toString())
          }),
        ],
      }),
    })
    view.current = editor
    return () => {
      view.current = null
      editor.destroy()
    }
  }, [])

  // A filter set elsewhere (cleared, or a different tab's) replaces the text.
  useEffect(() => {
    const editor = view.current
    if (editor && editor.state.doc.toString() !== value) {
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } })
    }
  }, [value])

  return (
    <div
      ref={host}
      className="h-6 min-w-0 flex-1 overflow-hidden rounded-r border border-border bg-bg font-mono focus-within:border-accent"
    />
  )
}
