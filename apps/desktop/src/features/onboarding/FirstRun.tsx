// What the workspace shows before there is a single connection: three ways
// to start, and the few keys worth knowing.

import { useEffect, useState } from 'react'
import { Icon } from '../../app/icons'
import { Kbd } from '../../app/Kbd'
import logo from '../../app/logo.svg'
import { dbeaverScan } from '../../ipc/store'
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
  icon: 'database' | 'open' | 'table'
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
  const [fromDbeaver, setFromDbeaver] = useState(0)
  useEffect(() => {
    dbeaverScan()
      .then((scan) =>
        setFromDbeaver(scan.candidates.filter((c) => c.skipped === null && !c.alreadyImported).length),
      )
      .catch(() => {})
  }, [])
  return (
    <div className="flex flex-1 items-center justify-center overflow-auto p-8">
      <div className="w-full max-w-xl">
        <img src={logo} alt="" width={48} height={48} className="mb-4" />
        <h1 className="m-0 text-[22px] font-semibold tracking-tight">Welcome to Quicksilver</h1>
        <p className="m-0 mt-1.5 text-muted">
          A fast, keyboard-first client for PostgreSQL and SQLite. Pick a way to start.
        </p>
        <div className="mt-6 flex flex-col gap-2.5">
          {fromDbeaver > 0 && (
            <Choice
              primary
              icon="open"
              title={`Import ${fromDbeaver} connection${fromDbeaver === 1 ? '' : 's'} from DBeaver`}
              text="Folders become projects, and saved passwords come across encrypted."
              onClick={() => openDialog({ kind: 'importDbeaver' })}
            />
          )}
          <Choice
            primary={fromDbeaver === 0}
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
          {fromDbeaver === 0 && (
            <button
              type="button"
              onClick={() => openDialog({ kind: 'importDbeaver' })}
              className="self-start px-1 text-[12px] text-muted hover:text-fg"
            >
              Using DBeaver? Import its connections…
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
