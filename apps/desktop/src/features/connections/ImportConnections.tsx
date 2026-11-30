// Bringing saved connections over from other clients (DBeaver so far). The
// scan and the import both run in Rust; passwords go from the client's files
// to the saved passwords and never pass through the UI.

import { useEffect, useMemo, useState } from 'react'
import { EngineBadge } from '../../app/EngineBadge'
import { Icon } from '../../app/icons'
import { Button, Modal } from '../../app/ui'
import {
  type ImportCandidate,
  type ImportScan,
  type ImportSource,
  type ImportSourceInfo,
  importScan,
  importSources,
} from '../../ipc/store'
import { engineInfo } from '../../lib/engines'
import { closeDialog, errorText, importConnections, reveal, useApp } from '../../state/app'

/** Whether a candidate can be ticked. */
const importable = (c: ImportCandidate) => c.skipped === null && !c.alreadyImported

/** Where each client keeps its connections, for when none were found. */
const WHERE: Record<ImportSource, string> = {
  dbeaver: 'Quicksilver looks where DBeaver keeps its data (DBeaverData/workspace6) for this user.',
}

export function ImportConnections() {
  const asked = useApp((s) => (s.dialog?.kind === 'importConnections' ? s.dialog.source : undefined))
  const [sources, setSources] = useState<ImportSourceInfo[] | null>(null)
  const [source, setSource] = useState<ImportSource | null>(asked ?? null)
  const [scan, setScan] = useState<ImportScan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [passwords, setPasswords] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    importSources()
      .then((list) => {
        setSources(list)
        // The first client found on this computer, unless one was asked for.
        setSource((s) => s ?? (list.find((x) => x.found) ?? list[0])?.source ?? null)
      })
      .catch((err) => setError(errorText(err)))
  }, [])

  useEffect(() => {
    if (!source) return
    setScan(null)
    setError(null)
    importScan(source)
      .then((found) => {
        setScan(found)
        setChosen(new Set(found.candidates.filter(importable).map((c) => c.key)))
      })
      .catch((err) => setError(errorText(err)))
  }, [source])

  const name = sources?.find((x) => x.source === source)?.name ?? 'the client'

  /** The candidates by folder, top level first. */
  const groups = useMemo(() => {
    const byFolder = new Map<string, ImportCandidate[]>()
    for (const c of scan?.candidates ?? []) {
      const key = c.project ?? ''
      byFolder.set(key, [...(byFolder.get(key) ?? []), c])
    }
    // Within a folder, what can be imported first; engines without a driver last.
    const rank = (c: ImportCandidate) => (c.unsupported ? 2 : importable(c) ? 0 : 1)
    return [...byFolder.entries()]
      .map(([folder, list]): [string, ImportCandidate[]] => [
        folder,
        [...list].sort((a, b) => rank(a) - rank(b)),
      ])
      .sort(([a], [b]) => a.localeCompare(b))
  }, [scan])

  const toggle = (key: string, on: boolean) =>
    setChosen((s) => {
      const next = new Set(s)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  const available = scan?.candidates.filter(importable) ?? []
  const withPasswords = available.filter((c) => chosen.has(c.key) && c.hasPassword).length

  const run = async () => {
    setBusy(true)
    try {
      if (!source) return
      const result = await importConnections(source, name, [...chosen], passwords)
      closeDialog()
      const first = result.imported[0]
      if (first) void reveal({ kind: 'connection', profileId: first.id })
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <Modal title="Import from other clients" onClose={closeDialog} width={640}>
      <div className="flex max-h-[65vh] flex-col gap-3 overflow-auto p-4">
        {sources && (
          <fieldset className="m-0 flex flex-wrap gap-2 border-0 p-0">
            <legend className="sr-only">Client</legend>
            {sources.map((x) => (
              <button
                key={x.source}
                type="button"
                aria-pressed={x.source === source}
                onClick={() => setSource(x.source)}
                className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left ${
                  x.source === source ? 'border-accent bg-accent/8' : 'border-border hover:bg-raised'
                }`}
              >
                <span className="font-medium">{x.name}</span>
                <span className="text-[11px] text-muted">
                  {x.found ? 'Found on this computer' : 'Not found'}
                </span>
              </button>
            ))}
            <span className="self-center text-[12px] text-muted">More clients are coming.</span>
          </fieldset>
        )}
        {error && (
          <p role="alert" className="m-0 text-danger">
            {error}
          </p>
        )}
        {source && !scan && !error && <p className="m-0 text-muted">Looking for {name}’s connections…</p>}
        {source && scan && !scan.found && (
          <p className="m-0 text-muted">
            {name} was not found. {WHERE[source]}
          </p>
        )}
        {scan?.found && scan.candidates.length === 0 && (
          <p className="m-0 text-muted">{name} has no saved connections.</p>
        )}
        {scan && scan.candidates.length > 0 && (
          <>
            <div className="flex items-center gap-2 text-[12px] text-muted">
              <span>
                {scan.candidates.length} connection{scan.candidates.length === 1 ? '' : 's'} found. Folders
                come across as projects.
              </span>
              <span className="ml-auto flex gap-1">
                <Button small onClick={() => setChosen(new Set(available.map((c) => c.key)))}>
                  All
                </Button>
                <Button small onClick={() => setChosen(new Set())}>
                  None
                </Button>
              </span>
            </div>
            <div className="rounded border border-border">
              {groups.map(([folder, list]) => (
                <div key={folder || '-'}>
                  {folder && (
                    <div className="flex items-center gap-1.5 border-b border-border bg-raised/50 px-2 py-1 text-[12px] font-medium">
                      <Icon name="folder" className="text-muted" />
                      {folder.split('/').join(' / ')}
                    </div>
                  )}
                  {list.map((c) => (
                    <label
                      key={c.key}
                      className={`flex items-center gap-2 border-b border-border/60 px-2 py-1.5 last:border-0 ${
                        importable(c) ? '' : 'text-muted'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={chosen.has(c.key)}
                        disabled={!importable(c)}
                        onChange={(e) => toggle(c.key, e.target.checked)}
                      />
                      {c.engine ? <EngineBadge engine={c.engine} /> : <span className="size-4 shrink-0" />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{c.name}</span>
                        <span
                          className={`block truncate text-[11px] ${c.skipped && !c.unsupported ? 'text-warning' : 'text-muted'}`}
                        >
                          {c.unsupported
                            ? c.summary
                            : c.skipped
                              ? `Skipped: ${c.skipped}`
                              : c.alreadyImported
                                ? 'Already imported'
                                : c.summary}
                        </span>
                      </span>
                      {c.unsupported && (
                        <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted">
                          {c.engine ? engineInfo(c.engine).name : ''} · not supported yet
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              ))}
            </div>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={passwords}
                onChange={(e) => setPasswords(e.target.checked)}
              />
              <span className="flex flex-col">
                Save their passwords, encrypted
                <span className="text-[12px] text-muted">
                  {withPasswords} of the chosen have one saved in {name}. Without one, you are asked when
                  connecting.
                </span>
              </span>
            </label>
            {scan.notes.length > 0 && (
              <ul className="m-0 list-disc pl-5 text-[12px] text-muted">
                {scan.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-border px-4 py-3">
        <Button onClick={closeDialog}>Cancel</Button>
        <Button kind="primary" onClick={() => void run()} disabled={busy || chosen.size === 0}>
          {chosen.size === 0 ? 'Import' : `Import ${chosen.size} connection${chosen.size === 1 ? '' : 's'}`}
        </Button>
      </div>
    </Modal>
  )
}
