// First steps: the sample shop to try Quicksilver on, and a short tour of
// the five things worth knowing, shown once after the first connection.

import { create } from 'zustand'
import * as ipc from '../ipc/commands'
import * as saved from '../ipc/store'
import { errorText, openQuery, reveal, saveProfile, say, useApp } from './app'

/** The query the sample opens with: something worth looking at. */
export const SAMPLE_SQL = `-- The sample shop: customers, products, orders and their lines.
-- Run this with Mod+Enter, then try Mod+P to jump to any table.
select c.name, c.country, count(distinct o.id) as orders,
       round(sum(oi.quantity * oi.unit_price), 2) as revenue
from customers c
join orders o on o.customer_id = c.id and o.status <> 'refunded'
join order_items oi on oi.order_id = o.id
group by c.id
order by revenue desc
limit 50;
`

/**
 * Opens the sample shop: made in the data directory the first time, saved
 * as a connection once, and opened in a tab with a query to run.
 */
export async function openSample() {
  let path: string
  try {
    path = await ipc.sampleDatabase()
  } catch (err) {
    say(`Could not make the sample database: ${errorText(err)}`, true)
    return
  }
  let profile = useApp.getState().profiles.find((p) => p.path === path)
  if (!profile) {
    try {
      profile = await saveProfile(
        null,
        {
          name: 'Sample shop',
          project: null,
          color: 'green',
          engine: 'sqlite',
          host: null,
          port: null,
          user: null,
          database: null,
          path,
          sslMode: 'prefer',
          sslRootCert: null,
          options: {},
          auth: { kind: 'none' },
          mode: 'readWrite',
          agents: 'off',
          agentsSeePersonal: false,
        },
        { kind: 'keep' },
      )
    } catch (err) {
      say(`Could not save the sample connection: ${errorText(err)}`, true)
      return
    }
  }
  void reveal({ kind: 'connection', profileId: profile.id })
  await openQuery(
    { profileId: profile.id, database: null },
    SAMPLE_SQL.replaceAll('Mod+', modSymbol()),
    true,
    'Sample shop',
  )
  startTourOnce()
}

function modSymbol(): string {
  return /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? '⌘' : 'Ctrl+'
}

// --- The tour ------------------------------------------------------------------

export type TourStep = {
  /** The element the step points at: `[data-tour="…"]`. */
  anchor: string
  title: string
  /** Text, with `{binding-id}` standing for that binding's keys. */
  body: string
}

export const TOUR: TourStep[] = [
  {
    anchor: 'database',
    title: 'Every tab has its database',
    body: 'The title bar shows where the front tab runs. {switch-database} switches it, from any connection; Mod+Enter in the switcher opens a new tab instead.',
  },
  {
    anchor: 'editor',
    title: 'Run what is under the cursor',
    body: '{run-statement} runs the selection or the statement the cursor is in, {run-all} runs everything, and {explain-statement} explains it without running.',
  },
  {
    anchor: 'navigator',
    title: 'Every table, three keys away',
    body: '{go-to-object} searches the tables of every database on your connections. Type schema.name to narrow it. Right-click anything for more.',
  },
  {
    anchor: 'saved',
    title: 'Nothing you run is lost',
    body: '{show-history} shows every query you ran. Press F on one to star it, and {run-favourite} finds and runs your favourites from anywhere.',
  },
  {
    anchor: 'agents',
    title: 'Let AI agents help, safely',
    body: 'Claude Code, Cursor and others can query your databases through Quicksilver: only the connections you allow, read-only unless you approve a change, and every query they run shows up here.',
  },
  {
    anchor: 'hold',
    title: 'Hold Mod to see the keys',
    body: 'Hold Mod for a moment and every button shows its shortcut. {keyboard-shortcuts} lists them all, and any can be changed.',
  },
]

export const useTour = create<{ step: number | null }>(() => ({ step: null }))

export function startTour() {
  useTour.setState({ step: 0 })
}

export function nextTourStep() {
  const step = useTour.getState().step
  if (step === null) return
  if (step + 1 >= TOUR.length) endTour()
  else useTour.setState({ step: step + 1 })
}

export function endTour() {
  useTour.setState({ step: null })
  void saved.setLayout('tourSeen', true).catch(() => {})
}

/** Set once the tour has been offered this run, so it is never offered twice. */
let offered = false

/** Starts the tour after the first connection arrives, unless it was ever seen. */
export function startTourOnce() {
  if (offered) return
  offered = true
  void saved.getLayout<boolean>('tourSeen').then(
    (seen) => {
      if (!seen) setTimeout(() => useTour.getState().step === null && startTour(), 600)
    },
    () => {},
  )
}

/** Forgets that the tour was offered (tests). */
export function forgetTourOffer() {
  offered = false
  useTour.setState({ step: null })
}
