// Small dialogs for creating a database or a schema by name, and the review
// every create goes through: the exact statements, before anything runs.

import { useEffect, useState } from 'react'
import { Button, Modal } from '../../app/ui'
import { engineInfo } from '../../lib/engines'
import { closeDialog, profileById, useApp } from '../../state/app'
import { applyCreate, createError, createNamed, planFor } from '../../state/create'

/** A name for a new database or schema, with the statement it makes as it is typed. */
export function CreateNamed() {
  const dialog = useApp((s) => (s.dialog?.kind === 'createNamed' ? s.dialog : null))
  const [name, setName] = useState('')
  const [sql, setSql] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (!dialog || name.trim() === '') {
      setSql(null)
      setProblem(null)
      return
    }
    let current = true
    const timer = setTimeout(() => {
      planFor(dialog.profileId, dialog.database, { kind: dialog.what, name }).then(
        (statements) => {
          if (!current) return
          setSql(statements.join(';\n'))
          setProblem(null)
        },
        (err) => current && setProblem(createError(err)),
      )
    }, 150)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [dialog, name])

  if (!dialog) return null
  const profile = profileById(dialog.profileId)
  const where = dialog.what === 'database' ? profile?.name : `${profile?.name} / ${dialog.database}`
  return (
    <Modal title={`New ${dialog.what}`} onClose={closeDialog} width={480}>
      <form
        className="flex flex-col gap-3 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim() === '' || problem) return
          createNamed(dialog.what, dialog.profileId, dialog.database, name.trim())
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-muted">
            Name of the new {dialog.what} on <b className="font-medium text-fg">{where}</b>
          </span>
          <input
            // biome-ignore lint/a11y/noAutofocus: the name is all this dialog asks for
            autoFocus
            data-autofocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="rounded border border-border bg-bg px-2 py-1 font-mono"
            aria-label={`${dialog.what} name`}
          />
        </label>
        <pre className="m-0 min-h-9 rounded bg-raised px-2 py-1.5 font-mono text-[12px] whitespace-pre-wrap text-muted select-text">
          {problem ? <span className="text-danger">{problem}</span> : sql ? `${sql};` : ' '}
        </pre>
        <div className="-mx-4 -mb-4 flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button type="submit" kind="primary" disabled={name.trim() === '' || problem !== null}>
            Review…
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/** The statements a create runs, read before anything runs. */
export function ReviewCreate() {
  const dialog = useApp((s) => (s.dialog?.kind === 'reviewCreate' ? s.dialog : null))
  const engine = useApp((s) => s.profiles.find((p) => p.id === dialog?.profileId)?.engine)
  if (!dialog || !engine) return null
  const info = engineInfo(engine)
  const n = dialog.statements.length
  const atomic = info.transactionalDdl && dialog.object.kind !== 'database'
  return (
    <Modal title={dialog.title} onClose={closeDialog} width={720}>
      <div className="flex flex-col gap-3 p-4">
        <p className="m-0 text-muted">
          {n === 1
            ? 'This statement will run.'
            : atomic
              ? `These ${n} statements will run in one transaction: if one fails, none of them stays.`
              : `These ${n} statements will run one by one.`}
        </p>
        {!atomic && n > 1 && (
          <p className="m-0 rounded border border-warning/40 bg-warning/10 px-3 py-2 text-[12px]">
            {info.name} cannot undo schema changes, so if a later statement fails, the earlier ones stay.
          </p>
        )}
        <ol className="m-0 max-h-[50vh] list-none overflow-auto rounded border border-border p-0 font-mono text-[12px]">
          {dialog.statements.map((sql, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: statements are positional
            <li key={i} className="flex gap-2 border-b border-border/60 px-2 py-1.5 last:border-0">
              <span className="w-5 shrink-0 text-right text-muted">{i + 1}</span>
              <code className="min-w-0 flex-1 break-all whitespace-pre-wrap select-text">{sql};</code>
            </li>
          ))}
        </ol>
        {dialog.error && (
          <p
            role="alert"
            className="m-0 rounded border border-danger/40 bg-danger/8 px-3 py-2 text-danger select-text"
          >
            {dialog.error}
          </p>
        )}
        <div className="-mx-4 -mb-4 mt-1 flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button onClick={closeDialog} autoFocus>
            Back
          </Button>
          <Button kind="primary" onClick={() => void applyCreate()} disabled={dialog.applying}>
            {dialog.applying ? 'Creating…' : 'Create'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
