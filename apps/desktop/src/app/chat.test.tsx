// @vitest-environment jsdom
//
// The chat panel: it finds the user's agents, starts a chat with the first
// message (telling the agent where the user is), streams the answer with
// its tool calls, and lets SQL from the answer go into the editor or run.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { blocks } from '../features/chat/Markdown'
import { activeTab, boot, newTab, resetApp, showSide, useApp } from '../state/app'
import { resetChat, useChat } from '../state/chat'
import { CHAT_AGENTS, databaseEntry, fakeBackend, profile } from '../test/backend'
import { App } from './App'

const pg = profile('pg', 'prod-pg')

async function start(agents = CHAT_AGENTS) {
  const backend = fakeBackend({
    profiles: [pg],
    catalog: [databaseEntry('pg', 'quicksilver_dev')],
    chatAgents: agents,
  })
  await boot()
  const user = userEvent.setup()
  render(<App />)
  act(() => {
    newTab({ profileId: 'pg', database: 'quicksilver_dev' })
    showSide('chat')
  })
  return { backend, user }
}

beforeEach(() => {
  resetApp()
  resetChat()
})
afterEach(() => {
  cleanup()
  clearMocks()
})

describe('the chat panel', () => {
  it('starts a chat with the first message and streams the answer', async () => {
    const { backend, user } = await start()
    expect(await screen.findByRole('button', { name: 'Agent: Claude Code' })).toBeTruthy()
    const box = screen.getByRole('textbox', { name: 'Message' })
    box.focus()
    await user.keyboard('How many customers?{Enter}')

    const log = await screen.findByRole('log', { name: 'Conversation' })
    await waitFor(() => expect(within(log).getByText('3', { selector: 'strong' })).toBeTruthy())
    expect(within(log).getByText('How many customers?')).toBeTruthy()
    // The tool call, in words, with what came back.
    expect(within(log).getByText('Ran a query')).toBeTruthy()
    expect(within(log).getByText('3 rows')).toBeTruthy()
    // A Markdown table, and thinking tucked away.
    expect(within(log).getByRole('table')).toBeTruthy()
    expect(within(log).getByText('Thinking')).toBeTruthy()

    const started = backend.called('chat_start')[0]?.args
    expect(started?.kind).toBe('claudeCode')
    expect(started?.context).toEqual({
      profileId: 'pg',
      database: 'quicksilver_dev',
      linked: null,
      table: null,
    })
    expect(backend.called('chat_send')[0]?.args.text).toBe('How many customers?')
    expect(useChat.getState().session).toBe('session-1')

    // A second message goes to the same chat.
    box.focus()
    await user.keyboard('And by city?{Enter}')
    await waitFor(() => expect(backend.called('chat_send')).toHaveLength(2))
    expect(backend.called('chat_start')).toHaveLength(1)
  })

  it('puts SQL from the answer into the editor, or runs it in a new tab', async () => {
    const { backend, user } = await start()
    const box = await screen.findByRole('textbox', { name: 'Message' })
    box.focus()
    await user.keyboard('Show me customers{Enter}')
    const log = await screen.findByRole('log', { name: 'Conversation' })
    await waitFor(() => expect(within(log).getAllByRole('button', { name: 'Run' }).length).toBeGreaterThan(0))
    const before = useApp.getState().tabs.length
    const runs = within(log).getAllByRole('button', { name: 'Run' })
    await user.click(runs[runs.length - 1] as HTMLElement)
    await waitFor(() => expect(useApp.getState().tabs.length).toBe(before + 1))
    expect(activeTab()?.sql).toBe('select name, city from customers')
    await waitFor(() =>
      expect(backend.called('run').at(-1)?.args.script).toBe('select name, city from customers'),
    )
  })

  it('shows how to sign in, and what to install when there is no agent', async () => {
    await start(CHAT_AGENTS.map((a) => (a.kind === 'claudeCode' ? { ...a, signedIn: false } : a)))
    expect(await screen.findByText('claude auth login')).toBeTruthy()
    cleanup()
    resetApp()
    resetChat()
    await start(CHAT_AGENTS.map((a) => ({ ...a, path: null })))
    expect(await screen.findByText('Chat with your own agent')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  })

  it('says when a turn fails, and stays ready for the next message', async () => {
    const { user } = await start()
    const box = await screen.findByRole('textbox', { name: 'Message' })
    box.focus()
    await user.keyboard('please fail{Enter}')
    expect((await screen.findByRole('alert')).textContent).toContain('could not answer')
    expect(useChat.getState().status).toBe('idle')
  })
})

describe('kept chats', () => {
  it('are kept after each answer, reopened, and carried on by the agent’s session', async () => {
    const { backend, user } = await start()
    const box = await screen.findByRole('textbox', { name: 'Message' })
    box.focus()
    await user.keyboard('How many customers?{Enter}')
    await waitFor(() => expect(backend.called('save_chat')).toHaveLength(1))
    expect(backend.called('save_chat')[0]?.args.chat).toMatchObject({
      agent: 'claudeCode',
      session: 'session-1',
      title: 'How many customers?',
    })

    await user.click(screen.getByRole('button', { name: 'New chat' }))
    expect(screen.queryByRole('log', { name: 'Conversation' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'History' }))
    const kept = await screen.findByRole('list', { name: 'Kept chats' })
    await user.click(within(kept).getByText('How many customers?'))
    const log = await screen.findByRole('log', { name: 'Conversation' })
    expect(within(log).getByText('How many customers?')).toBeTruthy()

    // The next message resumes the agent's conversation.
    const again = screen.getByRole('textbox', { name: 'Message' })
    again.focus()
    await user.keyboard('And last month?{Enter}')
    await waitFor(() => expect(backend.called('chat_start')).toHaveLength(2))
    expect(backend.called('chat_start')[1]?.args.resume).toBe('session-1')

    await user.click(screen.getByRole('button', { name: 'History' }))
    const list = await screen.findByRole('list', { name: 'Kept chats' })
    await user.click(within(list).getByRole('button', { name: 'Forget How many customers?' }))
    await waitFor(() => expect(backend.called('delete_chat')).toHaveLength(1))
  })
})

describe('Markdown', () => {
  it('reads fences (even unclosed), tables, lists and paragraphs', () => {
    const parsed = blocks(
      'Hi **there**\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```sql\nselect 1',
    )
    expect(parsed.map((b) => b.kind)).toEqual(['paragraph', 'list', 'table', 'code'])
    expect(parsed[3]).toEqual({ kind: 'code', lang: 'sql', text: 'select 1', open: true })
    expect(parsed[2]).toEqual({ kind: 'table', head: ['a', 'b'], rows: [['1', '2']] })
  })
})
