// Notes in the Inspector (about the selected connection, database or table)
// and agents' suggestions waiting for the user's say.

import { useState } from 'react'
import { Button } from '../../app/ui'
import type { Note } from '../../ipc/store'
import { profileById } from '../../state/app'
import { deleteNote, keepNote, notesAbout, saveNote, useNotes } from '../../state/notes'

/** The notes about `subject` (`schema.table`) of a connection, or about the connection itself. */
export function NotesSection({
  profileId,
  database,
  subject,
}: {
  profileId: string
  database: string | null
  subject: string | null
}) {
  const all = useNotes((s) => s.notes)
  const notes = notesAbout(all, profileId, subject)
  const kept = notes.filter((n) => n.kept)
  const waiting = notes.filter((n) => !n.kept)
  const [adding, setAdding] = useState(false)
  return (
    <section aria-label="Notes" className="mt-4">
      <h3 className="m-0 mb-1 flex items-center text-[11px] font-semibold tracking-wide text-muted uppercase">
        Notes {kept.length > 0 && <span className="ml-1 font-normal">{kept.length}</span>}
        {!adding && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="ml-auto rounded px-1 text-[11px] font-normal tracking-normal normal-case hover:bg-raised hover:text-fg"
          >
            + Add
          </button>
        )}
      </h3>
      {kept.length === 0 && waiting.length === 0 && !adding && (
        <p className="m-0 text-[12px] text-muted">
          What is worth knowing here: what a column’s values mean, a table to avoid. Agents read your notes.
        </p>
      )}
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {waiting.map((n) => (
          <li key={n.id}>
            <Suggestion note={n} />
          </li>
        ))}
        {kept.map((n) => (
          <li key={n.id}>
            <NoteItem
              note={n}
              showSubject={subject === null ? false : n.subject?.toLowerCase() !== subject.toLowerCase()}
            />
          </li>
        ))}
      </ul>
      {adding && (
        <NoteEditor
          initial=""
          onCancel={() => setAdding(false)}
          onSave={async (text) => {
            if (await saveNote({ profileId, database, subject, text })) setAdding(false)
          }}
        />
      )}
    </section>
  )
}

function NoteItem({ note, showSubject }: { note: Note; showSubject: boolean }) {
  const [editing, setEditing] = useState(false)
  if (editing) {
    return (
      <NoteEditor
        initial={note.text}
        onCancel={() => setEditing(false)}
        onSave={async (text) => {
          if (await saveNote({ ...note, text })) setEditing(false)
        }}
      />
    )
  }
  return (
    <div className="group rounded border border-border px-2 py-1 text-[12px]">
      {showSubject && note.subject && <div className="font-mono text-[11px] text-muted">{note.subject}</div>}
      <p className="m-0 whitespace-pre-wrap select-text">{note.text}</p>
      <div className="mt-0.5 flex gap-2 text-[11px] text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        {note.source && <span>from {note.source}</span>}
        <button type="button" onClick={() => setEditing(true)} className="ml-auto hover:text-fg">
          Edit
        </button>
        <button type="button" onClick={() => void deleteNote(note.id)} className="hover:text-danger">
          Delete
        </button>
      </div>
    </div>
  )
}

function NoteEditor({
  initial,
  onSave,
  onCancel,
}: {
  initial: string
  onSave: (text: string) => void | Promise<void>
  onCancel: () => void
}) {
  const [text, setText] = useState(initial)
  return (
    <div className="mt-1 flex flex-col gap-1">
      <textarea
        // biome-ignore lint/a11y/noAutofocus: opened to write in
        autoFocus
        aria-label="Note"
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void onSave(text)
          if (e.key === 'Escape') onCancel()
        }}
        placeholder="status 3 means refunded"
        className="resize-y rounded border border-border bg-bg px-2 py-1 text-[12px]"
      />
      <div className="flex justify-end gap-1">
        <Button small onClick={onCancel}>
          Cancel
        </Button>
        <Button small kind="primary" disabled={text.trim() === ''} onClick={() => void onSave(text)}>
          Save
        </Button>
      </div>
    </div>
  )
}

/** An agent's suggestion: keep it, change it first, or dismiss it. */
export function Suggestion({ note, where = false }: { note: Note; where?: boolean }) {
  const [editing, setEditing] = useState(false)
  const profile = profileById(note.profileId)
  if (editing) {
    return (
      <NoteEditor
        initial={note.text}
        onCancel={() => setEditing(false)}
        onSave={async (text) => {
          // Saving the user's version keeps it, as theirs.
          if (await saveNote({ ...note, text })) {
            await keepNote(note.id)
            setEditing(false)
          }
        }}
      />
    )
  }
  return (
    <div className="rounded border border-accent/40 bg-accent/8 px-2 py-1.5 text-[12px]">
      <div className="text-[11px] text-muted">
        {note.source ?? 'An agent'} suggests remembering
        {where && (
          <>
            {' '}
            about{' '}
            <span className="font-mono">{[profile?.name, note.subject].filter(Boolean).join(' · ')}</span>
          </>
        )}
        :
      </div>
      <p className="m-0 my-1 whitespace-pre-wrap">{note.text}</p>
      <div className="flex gap-1">
        <Button small kind="primary" onClick={() => void keepNote(note.id)}>
          Keep
        </Button>
        <Button small onClick={() => setEditing(true)}>
          Edit
        </Button>
        <Button small className="ml-auto" onClick={() => void deleteNote(note.id)}>
          Dismiss
        </Button>
      </div>
    </div>
  )
}

/** Every suggestion waiting for the user, wherever it is about. */
export function WaitingSuggestions() {
  // The list itself is selected (a filtered copy would be new on every read).
  const notes = useNotes((s) => s.notes)
  const waiting = notes.filter((n) => !n.kept)
  if (waiting.length === 0) return null
  return (
    <section
      aria-label="Suggested notes"
      className="flex max-h-56 shrink-0 flex-col gap-1 overflow-auto px-2 pt-2"
    >
      {waiting.map((n) => (
        <Suggestion key={n.id} note={n} where />
      ))}
    </section>
  )
}
