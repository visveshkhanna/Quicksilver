// What the workspace shows before there is a single connection: ways to
// start, AI agents, and the few keys worth knowing.

import { useEffect, useState } from 'react'
import { Icon } from '../../app/icons'
import { Kbd } from '../../app/Kbd'
import logo from '../../app/logo.svg'
import { importScan, importSources } from '../../ipc/store'
import { openDialog } from '../../state/app'
import { openSample } from '../../state/onboarding'

function Choice({
  title,
  text,
  onClick,
  primary,
  icon,
}: {
  title: string
  text: string
  onClick: () => void
  primary?: boolean
  icon: 'database' | 'open' | 'table' | 'agent'
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex w-full items-start gap-3 rounded-lg border p-4 text-left transition-colors ${
        primary ? 'border-accent/50 bg-accent/8 hover:bg-accent/12' : 'border-border hover:bg-raised'
      }`}
    >
      <span
        className={`grid size-8 shrink-0 place-items-center rounded-md ${primary ? 'bg-accent-solid text-white' : 'bg-raised text-muted'}`}
      >
        <Icon name={icon} className="size-4" />
      </span>
      <span className="min-w-0">
        <span className="block font-semibold">{title}</span>
        <span className="mt-0.5 block text-[12px] text-muted">{text}</span>
      </span>
    </button>
  )
}

export function FirstRunWelcome() {
  // Connections other clients on this computer have saved, and their names.
  const [found, setFound] = useState<{ count: number; names: string[] }>({ count: 0, names: [] })
  useEffect(() => {
    void (async () => {
      let count = 0
      const names: string[] = []
      for (const source of (await importSources()).filter((s) => s.found)) {
        const scan = await importScan(source.source)
        const n = scan.candidates.filter((c) => c.skipped === null && !c.alreadyImported).length
        if (n > 0) {
          count += n
          names.push(source.name)
        }
      }
      setFound({ count, names })
    })().catch(() => {})
  }, [])
  const fromOthers = found.count
  return (
    <div className="flex flex-1 items-center justify-center overflow-auto p-8">
      <div className="w-full max-w-xl">
        <img src={logo} alt="" width={48} height={48} className="mb-4" />
        <h1 className="m-0 text-[22px] font-semibold tracking-tight">Welcome to Quicksilver</h1>
        <p className="m-0 mt-1.5 text-muted">
          A fast, keyboard-first client for PostgreSQL and SQLite. Pick a way to start.
        </p>
        <div className="mt-6 flex flex-col gap-2.5">
          {fromOthers > 0 && (
            <Choice
              primary
              icon="open"
              title={`Import ${fromOthers} connection${fromOthers === 1 ? '' : 's'} from ${found.names.join(' and ')}`}
              text="Folders become projects, and saved passwords come across encrypted."
              onClick={() => openDialog({ kind: 'importConnections' })}
            />
          )}
          <Choice
            primary={fromOthers === 0}
            icon="database"
            title="Connect to a database"
            text="PostgreSQL or SQLite. Paste a connection URL, or fill in the fields."
            onClick={() => openDialog({ kind: 'connection', profileId: null, pasteUrl: true })}
          />
          <Choice
            icon="table"
            title="Try the sample shop"
            text="A small SQLite database of customers, products and orders, to try everything on first."
            onClick={() => void openSample()}
          />
          <Choice
            icon="agent"
            title="Let AI agents use your databases"
            text="Claude Code, Cursor and others query through Quicksilver, read-only unless you approve, and you watch every query here."
            onClick={() => openDialog({ kind: 'agents' })}
          />
          {fromOthers === 0 && (
            <button
              type="button"
              onClick={() => openDialog({ kind: 'importConnections' })}
              className="self-start px-1 text-[12px] text-muted hover:text-fg"
            >
              Using another client, like DBeaver? Import its connections…
            </button>
          )}
        </div>
        <div className="mt-8 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 border-t border-border pt-5 text-[12px] text-muted">
          <Kbd id="switch-database" /> <span>switch database, from any connection</span>
          <Kbd id="go-to-object" /> <span>go to any table in any database</span>
          <Kbd id="command-palette" /> <span>every command</span>
          <span className="justify-self-start rounded-[4px] bg-current/10 px-1.5 font-sans text-[11px] opacity-65">
            hold {/Mac/.test(globalThis.navigator?.platform ?? '') ? '⌘' : 'Ctrl'}
          </span>
          <span>see every button’s shortcut</span>
        </div>
      </div>
    </div>
  )
}
