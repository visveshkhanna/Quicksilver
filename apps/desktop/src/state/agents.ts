// AI agents in the UI: the MCP server's status, and what agents do,
// arriving as events from Rust: a query to show live, something to open,
// a write to approve.

import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { create } from 'zustand'
import * as ipc from '../ipc/commands'
import type { Note } from '../ipc/store'
import type {
  AgentAccess,
  AgentActivity,
  AgentApproval,
  AgentClient,
  AgentRules,
  AgentShow,
  McpStatus,
} from '../ipc/types'
import {
  closeDialog,
  errorText,
  openDialog,
  openQuery,
  profileById,
  saveProfile,
  say,
  showAgentActivity,
  useApp,
} from './app'
import { noteSuggested } from './notes'
import { checkForUpdate } from './updates'

export const useMcp = create<{ status: McpStatus | null; busy: boolean }>(() => ({
  status: null,
  busy: false,
}))

/** Reads the server's state. */
export async function loadMcp() {
  try {
    useMcp.setState({ status: await ipc.mcpStatus() })
  } catch {
    // No backend (browser preview, tests without it).
  }
}

/** Turns agent access on or off. */
export async function setMcpEnabled(enabled: boolean) {
  useMcp.setState({ busy: true })
  try {
    const status = await ipc.mcpSetEnabled(enabled)
    useMcp.setState({ status })
    if (status.error) say(`Agents could not start: ${status.error}`, true)
    else say(enabled ? `Agents can connect at ${status.url}` : 'Agents can no longer connect.')
  } catch (err) {
    say(`Could not change agent access: ${errorText(err)}`, true)
  } finally {
    useMcp.setState({ busy: false })
  }
}

/** Replaces what agents may do; it applies to their next call. */
export async function setAgentRules(rules: AgentRules) {
  const before = useMcp.getState().status
  if (before) useMcp.setState({ status: { ...before, rules } })
  try {
    useMcp.setState({ status: await ipc.mcpSetRules(rules) })
  } catch (err) {
    if (before) useMcp.setState({ status: before })
    say(`Could not change what agents may do: ${errorText(err)}`, true)
  }
}

/** Sets what agents may do with connection `profileId`. */
export async function setAgentAccess(
  profileId: string,
  change: { agents?: AgentAccess; agentsSeePersonal?: boolean },
) {
  const profile = profileById(profileId)
  if (!profile) return
  const { id, createdMs, updatedMs, ...fields } = profile
  try {
    await saveProfile(id, { ...fields, ...change }, { kind: 'keep' })
  } catch (err) {
    say(`Could not change ${profile.name}: ${errorText(err)}`, true)
  }
}

/** Forgets agent `id` from the list of those seen. */
export async function forgetAgent(id: string) {
  try {
    useMcp.setState({ status: await ipc.agentForget(id) })
  } catch (err) {
    say(`Could not forget the agent: ${errorText(err)}`, true)
  }
}

/** Replaces the token, after asking: every client must be set up again. */
export function askNewToken() {
  openDialog({
    kind: 'confirm',
    title: 'Replace the token?',
    message: 'Agents set up with the current token stop working until you give them the new one.',
    confirmLabel: 'Replace the token',
    run: () => {
      ipc.mcpNewToken().then(
        (status) => {
          useMcp.setState({ status })
          openDialog({ kind: 'agents' })
          say('New token made. Update your agents’ setup.')
        },
        (err) => say(`Could not replace the token: ${errorText(err)}`, true),
      )
    },
  })
}

/** Answers the approval on screen and closes it. */
export function answerApproval(approval: AgentApproval, approved: boolean) {
  closeDialog()
  void ipc.agentAnswer(approval.id, approved).catch(() => {})
  const where = profileById(approval.profileId)?.name ?? 'the connection'
  say(approved ? `Approved ${approval.agent}’s change to ${where}` : `Declined ${approval.agent}’s change`)
}

/** Listens for the app menu's own items; returns how to stop. */
export function listenToMenu(): () => void {
  if (!isTauri()) return () => {}
  const stop = listen<string>('menu', (e) => {
    if (e.payload === 'about') openDialog({ kind: 'about' })
    if (e.payload === 'check-updates') {
      openDialog({ kind: 'about' })
      void checkForUpdate(true)
    }
  })
  return () => void stop.then((f) => f())
}

/** Listens for what agents do; returns how to stop. */
export function listenToAgents(): () => void {
  if (!isTauri()) return () => {}
  const stops: Promise<() => void>[] = [
    listen<AgentActivity>('agent-activity', (e) => void showAgentActivity(e.payload)),
    listen<AgentShow>('agent-show', (e) => {
      const show = e.payload
      void openQuery(
        { profileId: show.profileId, database: show.database },
        show.sql,
        show.run,
        show.title ?? `${show.agent}: shown`,
      )
      say(`${show.agent} opened ${show.title ? `“${show.title}”` : 'a query'} for you`)
    }),
    listen<AgentClient[]>('agent-clients', (e) => {
      const status = useMcp.getState().status
      if (status) useMcp.setState({ status: { ...status, clients: e.payload } })
    }),
    listen<Note>('agent-note', (e) => {
      noteSuggested(e.payload)
      say(`${e.payload.source ?? 'An agent'} suggests a note: keep it or dismiss it in Chat or the Inspector`)
    }),
    listen<AgentApproval>('agent-approval', (e) => {
      const dialog = useApp.getState().dialog
      // An approval waits behind nothing: one already open is declined.
      if (dialog?.kind === 'agentApproval') void ipc.agentAnswer(dialog.approval.id, false).catch(() => {})
      openDialog({ kind: 'agentApproval', approval: e.payload })
    }),
  ]
  return () => {
    for (const stop of stops) void stop.then((f) => f())
  }
}
