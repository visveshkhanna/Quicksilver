// What Quicksilver keeps between runs: the commands in
// `src-tauri/src/saved.rs`, with types generated from `qs-store`.

import { invoke } from '@tauri-apps/api/core'
import type { Buffer } from './generated/Buffer'
import type { CatalogEntry } from './generated/CatalogEntry'
import type { HistoryEntry } from './generated/HistoryEntry'
import type { HistoryQuery } from './generated/HistoryQuery'
import type { ImportResult } from './generated/ImportResult'
import type { ImportScan } from './generated/ImportScan'
import type { ImportSource } from './generated/ImportSource'
import type { ImportSourceInfo } from './generated/ImportSourceInfo'
import type { Link } from './generated/Link'
import type { LinkEnd } from './generated/LinkEnd'
import type { Note } from './generated/Note'
import type { NoteFields } from './generated/NoteFields'
import type { Notice } from './generated/Notice'
import type { ParsedUrl } from './generated/ParsedUrl'
import type { PasswordChange } from './generated/PasswordChange'
import type { Profile } from './generated/Profile'
import type { ProfileFields } from './generated/ProfileFields'
import type { ProfileUsage } from './generated/ProfileUsage'
import type { QueryFields } from './generated/QueryFields'
import type { SavedQuery } from './generated/SavedQuery'
import type { SessionInfo } from './types'

export type { Auth } from './generated/Auth'
export type { Buffer } from './generated/Buffer'
export type { CatalogEntry } from './generated/CatalogEntry'
export type { Color } from './generated/Color'
export type { HistoryEntry } from './generated/HistoryEntry'
export type { HistoryQuery } from './generated/HistoryQuery'
export type { ImportCandidate } from './generated/ImportCandidate'
export type { ImportResult } from './generated/ImportResult'
export type { ImportScan } from './generated/ImportScan'
export type { ImportSkipped } from './generated/ImportSkipped'
export type { ImportSource } from './generated/ImportSource'
export type { ImportSourceInfo } from './generated/ImportSourceInfo'
export type { Link } from './generated/Link'
export type { LinkEnd } from './generated/LinkEnd'
export type { Mode } from './generated/Mode'
export type { Note } from './generated/Note'
export type { NoteFields } from './generated/NoteFields'
export type { Notice } from './generated/Notice'
export type { ParsedUrl } from './generated/ParsedUrl'
export type { PasswordChange } from './generated/PasswordChange'
export type { Profile } from './generated/Profile'
export type { ProfileFields } from './generated/ProfileFields'
export type { ProfileUsage } from './generated/ProfileUsage'
export type { QueryFields } from './generated/QueryFields'
export type { SavedQuery } from './generated/SavedQuery'
export type { SslMode } from './generated/SslMode'

export const storeNotices = (): Promise<Notice[]> => invoke('store_notices')

export const listProfiles = (): Promise<Profile[]> => invoke('list_profiles')

export const createProfile = (
  fields: ProfileFields,
  password: PasswordChange = { kind: 'keep' },
): Promise<Profile> => invoke('create_profile', { fields, password })

export const updateProfile = (
  id: string,
  fields: ProfileFields,
  password: PasswordChange = { kind: 'keep' },
): Promise<Profile> => invoke('update_profile', { id, fields, password })

export const deleteProfile = (id: string): Promise<void> => invoke('delete_profile', { id })

/**
 * Opens a session for a saved connection, in `database` or the profile's
 * own. Rejects with `{ kind: 'passwordNeeded' }` when it uses a saved
 * password and none is saved; call again with the password the user typed.
 */
export const connectProfile = (
  id: string,
  database: string | null = null,
  password: string | null = null,
): Promise<SessionInfo> => invoke('connect_profile', { id, database, password })

/** Connects with unsaved form fields and disconnects. */
export const testConnection = (
  fields: ProfileFields,
  id: string | null,
  password: string | null,
): Promise<void> => invoke('test_connection', { fields, id, password })

export const parseUrl = (url: string): Promise<ParsedUrl> => invoke('parse_url', { url })

/** The clients connections can be imported from, and which are on this machine. */
export const importSources = (): Promise<ImportSourceInfo[]> => invoke('import_sources')

/** The connections `source` has saved on this machine. Never includes a password. */
export const importScan = (source: ImportSource): Promise<ImportScan> => invoke('import_scan', { source })

/**
 * Imports the connections of `source` with these candidate `key`s. With
 * `passwords`, their saved passwords are kept, encrypted (read again in
 * Rust; they never reach the UI).
 */
export const importConnections = (
  source: ImportSource,
  keys: string[],
  passwords: boolean,
): Promise<ImportResult> => invoke('import_connections', { source, keys, passwords })

/** What deleting a connection would take with it, besides its tabs. */
export const profileUsage = (id: string): Promise<ProfileUsage> => invoke('profile_usage', { id })

export const refreshCatalog = (session: number, profileId: string, database: string | null): Promise<void> =>
  invoke('refresh_catalog', { session, profileId, database })

/** Reads one database's schemas and objects into the catalog cache. */
export const indexDatabase = (session: number, profileId: string, database: string): Promise<void> =>
  invoke('index_database', { session, profileId, database })

export const catalog = (profileId: string | null = null): Promise<CatalogEntry[]> =>
  invoke('catalog', { profileId })

export const history = (query: HistoryQuery = {}): Promise<HistoryEntry[]> => invoke('history', { query })

export const clearHistory = (profileId: string | null = null): Promise<void> =>
  invoke('clear_history', { profileId })

export const savedQueries = (profileId: string | null = null): Promise<SavedQuery[]> =>
  invoke('saved_queries', { profileId })

/** Saves a query: a new one (first in the list) without `id`, a change with one. */
export const saveQuery = (fields: QueryFields): Promise<SavedQuery> => invoke('save_query', { fields })

/** Puts the saved queries in this order. */
export const reorderQueries = (ids: string[]): Promise<void> => invoke('reorder_queries', { ids })

/** Counts a run of a saved query from the list. */
export const queryRan = (id: string): Promise<void> => invoke('query_ran', { id })

export const deleteQuery = (id: string): Promise<void> => invoke('delete_query', { id })

/** Notes: one connection's, or every connection's (agents' suggestions included). */
export const notes = (profileId: string | null = null): Promise<Note[]> => invoke('notes', { profileId })

/** Saves a note the user wrote or changed; it is the user's, and kept. */
export const saveNote = (fields: NoteFields): Promise<Note> => invoke('save_note', { fields })

/** Keeps a note an agent suggested. */
export const keepNote = (id: number): Promise<void> => invoke('keep_note', { id })

/** Deletes a note, or dismisses a suggestion. */
export const deleteNote = (id: number): Promise<void> => invoke('delete_note', { id })

/** Every link between columns of different connections or databases. */
export const links = (): Promise<Link[]> => invoke('links')

/** Remembers that two columns hold the same values; an existing link (either way round) is kept. */
export const saveLink = (from: LinkEnd, to: LinkEnd): Promise<Link> => invoke('save_link', { from, to })

export const deleteLink = (id: number): Promise<void> => invoke('delete_link', { id })

export const buffers = (): Promise<Buffer[]> => invoke('buffers')

export const saveBuffer = (buffer: Omit<Buffer, 'updatedMs'>): Promise<void> =>
  invoke('save_buffer', { buffer: { ...buffer, updatedMs: 0 } })

export const deleteBuffer = (id: string): Promise<void> => invoke('delete_buffer', { id })

export const getLayout = <T>(key: string): Promise<T | null> => invoke('get_layout', { key })

export const setLayout = (key: string, value: unknown): Promise<void> => invoke('set_layout', { key, value })
