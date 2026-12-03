// Notes: what the user knows about a connection, a database or a table, for
// themselves and for agents. Agents may suggest notes; a suggestion waits
// here until the user keeps or dismisses it, and agents never read it before.

import { create } from 'zustand'
import type { Note } from '../ipc/store'
import * as saved from '../ipc/store'
import { errorText, say } from './app'

export type NotesState = { notes: Note[]; loaded: boolean }

export const useNotes = create<NotesState>(() => ({ notes: [], loaded: false }))
const set = useNotes.setState

export function resetNotes() {
  set({ notes: [], loaded: false }, true)
}

export async function loadNotes() {
  try {
    set({ notes: await saved.notes(), loaded: true })
  } catch (err) {
    say(`Could not read the notes: ${errorText(err)}`, true)
  }
}

/** An agent suggested a note. */
export function noteSuggested(note: Note) {
  set((s) => ({ notes: [...s.notes.filter((n) => n.id !== note.id), note] }))
}

/** Saves a new note, or a change to one. */
export async function saveNote(fields: {
  id?: number
  profileId: string
  database: string | null
  subject: string | null
  text: string
}): Promise<boolean> {
  try {
    const note = await saved.saveNote({ id: fields.id ?? null, source: null, kept: true, ...fields })
    set((s) => ({
      notes: s.notes.some((n) => n.id === note.id)
        ? s.notes.map((n) => (n.id === note.id ? note : n))
        : [...s.notes, note],
    }))
    return true
  } catch (err) {
    say(errorText(err), true)
    return false
  }
}

export async function keepNote(id: number) {
  try {
    await saved.keepNote(id)
    set((s) => ({ notes: s.notes.map((n) => (n.id === id ? { ...n, kept: true } : n)) }))
  } catch (err) {
    say(errorText(err), true)
  }
}

/** Deletes a note, or dismisses a suggestion. */
export async function deleteNote(id: number) {
  try {
    await saved.deleteNote(id)
    set((s) => ({ notes: s.notes.filter((n) => n.id !== id) }))
  } catch (err) {
    say(errorText(err), true)
  }
}

/** The notes about `profileId`, about `subject` when given (its columns' too). */
export function notesAbout(notes: Note[], profileId: string, subject: string | null): Note[] {
  return notes.filter(
    (n) =>
      n.profileId === profileId &&
      (subject === null
        ? n.subject === null
        : n.subject !== null &&
          (n.subject.toLowerCase() === subject.toLowerCase() ||
            n.subject.toLowerCase().startsWith(`${subject.toLowerCase()}.`))),
  )
}
