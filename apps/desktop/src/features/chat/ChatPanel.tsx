// The chat panel: talk to the coding agent the user already has, which works
// through Quicksilver's tools only. Every query it runs also shows in its own
// tab, and every change it proposes waits for the user's approval.

import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { Icon } from '../../app/icons'
import { KeyCaps } from '../../app/Kbd'
import { DropItem, DropMenu } from '../../app/menu'
import { Button } from '../../app/ui'
import type { AgentStatus } from '../../ipc/chat'
import { copyText } from '../../lib/clipboard'
import { say, useApp } from '../../state/app'
import {
  checkAgents,
  chooseAgent,
  forgetChat,
  insertSql,
  loadHistory,
  type Message,
  newChat,
  openChat,
  type Part,
  runSql,
  sendMessage,
  stopAnswer,
  useChat,
} from '../../state/chat'
import { ago } from '../history/HistoryPanel'
import { WaitingSuggestions } from '../notes/Notes'
import { Markdown } from './Markdown'

/** What each Quicksilver tool did, in words. */
const TOOL_WORDS: Record<string, string> = {
  list_connections: 'Listed the connections',
  search_tables: 'Searched for tables',
  describe_table: 'Described a table',
  related_tables: 'Found related tables',
  run_query: 'Ran a query',
  run_linked_query: 'Ran a linked query',
  explain_query: 'Explained a query',
  show_in_app: 'Opened SQL in a tab',
  search_history: 'Searched the history',
  list_favourites: 'Listed favourites',
  run_favourite: 'Ran a favourite',
  save_favourite: 'Saved a favourite',
  propose_write: 'Proposed a change',
}

export function ChatPanel() {
  const agents = useChat((s) => s.agents)
  const checking = useChat((s) => s.checking)
  const agent = useChat((s) => s.agent)
  const messages = useChat((s) => s.messages)
  const status = useChat((s) => s.status)
  const error = useChat((s) => s.error)
  const [showHistory, setShowHistory] = useState(false)
  useEffect(() => {
    if (agents === null) void checkAgents()
  }, [agents])
  const current = agents?.find((a) => a.kind === agent) ?? null
  const usable = agents?.filter((a) => a.supported && a.path !== null) ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border px-2">
        <AgentPicker agents={agents ?? []} current={current} />
        <Context />
        <button
          type="button"
          aria-pressed={showHistory}
          onClick={() => {
            if (!showHistory) void loadHistory()
            setShowHistory(!showHistory)
          }}
          title="Chats kept from before"
          className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[12px] whitespace-nowrap hover:bg-raised hover:text-fg ${
            showHistory ? 'bg-raised text-fg' : 'text-muted'
          }`}
        >
          History
        </button>
        <button
          type="button"
          onClick={() => {
            newChat()
            setShowHistory(false)
          }}
          disabled={messages.length === 0 && !showHistory}
          title="New chat"
          className="shrink-0 rounded px-1.5 py-0.5 text-[12px] whitespace-nowrap text-muted hover:bg-raised hover:text-fg disabled:opacity-40"
        >
          New chat
        </button>
      </div>
      {showHistory ? (
        <ChatHistory onOpen={() => setShowHistory(false)} />
      ) : agents === null || checking ? (
        <p className="p-3 text-muted">Looking for agents…</p>
      ) : usable.length === 0 ? (
        <Setup agents={agents} />
      ) : (
        <>
          {current?.signedIn === false && <SignIn agent={current} />}
          <Conversation messages={messages} answering={status !== 'idle'} />
          {error && (
            <p
              role="alert"
              className="mx-2 mb-1 rounded border border-danger/40 bg-danger/8 px-2 py-1 text-[12px] text-danger"
            >
              {error}
            </p>
          )}
          <WaitingSuggestions />
          <Composer />
        </>
      )}
    </div>
  )
}

/** The chats kept from before: open one to read it and carry it on. */
function ChatHistory({ onOpen }: { onOpen: () => void }) {
  const history = useChat((s) => s.history)
  const current = useChat((s) => s.key)
  if (history === null) return <p className="p-3 text-muted">Reading the chats…</p>
  if (history.length === 0) {
    return <p className="p-3 text-muted">No chats yet. They are kept here after each answer.</p>
  }
  return (
    <ul aria-label="Kept chats" className="m-0 flex min-h-0 flex-1 list-none flex-col overflow-auto p-1.5">
      {history.map((c) => (
        <li key={c.id} className="group flex items-center rounded hover:bg-raised">
          <button
            type="button"
            onClick={() => {
              void openChat(c.id)
              onOpen()
            }}
            className="flex min-w-0 flex-1 flex-col px-2 py-1.5 text-left"
          >
            <span className={`truncate ${c.id === current ? 'font-semibold' : ''}`}>{c.title}</span>
            <span className="text-[11px] text-muted">
              {AGENT_NAMES[c.agent] ?? c.agent} · {ago(c.updatedMs)}
            </span>
          </button>
          <button
            type="button"
            aria-label={`Forget ${c.title}`}
            onClick={() => void forgetChat(c.id)}
            className="mr-1 grid size-6 shrink-0 place-items-center rounded text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-border hover:text-fg"
          >
            <Icon name="close" className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  )
}

const AGENT_NAMES: Record<string, string> = {
  claudeCode: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  cursor: 'Cursor',
}

function AgentPicker({ agents, current }: { agents: AgentStatus[]; current: AgentStatus | null }) {
  return (
    <DropMenu
      trigger={
        <button
          type="button"
          aria-label={`Agent: ${current?.name ?? 'none'}`}
          className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[12px] font-semibold whitespace-nowrap hover:bg-raised"
        >
          <Icon name="agent" className="size-3 text-accent" />
          {current?.name ?? 'Choose an agent'}
          <span className="text-[9px] text-muted">▾</span>
        </button>
      }
    >
      {agents.map((a) => (
        <DropItem key={a.kind} onSelect={() => (a.supported && a.path ? chooseAgent(a.kind) : undefined)}>
          <span className="flex min-w-56 items-center justify-between gap-4">
            <span className={a.supported && a.path ? '' : 'text-muted'}>{a.name}</span>
            <span className="text-[11px] text-muted">
              {!a.path
                ? 'not installed'
                : !a.supported
                  ? 'coming soon'
                  : a.signedIn === false
                    ? 'signed out'
                    : (a.version?.replace(/\s*\(.*\)$/, '') ?? 'ready')}
            </span>
          </span>
        </DropItem>
      ))}
      <DropItem onSelect={() => void checkAgents()}>
        <span className="text-muted">Look again</span>
      </DropItem>
    </DropMenu>
  )
}

/** Where the chat looks: the front tab's connection, or its linked sources. */
function Context() {
  const tab = useApp((s) => s.tabs.find((t) => t.id === s.activeTabId))
  const profile = useApp((s) => s.profiles.find((p) => p.id === tab?.profileId))
  const text = tab?.linked
    ? tab.linked.map((l) => l.alias).join(' + ')
    : profile
      ? `${profile.name}${tab?.database ? ` · ${tab.database}` : ''}`
      : null
  if (!text) return null
  return (
    <span
      title="The agent is told where you are when the chat starts"
      className="min-w-0 truncate rounded bg-raised px-1.5 py-0.5 font-mono text-[11px] text-muted"
    >
      {text}
    </span>
  )
}

/** No agent to chat with: what to install, and how. */
function Setup({ agents }: { agents: AgentStatus[] }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
      <div>
        <p className="m-0 font-semibold">Chat with your own agent</p>
        <p className="m-0 mt-1 text-[12px] text-muted">
          Quicksilver uses the coding agent you already have, signed in with your own account. It works
          through Quicksilver’s tools only: it cannot touch your files, and every change waits for your
          approval.
        </p>
      </div>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {agents.map((a) => (
          <li
            key={a.kind}
            className="flex items-center justify-between gap-2 rounded border border-border px-2 py-1.5"
          >
            <span>
              <span className="font-semibold">{a.name}</span>
              <span className="ml-2 text-[11px] text-muted">
                {a.path ? (a.supported ? 'installed' : 'installed · chat coming soon') : 'not installed'}
              </span>
            </span>
            {!a.path && (
              <span title={a.installUrl} className="text-[11px] text-muted">
                {a.installUrl.replace(/^https:\/\//, '')}
              </span>
            )}
          </li>
        ))}
      </ul>
      <Button small onClick={() => void checkAgents()}>
        Look again
      </Button>
    </div>
  )
}

function SignIn({ agent }: { agent: AgentStatus }) {
  return (
    <div className="mx-2 mt-2 flex flex-col gap-1.5 rounded border border-warning/50 bg-warning/10 p-2 text-[12px]">
      <span>
        {agent.name} is signed out. Sign in from a terminal, then <b>Look again</b>:
      </span>
      <span className="flex items-center gap-1.5">
        <code className="flex-1 rounded bg-bg px-1.5 py-0.5 font-mono">{agent.loginCommand}</code>
        <Button
          small
          onClick={() =>
            copyText(agent.loginCommand)
              .then(() => say('Copied the sign-in command'))
              .catch(() => {})
          }
        >
          Copy
        </Button>
        <Button small onClick={() => void checkAgents()}>
          Look again
        </Button>
      </span>
    </div>
  )
}

function Conversation({ messages, answering }: { messages: Message[]; answering: boolean }) {
  const end = useRef<HTMLDivElement>(null)
  const last = messages[messages.length - 1]
  const size = last ? JSON.stringify(last.parts).length : 0
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the answer as it grows
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' })
  }, [messages.length, size])
  if (messages.length === 0) return <Welcome />
  return (
    <div
      role="log"
      aria-label="Conversation"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-2.5"
    >
      {messages.map((m, i) =>
        m.role === 'user' ? (
          <div
            key={m.id}
            className="ml-6 self-end rounded-lg bg-accent/12 px-2.5 py-1.5 whitespace-pre-wrap text-fg"
          >
            {m.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('')}
          </div>
        ) : (
          <Answer key={m.id} message={m} live={answering && i === messages.length - 1} />
        ),
      )}
      <div ref={end} />
    </div>
  )
}

const EXAMPLES = [
  'Which tables hold customer data?',
  'What were the ten largest orders last week?',
  'Why is this query slow?',
]

function Welcome() {
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-end gap-2 overflow-auto p-3">
      <p className="m-0 text-[12px] text-muted">
        Ask about your data. The agent sees only connections you let agents use (<b>Agents</b> in the title
        bar), every query it runs opens in a tab, and changes wait for your approval.
      </p>
      <div className="flex flex-col gap-1">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            type="button"
            onClick={() => void sendMessage(example)}
            className="rounded border border-border px-2 py-1 text-left text-[12px] text-muted hover:bg-raised hover:text-fg"
          >
            {example}
          </button>
        ))}
      </div>
    </div>
  )
}

function Answer({ message, live }: { message: Message; live: boolean }) {
  if (message.parts.length === 0) {
    return <p className="m-0 text-muted">{live ? 'Thinking…' : 'No answer.'}</p>
  }
  return (
    <div className="flex flex-col gap-1.5">
      {message.parts.map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: parts are positional
        <PartView key={i} part={part} />
      ))}
    </div>
  )
}

function PartView({ part }: { part: Part }) {
  switch (part.kind) {
    case 'text':
      return <Markdown source={part.text} code={(block) => <CodeBlock {...block} />} />
    case 'thinking':
      return (
        <details className="text-[12px] text-muted">
          <summary className="cursor-default select-none hover:text-fg">Thinking</summary>
          <p className="m-0 mt-1 whitespace-pre-wrap">{part.text}</p>
        </details>
      )
    case 'tool':
      return <ToolRow part={part} />
  }
}

/** A tool call, in a line: what it did, where, and what came back; the details when opened. */
function ToolRow({ part }: { part: Extract<Part, { kind: 'tool' }> }) {
  const input = parse(part.input)
  const output = parse(part.output)
  const words = TOOL_WORDS[part.name] ?? part.name
  const where = typeof input?.connection === 'string' ? input.connection : null
  const rows = typeof output?.total_rows === 'number' ? output.total_rows : null
  const sql = typeof input?.sql === 'string' ? input.sql : null
  const state = part.ok === null ? 'running' : part.ok ? 'done' : 'failed'
  return (
    <details className="group rounded border border-border bg-panel text-[12px]">
      <summary className="flex cursor-default list-none items-center gap-1.5 px-2 py-1 select-none">
        <span
          aria-hidden
          className={`size-1.5 shrink-0 rounded-full ${
            state === 'running' ? 'animate-pulse bg-accent' : state === 'done' ? 'bg-success' : 'bg-danger'
          }`}
        />
        <span className="truncate">
          {words}
          {where && <span className="text-muted"> on {where}</span>}
        </span>
        <span className="ml-auto shrink-0 text-muted">
          {state === 'failed'
            ? 'failed'
            : rows !== null
              ? `${rows.toLocaleString()} row${rows === 1 ? '' : 's'}`
              : ''}
        </span>
        <span className="text-[9px] text-muted group-open:rotate-90">▸</span>
      </summary>
      <div className="flex flex-col gap-1 border-t border-border px-2 py-1.5">
        {sql && <CodeBlock lang="sql" text={sql} open={false} />}
        {part.output && (
          <pre className="m-0 max-h-40 overflow-auto rounded bg-raised p-1.5 font-mono text-[11px] whitespace-pre-wrap break-all text-muted">
            {part.output}
          </pre>
        )}
      </div>
    </details>
  )
}

function parse(text: string | null): Record<string, unknown> | null {
  if (!text) return null
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** A fenced block. SQL can go into the editor, or run in a new tab. */
function CodeBlock({ lang, text, open }: { lang: string; text: string; open: boolean }) {
  const isSql = lang === 'sql' || lang === 'postgresql' || lang === 'sqlite' || lang === 'pgsql'
  return (
    <div className="overflow-hidden rounded border border-border">
      <pre className="m-0 overflow-x-auto bg-raised p-2 font-mono text-[11.5px] leading-snug whitespace-pre">
        {text}
      </pre>
      {isSql && !open && (
        <div className="flex gap-1 border-t border-border bg-panel px-1.5 py-1">
          <Button small onClick={() => insertSql(text)} title="Put it in the editor, at the cursor">
            Insert
          </Button>
          <Button small onClick={() => void runSql(text)} title="Run it in a new tab">
            Run
          </Button>
          <Button
            small
            className="ml-auto"
            onClick={() =>
              copyText(text)
                .then(() => say('Copied the SQL'))
                .catch(() => {})
            }
          >
            Copy
          </Button>
        </div>
      )}
    </div>
  )
}

function Composer() {
  const status = useChat((s) => s.status)
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const busy = status !== 'idle'
  const send = () => {
    if (busy || text.trim() === '') return
    void sendMessage(text)
    setText('')
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }
  // Grows with what is typed, up to a third of the panel.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures again as the text changes
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
  }, [text])
  return (
    <div className="shrink-0 border-t border-border p-2">
      <div className="flex flex-col rounded border border-border bg-bg focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
        <textarea
          id="chat-input"
          ref={box}
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          placeholder="Ask about your data…"
          aria-label="Message"
          // Its box shows focus with its border; a second ring would double it.
          style={{ outline: 'none' }}
          className="resize-none bg-transparent px-2 py-1.5"
        />
        <div className="flex items-center gap-2 px-1.5 pb-1.5">
          <span className="text-[11px] text-muted">
            <KeyCaps keys="Enter" /> send · <KeyCaps keys="Shift+Enter" /> new line
          </span>
          {busy ? (
            <Button small className="ml-auto" onClick={stopAnswer} disabled={status === 'starting'}>
              {status === 'starting' ? 'Starting…' : 'Stop'}
            </Button>
          ) : (
            <Button small kind="primary" className="ml-auto" onClick={send} disabled={text.trim() === ''}>
              Send
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
