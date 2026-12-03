// AI agents: let them connect, choose what they may do and on which
// connections, see which agents have connected, and copy each client's setup.

import { useEffect, useState } from 'react'
import { EngineBadge } from '../../app/EngineBadge'
import { Icon } from '../../app/icons'
import { Button, Modal, Switch } from '../../app/ui'
import type { AgentAccess, AgentClient, AgentRules } from '../../ipc/types'
import { copyText } from '../../lib/clipboard'
import {
  answerApproval,
  askNewToken,
  forgetAgent,
  loadMcp,
  setAgentAccess,
  setAgentRules,
  setMcpEnabled,
  useMcp,
} from '../../state/agents'
import { closeDialog, errorText, say, useApp } from '../../state/app'
import { ConfirmFullAccess } from './FullAccess'

/** A client's setup: where it goes, and the text, for its own URL. */
type Client = {
  id: string
  label: string
  where: string
  text: (url: string, token: string, command: string) => string
}

const json = (value: unknown) => JSON.stringify(value, null, 2)
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })

const CLIENTS: Client[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    where: 'Run in a terminal:',
    text: (url, token) =>
      `claude mcp add --transport http quicksilver ${url} --header "Authorization: Bearer ${token}"`,
  },
  {
    id: 'cursor',
    label: 'Cursor',
    where: 'In ~/.cursor/mcp.json:',
    text: (url, token) => json({ mcpServers: { quicksilver: { url, headers: bearer(token) } } }),
  },
  {
    id: 'vscode',
    label: 'VS Code',
    where: 'In .vscode/mcp.json, or your user MCP settings:',
    text: (url, token) => json({ servers: { quicksilver: { type: 'http', url, headers: bearer(token) } } }),
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    where: 'In ~/.codeium/windsurf/mcp_config.json:',
    text: (url, token) => json({ mcpServers: { quicksilver: { serverUrl: url, headers: bearer(token) } } }),
  },
  {
    id: 'codex',
    label: 'Codex',
    where: 'In ~/.codex/config.toml:',
    text: (url, token) =>
      `[mcp_servers.quicksilver]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }`,
  },
  {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    where: 'In ~/.gemini/settings.json:',
    text: (url, token) => json({ mcpServers: { quicksilver: { httpUrl: url, headers: bearer(token) } } }),
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    where: 'In claude_desktop_config.json (it starts Quicksilver’s bridge; Quicksilver must be running):',
    text: (_url, _token, command) =>
      json({ mcpServers: { quicksilver: { command, args: ['mcp', '--client', 'claude-desktop'] } } }),
  },
]

/** The URL client `id` is given, so Quicksilver knows exactly who calls. */
export function clientUrl(base: string, id: string): string {
  return `${base.replace(/\/mcp$/, '')}/c/${id}/mcp`
}

const ACCESS: { value: AgentAccess; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'Agents cannot see this connection' },
  { value: 'readOnly', label: 'Read', hint: 'Read-only queries, enforced by the database' },
  { value: 'askForWrites', label: 'Ask for writes', hint: 'Reads, and changes you approve one by one' },
  { value: 'full', label: 'Anything', hint: 'Any statement, writes included, without asking. Dangerous.' },
]

/** What each rule allows, in the user's words. */
const RULES: { key: Exclude<keyof AgentRules, 'maxRows'>; title: string; text: string }[] = [
  {
    key: 'schema',
    title: 'Read the schema',
    text: 'Find tables, describe their columns and keys, follow joins.',
  },
  {
    key: 'queries',
    title: 'Run read-only queries',
    text: 'On a session the database keeps read-only, with plans from EXPLAIN.',
  },
  { key: 'history', title: 'Read your query history', text: 'Queries run before on the connections above.' },
  { key: 'favourites', title: 'Use your favourites', text: 'List them, and run one by name.' },
  {
    key: 'saveFavourites',
    title: 'Save favourites for you',
    text: 'A query worth keeping, added to your favourites.',
  },
  {
    key: 'openTabs',
    title: 'Open tabs in Quicksilver',
    text: 'Put a query in front of you, and run it if it only reads.',
  },
  {
    key: 'proposeWrites',
    title: 'Propose changes',
    text: 'On connections set to ask for writes. Nothing runs until you approve it.',
  },
  { key: 'notes', title: 'Read your notes', text: 'What you have noted about connections and tables.' },
  {
    key: 'suggestNotes',
    title: 'Suggest notes',
    text: 'Something worth remembering; you keep it or dismiss it.',
  },
]

type Section = 'access' | 'agents' | 'setup'

export function AgentsDialog() {
  const status = useMcp((s) => s.status)
  const busy = useMcp((s) => s.busy)
  const [section, setSection] = useState<Section>('access')
  useEffect(() => void loadMcp(), [])
  const seen = status?.clients.length ?? 0
  return (
    <Modal title="AI agents" onClose={closeDialog} width={720}>
      <div className="flex flex-col gap-4 p-4">
        <div className="flex items-center gap-3 rounded-lg border border-border p-3">
          <span className="flex-1">
            <span className="block font-semibold">Let agents connect</span>
            <span className="block text-[12px] text-muted">
              {status?.running
                ? `Listening on ${status.url}, on this computer only.`
                : status?.error
                  ? `Could not start: ${status.error}`
                  : 'Claude Code, Cursor and other agents reach your databases through Quicksilver, over MCP. Nothing listens until you turn this on.'}
            </span>
          </span>
          {status?.running && <span className="text-[12px] font-medium text-success">Running</span>}
          <Switch
            checked={status?.enabled ?? false}
            disabled={busy || !status}
            onChange={(on) => void setMcpEnabled(on)}
            label="Let agents connect"
          />
        </div>

        <div role="tablist" aria-label="Agents settings" className="flex gap-1 border-b border-border">
          {(
            [
              ['access', 'Access'],
              ['agents', seen > 0 ? `Connected agents (${seen})` : 'Connected agents'],
              ['setup', 'Set up an agent'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={section === id}
              onClick={() => setSection(id)}
              className={`-mb-px border-b-2 px-2.5 py-1.5 text-[12px] ${
                section === id
                  ? 'border-accent font-semibold text-fg'
                  : 'border-transparent text-muted hover:text-fg'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {section === 'access' && <Access />}
        {section === 'agents' && (
          <Agents clients={status?.clients ?? []} onSetUp={() => setSection('setup')} />
        )}
        {section === 'setup' && <SetUp />}
      </div>
    </Modal>
  )
}

/** Which connections agents may use, and what they may do there. */
function Access() {
  const profiles = useApp((s) => s.profiles)
  const rules = useMcp((s) => s.status?.rules)
  const sorted = [...profiles].sort((a, b) => a.name.localeCompare(b.name))
  // A connection about to allow anything, waiting for the second click.
  const [risky, setRisky] = useState<{ id: string; name: string } | null>(null)
  const choose = (id: string, name: string, agents: AgentAccess) =>
    agents === 'full' ? setRisky({ id, name }) : void setAgentAccess(id, { agents })
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="Connections">
        <h3 className="m-0 mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Connections</h3>
        <p className="m-0 mb-2 text-[12px] text-muted">
          Agents see only the connections you open to them. New connections start off.
        </p>
        {sorted.length === 0 ? (
          <p className="m-0 text-[12px] text-muted">No connections yet.</p>
        ) : (
          <ul className="m-0 list-none rounded-lg border border-border p-0">
            {sorted.map((p) => (
              <li
                key={p.id}
                className="flex items-center gap-2 border-b border-border/60 px-3 py-2 last:border-0"
              >
                <EngineBadge engine={p.engine} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <span
                  className={`flex items-center gap-1.5 text-[12px] ${p.agents === 'off' ? 'opacity-40' : 'text-muted'}`}
                  title="Values from columns that look personal (emails, phones, passwords, tokens) are masked unless this is on"
                >
                  Personal data
                  <Switch
                    checked={p.agentsSeePersonal}
                    disabled={p.agents === 'off'}
                    onChange={(on) => void setAgentAccess(p.id, { agentsSeePersonal: on })}
                    label={`Let agents see personal data in ${p.name}`}
                  />
                </span>
                <fieldset className="m-0 flex shrink-0 rounded-md border border-border p-0.5">
                  <legend className="sr-only">What agents may do with {p.name}</legend>
                  {ACCESS.map((a) => (
                    <button
                      key={a.value}
                      type="button"
                      aria-pressed={p.agents === a.value}
                      title={a.hint}
                      onClick={() => p.agents !== a.value && choose(p.id, p.name, a.value)}
                      className={`flex items-center gap-1 rounded px-2 py-0.5 text-[12px] ${
                        p.agents === a.value
                          ? a.value === 'off'
                            ? 'bg-raised font-medium text-fg'
                            : a.value === 'full'
                              ? 'bg-danger font-medium text-white'
                              : 'bg-accent-solid font-medium text-white'
                          : a.value === 'full'
                            ? 'text-danger/80 hover:text-danger'
                            : 'text-muted hover:text-fg'
                      }`}
                    >
                      {a.value === 'full' && <Icon name="warning" />}
                      {a.label}
                    </button>
                  ))}
                </fieldset>
              </li>
            ))}
          </ul>
        )}
      </section>

      {risky && (
        <ConfirmFullAccess
          name={risky.name}
          onCancel={() => setRisky(null)}
          onConfirm={() => {
            void setAgentAccess(risky.id, { agents: 'full' })
            setRisky(null)
          }}
        />
      )}
      {sorted.some((p) => p.agents === 'full') && (
        <p
          role="note"
          className="-mt-3 m-0 flex items-start gap-2 rounded-md border border-danger/40 bg-danger/8 px-3 py-2 text-[12px]"
        >
          <Icon name="warning" className="mt-0.5 shrink-0 text-danger" />
          <span>
            Agents may do anything, without asking, on{' '}
            {sorted
              .filter((p) => p.agents === 'full')
              .map((p) => p.name)
              .join(', ')}
            . Only databases you can throw away should be set this way.
          </span>
        </p>
      )}
      {rules && (
        <section aria-label="What agents may do">
          <h3 className="m-0 mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
            What agents may do
          </h3>
          <p className="m-0 mb-2 text-[12px] text-muted">
            On every connection above. Each query they run shows in a tab of their own, and in History.
          </p>
          <ul className="m-0 list-none rounded-lg border border-border p-0">
            {RULES.map((r) => (
              <li
                key={r.key}
                className="flex items-center gap-3 border-b border-border/60 px-3 py-2 last:border-0"
              >
                <span className="min-w-0 flex-1">
                  <span className="block">{r.title}</span>
                  <span className="block text-[12px] text-muted">{r.text}</span>
                </span>
                <Switch
                  checked={rules[r.key]}
                  onChange={(on) => void setAgentRules({ ...rules, [r.key]: on })}
                  label={r.title}
                />
              </li>
            ))}
            <li className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block">Rows an agent receives per query</span>
                <span className="block text-[12px] text-muted">
                  The full result still shows in Quicksilver. Fewer rows keep agents’ context small.
                </span>
              </span>
              <select
                aria-label="Rows an agent receives per query"
                value={rules.maxRows}
                onChange={(e) => void setAgentRules({ ...rules, maxRows: Number(e.target.value) })}
                className="rounded border border-border bg-panel px-1.5 py-0.5 text-[12px]"
              >
                {[50, 100, 200, 500, 1000].map((n) => (
                  <option key={n} value={n}>
                    {n.toLocaleString()}
                  </option>
                ))}
              </select>
            </li>
          </ul>
        </section>
      )}
    </div>
  )
}

/** How long ago, in words. */
function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return new Date(ms).toLocaleDateString()
}

/** The agents that have connected, most recent first. */
function Agents({ clients, onSetUp }: { clients: AgentClient[]; onSetUp: () => void }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(timer)
  }, [])
  if (clients.length === 0)
    return (
      <p className="m-0 text-[12px] text-muted">
        No agent has connected yet.{' '}
        <button type="button" className="text-accent hover:underline" onClick={onSetUp}>
          Set one up
        </button>
        , then ask it something about your data.
      </p>
    )
  return (
    <ul aria-label="Connected agents" className="m-0 list-none rounded-lg border border-border p-0">
      {clients.map((c) => {
        const active = now - c.lastSeenMs < 2 * 60_000
        return (
          <li
            key={c.id}
            className="flex items-center gap-3 border-b border-border/60 px-3 py-2 last:border-0"
          >
            <span
              aria-hidden
              className={`size-2 shrink-0 rounded-full ${active ? 'bg-success' : 'bg-border'}`}
              title={active ? 'Active in the last two minutes' : undefined}
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">
                {c.name}
                {c.client && <span className="ml-2 text-[11px] font-normal text-muted">{c.client}</span>}
              </span>
              <span className="block text-[12px] text-muted">
                {c.calls.toLocaleString()} call{c.calls === 1 ? '' : 's'}
                {c.lastTool ? ` · last ${c.lastTool.replaceAll('_', ' ')}` : ''} · {ago(c.lastSeenMs, now)} ·
                first seen {new Date(c.firstSeenMs).toLocaleDateString()}
              </span>
            </span>
            <Button small onClick={() => void forgetAgent(c.id)}>
              Forget
            </Button>
          </li>
        )
      })}
    </ul>
  )
}

/** Each client's setup, with its own URL and the token. */
function SetUp() {
  const status = useMcp((s) => s.status)
  const [client, setClient] = useState(CLIENTS[0]?.id ?? '')
  const [reveal, setReveal] = useState(false)
  const chosen = CLIENTS.find((c) => c.id === client) ?? CLIENTS[0]
  const setup =
    status && chosen ? chosen.text(clientUrl(status.url, chosen.id), status.token, status.command) : ''
  const shown = reveal || !status ? setup : setup.replaceAll(status.token, '•'.repeat(12))
  return (
    <section aria-label="Set up an agent" className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="Agent">
        {CLIENTS.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={c.id === client}
            onClick={() => setClient(c.id)}
            className={`rounded-md border px-2 py-0.5 text-[12px] ${
              c.id === client
                ? 'border-accent bg-accent/8 font-semibold'
                : 'border-border text-muted hover:text-fg'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <p className="m-0 text-[12px] text-muted">{chosen?.where}</p>
      <pre className="m-0 max-h-56 overflow-auto rounded-lg border border-border bg-panel p-2.5 font-mono text-[11.5px] whitespace-pre-wrap select-text">
        {shown}
      </pre>
      <div className="flex items-center gap-2">
        <Button
          small
          kind="primary"
          onClick={() =>
            copyText(setup).then(
              () => say(`Copied the ${chosen?.label} setup`),
              (err) => say(`Could not copy: ${errorText(err)}`, true),
            )
          }
        >
          Copy
        </Button>
        <Button small onClick={() => setReveal((r) => !r)}>
          {reveal ? 'Hide the token' : 'Show the token'}
        </Button>
        <button type="button" onClick={askNewToken} className="ml-auto text-[12px] text-muted hover:text-fg">
          Replace the token…
        </button>
      </div>
      <p className="m-0 text-[12px] text-muted">
        Each agent gets an address of its own, so Quicksilver knows exactly which one is calling.
        {!status?.enabled && ' Turn on “Let agents connect” above before using it.'}
      </p>
    </section>
  )
}

/** An agent's proposed write: every statement, approved or declined here. */
export function AgentApprovalDialog() {
  const dialog = useApp((s) => (s.dialog?.kind === 'agentApproval' ? s.dialog : null))
  const profile = useApp((s) => s.profiles.find((p) => p.id === dialog?.approval.profileId))
  if (!dialog) return null
  const { approval } = dialog
  const where = `${profile?.name ?? 'a connection'}${approval.database ? ` / ${approval.database}` : ''}`
  const n = approval.statements.length
  return (
    <Modal
      title={`${approval.agent} wants to change ${where}`}
      onClose={() => answerAndClose(false)}
      width={720}
    >
      <div className="flex flex-col gap-3 p-4">
        {approval.reason && (
          <p className="m-0 rounded border-l-2 border-accent bg-accent/8 px-3 py-2">
            <span className="text-[11px] font-semibold text-muted uppercase">Why</span>
            <br />
            {approval.reason}
          </p>
        )}
        <p className="m-0 text-muted">
          {n === 1 ? 'This statement' : `These ${n} statements`} will run on {where}
          {n > 1 ? ', in one transaction where the engine allows it' : ''}, only if you approve.
        </p>
        <ol className="m-0 max-h-[45vh] list-none overflow-auto rounded border border-border p-0 font-mono text-[12px]">
          {approval.statements.map((sql, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: statements are positional
            <li key={i} className="flex gap-2 border-b border-border/60 px-2 py-1.5 last:border-0">
              <span className="w-5 shrink-0 text-right text-muted">{i + 1}</span>
              <code className="min-w-0 flex-1 break-all whitespace-pre-wrap select-text">{sql.trim()}</code>
            </li>
          ))}
        </ol>
        <div className="-mx-4 -mb-4 mt-1 flex justify-end gap-2 border-t border-border px-4 py-3">
          <Button onClick={() => answerAndClose(false)} autoFocus>
            Decline
          </Button>
          <Button kind="danger" onClick={() => answerAndClose(true)}>
            Approve and run
          </Button>
        </div>
      </div>
    </Modal>
  )

  function answerAndClose(approved: boolean) {
    if (dialog) answerApproval(dialog.approval, approved)
  }
}
