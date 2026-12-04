// The chat panel's state: which agent, the conversation, and the running
// chat. A chat starts with the first message, with the front tab as its
// context, and carries on (by the agent's session) until New chat.

import { create } from 'zustand'
import { editorFor } from '../features/editor/registry'
import type { AgentKind, AgentStatus, ChatEvent, ChatSummary } from '../ipc/chat'
import * as chat from '../ipc/chat'
import * as saved from '../ipc/store'
import { activeTab, errorText, newLinkedTab, newTab, openQuery, runActive, setTabText } from './app'

/** One piece of an answer, in order. */
export type Part =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | {
      kind: 'tool'
      id: string
      name: string
      input: string | null
      ok: boolean | null
      output: string | null
    }

export type Message = { id: number; role: 'user' | 'assistant'; parts: Part[] }

export type ChatState = {
  /** The agents found, once looked for. */
  agents: AgentStatus[] | null
  checking: boolean
  agent: AgentKind
  messages: Message[]
  status: 'idle' | 'starting' | 'answering'
  /** The running chat, if one has started. */
  chatId: number | null
  /** The agent's own id for the conversation, to carry it on after a restart of the agent. */
  session: string | null
  model: string | null
  error: string | null
  /** The conversation's id, given with its first message; it is kept under it. */
  key: string | null
  /** The chats kept, once read. */
  history: ChatSummary[] | null
}

const initial: ChatState = {
  agents: null,
  checking: false,
  agent: 'claudeCode',
  messages: [],
  status: 'idle',
  chatId: null,
  session: null,
  model: null,
  error: null,
  key: null,
  history: null,
}

export const useChat = create<ChatState>(() => initial)
const get = useChat.getState
const set = useChat.setState

let nextMessage = 1

/** For tests. */
export function resetChat() {
  const id = get().chatId
  if (id !== null) void chat.chatClose(id).catch(() => {})
  nextMessage = 1
  set(initial, true)
}

/** Looks for the agents (again), and restores the one last used. */
export async function checkAgents() {
  set({ checking: true })
  try {
    const [agents, last] = await Promise.all([
      chat.chatAgents(),
      saved.getLayout<AgentKind>('chatAgent').catch(() => null),
    ])
    const usable = (kind: AgentKind) => agents.some((a) => a.kind === kind && a.supported && a.path !== null)
    const agent =
      last && usable(last) ? last : (agents.find((a) => a.supported && a.path !== null)?.kind ?? get().agent)
    set({ agents, agent })
  } catch (err) {
    set({ error: `Could not look for agents: ${errorText(err)}` })
  } finally {
    set({ checking: false })
  }
}

/** Picks the agent; a chat in progress ends, since it belongs to another agent. */
export function chooseAgent(kind: AgentKind) {
  if (kind === get().agent) return
  newChat()
  set({ agent: kind })
  void saved.setLayout('chatAgent', kind).catch(() => {})
}

/** Ends the conversation and clears the panel. */
export function newChat() {
  const id = get().chatId
  if (id !== null) void chat.chatClose(id).catch(() => {})
  set({ messages: [], status: 'idle', chatId: null, session: null, model: null, error: null, key: null })
}

/** Keeps the conversation as it is now, to read or carry on later. */
async function keep() {
  const { key, agent, session, messages } = get()
  if (key === null || messages.length === 0) return
  const first = messages.find((m) => m.role === 'user')?.parts.find((p) => p.kind === 'text')
  const text = first?.kind === 'text' ? first.text.replace(/\s+/g, ' ').trim() : 'Chat'
  try {
    await chat.saveChat({
      id: key,
      agent,
      session,
      title: text.length > 80 ? `${text.slice(0, 79)}…` : text,
      messages,
      updatedMs: 0,
    })
    void loadHistory()
  } catch {
    // Keeping the chat is a convenience; the conversation goes on.
  }
}

/** Reads the list of kept chats. */
export async function loadHistory() {
  try {
    set({ history: await chat.chats() })
  } catch {
    set({ history: [] })
  }
}

/**
 * Opens a kept chat: its messages, and the agent's session, so the next
 * message carries the same conversation on.
 */
export async function openChat(id: string) {
  const record = await chat.chat(id).catch(() => null)
  if (!record) {
    void loadHistory()
    return
  }
  newChat()
  const messages = Array.isArray(record.messages) ? (record.messages as Message[]) : []
  nextMessage = Math.max(nextMessage, ...messages.map((m) => m.id + 1))
  set({
    key: record.id,
    agent: record.agent as AgentKind,
    session: record.session,
    messages,
  })
}

export async function forgetChat(id: string) {
  await chat.deleteChat(id).catch(() => {})
  if (get().key === id) newChat()
  void loadHistory()
}

function lastAssistant(change: (m: Message) => Message) {
  set((s) => {
    const messages = [...s.messages]
    const last = messages[messages.length - 1]
    if (last?.role !== 'assistant') return {}
    messages[messages.length - 1] = change(last)
    return { messages }
  })
}

/** Appends streamed text to the answer, joining it to the part it continues. */
function appendText(kind: 'text' | 'thinking', text: string) {
  lastAssistant((m) => {
    const parts = [...m.parts]
    const tail = parts[parts.length - 1]
    if (tail?.kind === kind) parts[parts.length - 1] = { kind, text: tail.text + text }
    else parts.push({ kind, text })
    return { ...m, parts }
  })
}

function updateTool(id: string, change: Partial<Extract<Part, { kind: 'tool' }>>) {
  lastAssistant((m) => ({
    ...m,
    parts: m.parts.map((p) => (p.kind === 'tool' && p.id === id ? { ...p, ...change } : p)),
  }))
}

/** What a chat's events do to the panel. */
export function onChatEvent(event: ChatEvent) {
  switch (event.event) {
    case 'started':
      set((s) => ({ session: event.session ?? s.session, model: event.model ?? s.model }))
      break
    case 'text':
      appendText('text', event.text)
      break
    case 'thinking':
      appendText('thinking', event.text)
      break
    case 'toolStarted':
      lastAssistant((m) => ({
        ...m,
        parts: [
          ...m.parts,
          { kind: 'tool', id: event.id, name: event.name, input: null, ok: null, output: null },
        ],
      }))
      break
    case 'toolInput':
      updateTool(event.id, { input: event.input })
      break
    case 'toolFinished':
      updateTool(event.id, { ok: event.ok, output: event.output })
      break
    case 'turnFinished':
      set({ status: 'idle', error: event.error })
      void keep()
      break
    case 'ended':
      // The agent stopped; the next message starts it again, carrying on
      // the conversation by its session.
      set({ status: 'idle', chatId: null, error: get().status === 'answering' ? event.message : null })
      break
  }
}

/** Where the user is, for the agent. */
function context(): chat.ChatContext {
  const tab = activeTab()
  return {
    profileId: tab?.linked ? null : (tab?.profileId ?? null),
    database: tab?.linked ? null : (tab?.database ?? null),
    linked: tab?.linked ?? null,
    table: tab?.table ? [tab.table.schema, tab.table.name].filter(Boolean).join('.') : null,
  }
}

/** Sends the user's message, starting the chat first when needed. */
export async function sendMessage(text: string) {
  const message = text.trim()
  if (message === '' || get().status !== 'idle') return
  set((s) => ({
    error: null,
    key: s.key ?? crypto.randomUUID(),
    status: s.chatId === null ? 'starting' : 'answering',
    messages: [
      ...s.messages,
      { id: nextMessage++, role: 'user', parts: [{ kind: 'text', text: message }] },
      { id: nextMessage++, role: 'assistant', parts: [] },
    ],
  }))
  try {
    let id = get().chatId
    if (id === null) {
      const { agent, session, model } = get()
      id = await chat.chatStart(agent, model, session, context(), onChatEvent)
      set({ chatId: id, status: 'answering' })
    }
    await chat.chatSend(id, message)
  } catch (err) {
    set({ status: 'idle', error: errorText(err) })
  }
}

/** Stops the answer in progress. */
export function stopAnswer() {
  const id = get().chatId
  if (id !== null && get().status === 'answering') void chat.chatInterrupt(id).catch(() => {})
}

/** Puts `sql` in the front tab's editor at the cursor, or in a new tab. */
export function insertSql(sql: string) {
  const tab = activeTab()
  const view = tab ? editorFor(tab.id) : undefined
  if (!tab || !view || tab.designer) {
    newTab(undefined, sql)
    return
  }
  const { from, to } = view.state.selection.main
  const before = view.state.doc.sliceString(0, from)
  const text = (before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n') + sql
  view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } })
  view.focus()
}

/** Runs `sql` in a new tab where the front tab runs (a linked query's sources too). */
export async function runSql(sql: string) {
  const tab = activeTab()
  if (tab?.linked) {
    const linked = newLinkedTab(tab.linked)
    setTabText(linked.id, sql, sql.length)
    await runActive('all')
    return
  }
  await openQuery(undefined, sql, true)
}
