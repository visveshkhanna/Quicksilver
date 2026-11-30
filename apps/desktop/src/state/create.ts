// Creating databases, schemas and tables. The UI describes what to create;
// Rust generates the statements, checks them, shows them for review and
// runs them again from the same description.

import { save } from '@tauri-apps/plugin-dialog'
import * as ipc from '../ipc/commands'
import type { CreateObject, TableDesign } from '../ipc/types'
import { engineInfo } from '../lib/engines'
import {
  activeTab,
  closeDialog,
  closeTab,
  type Designer,
  ensureSession,
  errorText,
  isQsError,
  loadNode,
  type NodeRef,
  newTab,
  openDialog,
  openTable,
  profileById,
  renameTab,
  reveal,
  saveProfile,
  say,
  updateTab,
  useApp,
} from './app'

const get = useApp.getState

/** Why nothing can be created on this connection, or `null` when it can. */
export function cannotCreate(profileId: string): string | null {
  const profile = profileById(profileId)
  if (!profile) return 'That connection no longer exists.'
  if (profile.mode === 'readOnly') return `${profile.name} is read-only.`
  return null
}

function refused(profileId: string): boolean {
  const why = cannotCreate(profileId)
  if (why) say(why, true)
  return why !== null
}

/** Starts creating a database on a connection: a name, or for SQLite a new file. */
export function newDatabase(profileId: string) {
  const profile = profileById(profileId)
  if (!profile || refused(profileId)) return
  if (engineInfo(profile.engine).fileBased) {
    void newDatabaseFile(profileId)
    return
  }
  openDialog({ kind: 'createNamed', what: 'database', profileId, database: null })
}

/** Starts creating a schema in a database. */
export function newSchema(profileId: string, database: string | null) {
  if (refused(profileId)) return
  openDialog({ kind: 'createNamed', what: 'schema', profileId, database })
}

/**
 * SQLite: a new, empty database file, saved as a new connection beside the
 * one it was asked from, and shown in the navigator.
 */
async function newDatabaseFile(profileId: string) {
  const profile = profileById(profileId)
  if (!profile) return
  const folder = profile.path ? profile.path.replace(/[^/\\]+$/, '') : undefined
  let path: string | null
  try {
    path = await save({
      title: 'New SQLite database',
      defaultPath: folder ? `${folder}new.db` : 'new.db',
      filters: [{ name: 'SQLite database', extensions: ['db', 'sqlite', 'sqlite3'] }],
    })
  } catch (err) {
    say(`Could not ask for a file: ${errorText(err)}`, true)
    return
  }
  if (!path) return
  try {
    await ipc.createSqliteFile(path)
    const { id, createdMs, updatedMs, ...fields } = profile
    const name =
      path
        .split(/[/\\]/)
        .pop()
        ?.replace(/\.(db|sqlite3?)$/i, '') || 'new database'
    const made = await saveProfile(null, { ...fields, name, path, mode: 'readWrite' }, { kind: 'keep' })
    say(`Created ${path}`)
    void reveal({ kind: 'connection', profileId: made.id })
  } catch (err) {
    say(`Could not create the database: ${errorText(err)}`, true)
  }
}

/** The statements for `object` on a connection, connecting if needed. */
export async function planFor(profileId: string, database: string | null, object: CreateObject) {
  const session = await ensureSession(profileId, database)
  return ipc.planCreate(session.id, object)
}

/** The words for an error from planning or creating. */
export function createError(err: unknown): string {
  if (isQsError(err) && err.kind === 'cancelled') return 'Cancelled.'
  return errorText(err)
}

/** Shows the statements for review; `done` runs after they ran. */
export async function reviewCreate(
  title: string,
  profileId: string,
  database: string | null,
  object: CreateObject,
  done: () => void,
) {
  if (refused(profileId)) return
  let statements: string[]
  try {
    statements = await planFor(profileId, database, object)
  } catch (err) {
    say(createError(err), true)
    return
  }
  openDialog({
    kind: 'reviewCreate',
    title,
    profileId,
    database,
    object,
    statements,
    error: null,
    applying: false,
    done,
  })
}

/** Runs what the review dialog shows. */
export async function applyCreate() {
  const dialog = get().dialog
  if (dialog?.kind !== 'reviewCreate' || dialog.applying) return
  const setDialog = (change: Partial<typeof dialog>) => {
    const now = get().dialog
    if (now?.kind === 'reviewCreate') useApp.setState({ dialog: { ...now, ...change } })
  }
  setDialog({ applying: true, error: null })
  try {
    const session = await ensureSession(dialog.profileId, dialog.database)
    const ran = await ipc.createObject(session.id, dialog.object)
    if (ran.join('\n') !== dialog.statements.join('\n')) {
      // Rust generates them again; it would be a bug for them to differ.
      say('The statements that ran differ from the ones reviewed; check the result.', true)
    }
    closeDialog()
    dialog.done()
  } catch (err) {
    setDialog({ applying: false, error: createError(err) })
  }
}

/** Creates a database or schema by name, after review, and shows it. */
export function createNamed(
  what: 'database' | 'schema',
  profileId: string,
  database: string | null,
  name: string,
) {
  const object: CreateObject = { kind: what, name }
  void reviewCreate(`Create ${what} ${name}`, profileId, database, object, () => {
    say(`Created ${what} ${name}`)
    const created: NodeRef =
      what === 'database'
        ? { kind: 'database', profileId, database: name }
        : { kind: 'schema', profileId, database: database ?? '', schema: name }
    const parent: NodeRef =
      what === 'database'
        ? { kind: 'connection', profileId }
        : { kind: 'database', profileId, database: database ?? '' }
    void loadNode(parent, true).then(() => reveal(created))
  })
}

// --- The table designer -------------------------------------------------------

/** A blank design: an `id` key column to start from. */
function blankDesign(schema: string | null, engine: Parameters<typeof engineInfo>[0]): TableDesign {
  const id =
    engine === 'sqlite' ? 'integer' : engine === 'postgres' ? 'bigint generated always as identity' : 'bigint'
  return {
    schema,
    name: '',
    columns: [{ name: 'id', dataType: id, nullable: false, default: null, primaryKey: true }],
    indexes: [],
    foreignKeys: [],
    checks: [],
  }
}

/** Opens a table designer tab for a new table in `schema`. */
export function openTableDesigner(profileId: string, database: string | null, schema: string | null) {
  const profile = profileById(profileId)
  if (!profile || refused(profileId)) return
  const tab = newTab({ profileId, database })
  const designer: Designer = {
    design: blankDesign(schema ?? engineInfo(profile.engine).defaultSchema, profile.engine),
    profileId,
    database,
    created: false,
  }
  updateTab(tab.id, { designer })
  renameTab(tab.id, 'New table')
}

/** Changes the design in tab `tabId`. */
export function editDesign(tabId: string, change: (design: TableDesign) => TableDesign) {
  updateTab(tabId, (tab) =>
    tab.designer ? { designer: { ...tab.designer, design: change(tab.designer.design) } } : {},
  )
}

/** Whether the front tab is a designer with something to create. */
export function designerReady(): boolean {
  const designer = activeTab()?.designer
  return Boolean(designer && !designer.created)
}

/** Reviews the front designer's statements, then creates the table. */
export function reviewDesign() {
  const tab = activeTab()
  const designer = tab?.designer
  if (!tab || !designer || designer.created) return
  const { design, profileId, database } = designer
  void reviewCreate(
    `Create table ${design.name || '(unnamed)'}`,
    profileId,
    database,
    { kind: 'table', design },
    () => {
      updateTab(tab.id, (t) => (t.designer ? { designer: { ...t.designer, created: true } } : {}))
      renameTab(tab.id, design.name)
      say(`Created table ${design.name}`)
      const schema = design.schema ?? ''
      const object: NodeRef = {
        kind: 'object',
        profileId,
        database: database ?? '',
        schema,
        object: { name: design.name, kind: 'table' },
      }
      void loadNode({ kind: 'schema', profileId, database: database ?? '', schema }, true).then(() =>
        reveal(object),
      )
    },
  )
}

/** Opens the table a designer created, in place of the designer. */
export async function openCreated(tabId: string) {
  const tab = get().tabs.find((t) => t.id === tabId)
  const designer = tab?.designer
  if (!designer) return
  await openTable(
    { profileId: designer.profileId, database: designer.database },
    designer.design.schema,
    designer.design.name,
  )
  closeTab(tabId)
}
