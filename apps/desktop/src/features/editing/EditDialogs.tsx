// The dialogs that stand between the user and anything that changes data:
// reviewing the statements an edit runs, confirming a script that changes
// the schema, and adding a row.

import { useState } from 'react'
import { Button, Modal } from '../../app/ui'
import { addInsert, applyDraft, closeDialog, dropEdit, useApp } from '../../state/app'

function StatementList({ statements, onDrop }: { statements: string[]; onDrop?: (index: number) => void }) {
  return (
    <ol className="m-0 max-h-[50vh] list-none overflow-auto p-0 font-mono text-[12px]">
      {statements.map((sql, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: statements are positional
        <li key={i} className="flex gap-2 border-b border-border/60 px-1 py-1.5 last:border-0">
          <span className="w-6 shrink-0 text-right text-muted">{i + 1}</span>
          <code className="min-w-0 flex-1 break-all whitespace-pre-wrap select-text">{sql};</code>
          {onDrop && (
            <button
              type="button"
              onClick={() => onDrop(i)}
              title="Take this change out; the rest stay"
              className="shrink-0 self-start rounded border border-border bg-raised px-1.5 font-sans text-[11px] hover:bg-border/60"
            >
              Undo
            </button>
          )}
        </li>
      ))}
    </ol>
  )
}

/** Every statement an edit will run, read before anything runs. */
export function ReviewChanges() {
  const dialog = useApp((s) => (s.dialog?.kind === 'review' ? s.dialog : null))
  if (!dialog) return null
  const n = dialog.statements.length
  return (
    <Modal title="Review changes" onClose={closeDialog} width={720}>
      <div className="flex flex-col gap-3 p-4">
        <p className="m-0 text-muted">
          {n} statement{n === 1 ? '' : 's'} will run in one transaction. If any of them changes anything other
          than exactly one row, all of them are undone and nothing is saved.
        </p>
        <StatementList
          statements={dialog.statements}
          onDrop={
            dialog.applying
              ? undefined
              : (i) => {
                  const edit = dialog.edits[i]
                  if (edit) void dropEdit(dialog.tabId, edit, i)
                }
          }
        />
        {dialog.error && (
          <p role="alert" className="m-0 rounded border border-danger/40 bg-danger/8 px-3 py-2 text-danger">
            {dialog.error}
          </p>
        )}
        <div className="-mx-4 -mb-4 mt-1 flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button onClick={closeDialog} autoFocus>
            Back to editing
          </Button>
          <Button kind="primary" onClick={() => void applyDraft()} disabled={dialog.applying}>
            {dialog.applying ? 'Saving…' : 'Save in one transaction'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

/** A read-write connection asks before statements that change the schema. */
export function ConfirmRun() {
  const dialog = useApp((s) => (s.dialog?.kind === 'confirmRun' ? s.dialog : null))
  if (!dialog) return null
  return (
    <Modal title="Change the schema?" onClose={closeDialog} width={640}>
      <div className="flex flex-col gap-3 p-4">
        <p className="m-0">{dialog.message}</p>
        <p className="m-0 text-[12px] text-muted">
          This connection is read-write, so it asks first. A connection in full mode runs these without
          asking.
        </p>
        <StatementList statements={dialog.statements} />
        <div className="-mx-4 -mb-4 mt-1 flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button onClick={closeDialog}>Don’t run</Button>
          <Button
            kind="danger"
            onClick={() => {
              closeDialog()
              dialog.run()
            }}
          >
            Run the script
          </Button>
        </div>
      </div>
    </Modal>
  )
}

type Field = { mode: 'value' | 'null' | 'default'; text: string }

const MODES: [Field['mode'], string][] = [
  ['value', 'Value'],
  ['null', 'NULL'],
  ['default', 'Default'],
]

/**
 * A new row, column by column. Each column is a value (empty means an empty
 * string), NULL, or left to the table's default (not sent at all).
 */
export function InsertRow() {
  const dialog = useApp((s) => (s.dialog?.kind === 'insertRow' ? s.dialog : null))
  const tab = useApp((s) => s.tabs.find((t) => t.id === dialog?.tabId))
  const result = tab?.run?.results[tab.run.shown]
  const [fields, setFields] = useState<Record<number, Field>>({})
  if (!dialog || !tab || !result) return null
  const fieldOf = (i: number): Field => fields[i] ?? { mode: 'default', text: '' }
  const set = (i: number, change: Partial<Field>) =>
    setFields((f) => ({ ...f, [i]: { ...fieldOf(i), ...change } }))
  return (
    <Modal title={`Add a row to ${result.edit?.table ?? 'the table'}`} onClose={closeDialog} width={620}>
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          const values: Record<number, string | null> = {}
          for (const [i, f] of Object.entries(fields)) {
            if (f.mode === 'value') values[Number(i)] = f.text
            else if (f.mode === 'null') values[Number(i)] = null
          }
          addInsert(tab.id, result.resultId, values)
          setFields({})
          closeDialog()
        }}
      >
        <div className="grid max-h-[55vh] grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1.5 overflow-auto">
          {result.columns.map((c, i) => {
            const f = fieldOf(i)
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
              <div key={i} className="contents">
                <label htmlFor={`insert-${i}`} className="text-right">
                  {c.name} <span className="text-[11px] text-muted">{c.dbType}</span>
                </label>
                <input
                  id={`insert-${i}`}
                  value={f.mode === 'value' ? f.text : ''}
                  placeholder={f.mode === 'null' ? 'NULL' : f.mode === 'default' ? 'DEFAULT' : 'empty string'}
                  // Typing gives the column a value.
                  onChange={(e) => set(i, { mode: 'value', text: e.target.value })}
                  spellCheck={false}
                  className={`rounded border border-border bg-bg px-2 py-1 font-mono text-[12px] outline-none focus:border-accent ${
                    f.mode === 'value' ? '' : 'placeholder:italic'
                  }`}
                />
                <fieldset className="m-0 flex rounded border border-border p-0 text-[11px]">
                  <legend className="sr-only">What to insert for {c.name}</legend>
                  {MODES.map(([mode, label]) => (
                    <label
                      key={mode}
                      className={`cursor-default px-1.5 py-0.5 first-of-type:rounded-l last:rounded-r has-focus-visible:outline-2 has-focus-visible:outline-accent ${
                        f.mode === mode ? 'bg-raised font-medium text-fg' : 'text-muted hover:text-fg'
                      }`}
                    >
                      <input
                        type="radio"
                        name={`insert-mode-${i}`}
                        checked={f.mode === mode}
                        onChange={() => set(i, { mode })}
                        className="sr-only"
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>
              </div>
            )
          })}
        </div>
        <p className="m-0 text-[12px] text-muted">
          Default leaves the column out, so the table’s default applies; a value left empty is an empty
          string. The row is added to the changes to review.
        </p>
        <div className="-mx-4 -mb-4 mt-1 flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button kind="primary" type="submit">
            Add to changes
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/** A yes-or-no question before something that cannot be taken back. */
export function Confirm() {
  const dialog = useApp((s) => (s.dialog?.kind === 'confirm' ? s.dialog : null))
  if (!dialog) return null
  return (
    <Modal title={dialog.title} onClose={closeDialog} width={480}>
      <div className="flex flex-col gap-3 p-4">
        <p className="m-0">{dialog.message}</p>
        <div className="-mx-4 -mb-4 mt-1 flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button
            kind="danger"
            onClick={() => {
              closeDialog()
              dialog.run()
            }}
          >
            {dialog.confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

/** Asks for one line of text, such as a folder's name. */
export function Prompt() {
  const dialog = useApp((s) => (s.dialog?.kind === 'prompt' ? s.dialog : null))
  const [value, setValue] = useState(dialog?.initial ?? '')
  const [problem, setProblem] = useState<string | null>(null)
  if (!dialog) return null
  const submit = () => {
    const why = dialog.check(value)
    if (why !== null) {
      setProblem(why)
      return
    }
    closeDialog()
    dialog.run(value.trim())
  }
  return (
    <Modal title={dialog.title} onClose={closeDialog} width={420}>
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <label className="flex flex-col gap-1.5">
          <span className="text-muted">{dialog.label}</span>
          <input
            data-autofocus
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setProblem(null)
            }}
            onFocus={(e) => e.currentTarget.select()}
            list={dialog.suggestions ? 'prompt-suggestions' : undefined}
            aria-invalid={problem !== null}
            className="rounded border border-border bg-bg px-2 py-1 outline-none focus:border-accent aria-invalid:border-danger"
          />
        </label>
        {dialog.suggestions && (
          <datalist id="prompt-suggestions">
            {dialog.suggestions.map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
        )}
        {problem && (
          <p role="alert" className="m-0 text-[12px] text-danger">
            {problem}
          </p>
        )}
        <div className="-mx-4 -mb-4 mt-1 flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button kind="primary" type="submit">
            {dialog.confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
