// About Quicksilver: what it is, which version, whether a newer one is out,
// and where the project lives. Opened from the app menu, the palette and the
// version in the status bar.

import { useEffect, useState } from 'react'
import logo from '../../app/logo.svg'
import { Button, Modal, Switch } from '../../app/ui'
import { type AppInfo, appInfo, openLink, openLogFolder } from '../../ipc/commands'
import { closeDialog, errorText, say } from '../../state/app'
import {
  checkForUpdate,
  installUpdate,
  restartToUpdate,
  setAutomaticUpdates,
  useUpdate,
} from '../../state/updates'

function UpdateStatus() {
  const update = useUpdate()
  const checked = update.checkedMs
    ? new Date(update.checkedMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : null
  switch (update.status) {
    case 'checking':
      return <span className="text-muted">Checking for updates…</span>
    case 'available':
      return (
        <>
          <span>Quicksilver {update.version} is available.</span>
          <Button small kind="primary" onClick={() => void installUpdate()}>
            Download and install
          </Button>
        </>
      )
    case 'downloading':
      return (
        <span className="text-muted">
          Downloading {update.version}…{update.percent !== null && ` ${update.percent}%`}
        </span>
      )
    case 'ready':
      return (
        <>
          <span>{update.version} is installed.</span>
          <Button small kind="primary" onClick={() => void restartToUpdate()}>
            Restart to update
          </Button>
        </>
      )
    default:
      return (
        <>
          <span className="text-muted">
            {checked ? `Up to date (checked at ${checked}).` : 'Not checked yet.'}
          </span>
          <Button small onClick={() => void checkForUpdate(true)}>
            Check for updates
          </Button>
        </>
      )
  }
}

export function AboutDialog() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const automatic = useUpdate((s) => s.automatic)
  useEffect(() => {
    appInfo()
      .then(setInfo)
      .catch(() => {})
  }, [])
  const link = (which: Parameters<typeof openLink>[0]) => () =>
    void openLink(which).catch((err) => say(`Could not open the page: ${errorText(err)}`, true))
  return (
    <Modal title="About Quicksilver" onClose={closeDialog} width={440}>
      <div className="flex flex-col items-center px-6 pt-7 pb-5 text-center">
        <img src={logo} alt="" width={64} height={64} />
        <h2 className="m-0 mt-3 text-[18px] font-semibold tracking-tight">Quicksilver</h2>
        <p className="m-0 mt-0.5 text-muted">Version {info?.version ?? '…'}</p>
        <p className="m-0 mt-3 max-w-[320px] text-[12px] leading-relaxed text-muted">
          A fast, keyboard-first database client for PostgreSQL and SQLite. Free and open source.
        </p>
      </div>
      <div className="mx-4 flex flex-col gap-3 rounded-lg border border-border p-3">
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
          <UpdateStatus />
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
          <span className="text-[12px]">Check for updates automatically</span>
          <Switch
            checked={automatic}
            onChange={setAutomaticUpdates}
            label="Check for updates automatically"
          />
        </div>
      </div>
      <nav aria-label="Links" className="flex flex-wrap justify-center gap-x-4 gap-y-1 px-4 py-4 text-[12px]">
        <button type="button" className="text-accent hover:underline" onClick={link('repo')}>
          GitHub
        </button>
        <button type="button" className="text-accent hover:underline" onClick={link('releases')}>
          Release notes
        </button>
        <button type="button" className="text-accent hover:underline" onClick={link('issues')}>
          Report a problem
        </button>
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => void openLogFolder().catch((err) => say(errorText(err), true))}
        >
          Logs
        </button>
        <button type="button" className="text-accent hover:underline" onClick={link('license')}>
          Licence
        </button>
      </nav>
    </Modal>
  )
}
