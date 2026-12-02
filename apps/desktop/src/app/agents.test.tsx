// @vitest-environment jsdom
//
// AI agents: turning access on, the setup for a client, an agent's query
// shown live in its own tab, and approving or declining a write.

import { clearMocks } from '@tauri-apps/api/mocks'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { boot, newTab, openDialog, resetApp, showAgentActivity, useApp } from '../state/app'
import { databaseEntry, fakeBackend, profile } from '../test/backend'
import { App } from './App'

const pg = profile('pg', 'prod-pg', { agents: 'askForWrites' })
const catalog = [databaseEntry('pg', 'quicksilver_dev')]

async function start() {
  const backend = fakeBackend({ profiles: [pg, profile('other', 'other-pg')], catalog })
  await boot()
  const user = userEvent.setup()
  render(<App />)
  return { backend, user }
}

beforeEach(() => resetApp())
afterEach(() => {
  cleanup()
  clearMocks()
})

describe('AI agents', () => {
  it('turns on from the title bar, and sets access, rules and each client’s own URL', async () => {
    const { user, backend } = await start()
    act(() => screen.getByRole('button', { name: 'AI agents' }).focus())
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'AI agents' })

    act(() => within(dialog).getByRole('switch', { name: 'Let agents connect' }).focus())
    await user.keyboard(' ')
    await waitFor(() => expect(backend.called('mcp_set_enabled').at(-1)?.args.enabled).toBe(true))
    expect(await within(dialog).findByText(/Listening on http:\/\/127.0.0.1:47817\/mcp/)).toBeTruthy()

    // Every connection, each with what agents may do there.
    const other = within(dialog).getByRole('group', { name: 'What agents may do with other-pg' })
    expect(within(other).getByRole('button', { name: 'Off', pressed: true })).toBeTruthy()
    act(() => within(other).getByRole('button', { name: 'Read' }).focus())
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(backend.called('update_profile').at(-1)?.args).toMatchObject({
        id: 'other',
        fields: { agents: 'readOnly' },
      }),
    )
    expect(useApp.getState().profiles.find((p) => p.id === 'other')?.agents).toBe('readOnly')

    // Rules apply to every connection.
    act(() => within(dialog).getByRole('switch', { name: 'Run read-only queries' }).focus())
    await user.keyboard(' ')
    await waitFor(() =>
      expect(backend.called('mcp_set_rules').at(-1)?.args.rules).toMatchObject({ queries: false }),
    )

    // Each client its own URL; the token hidden until asked for.
    act(() => within(dialog).getByRole('tab', { name: 'Set up an agent' }).focus())
    await user.keyboard('{Enter}')
    const setup = within(dialog).getByRole('region', { name: 'Set up an agent' })
    expect(setup.textContent).toContain(
      'claude mcp add --transport http quicksilver http://127.0.0.1:47817/c/claude-code/mcp',
    )
    expect(setup.textContent).not.toContain('qs-secret-token')
    act(() => within(setup).getByRole('button', { name: 'Show the token' }).focus())
    await user.keyboard('{Enter}')
    expect(setup.textContent).toContain('Bearer qs-secret-token')
    act(() => within(setup).getByRole('tab', { name: 'Claude Desktop' }).focus())
    await user.keyboard('{Enter}')
    expect(setup.textContent).toContain('"claude-desktop"')
    act(() => within(setup).getByRole('tab', { name: 'Codex' }).focus())
    await user.keyboard('{Enter}')
    expect(setup.textContent).toContain('url = "http://127.0.0.1:47817/c/codex/mcp"')
  })

  it('asks, with a warning, before letting agents do anything on a connection', async () => {
    const { user, backend } = await start()
    act(() => openDialog({ kind: 'agents' }))
    const dialog = await screen.findByRole('dialog', { name: 'AI agents' })
    const group = within(dialog).getByRole('group', { name: 'What agents may do with prod-pg' })
    act(() => within(group).getByRole('button', { name: 'Anything' }).focus())
    await user.keyboard('{Enter}')
    const warning = await screen.findByRole('alertdialog', { name: 'Let agents do anything on prod-pg?' })
    expect(warning.textContent).toContain('without asking you first')
    // Cancel has focus: Enter never allows it by accident.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(backend.called('update_profile')).toHaveLength(0)

    act(() => within(group).getByRole('button', { name: 'Anything' }).focus())
    await user.keyboard('{Enter}')
    const again = await screen.findByRole('alertdialog')
    act(() => within(again).getByRole('button', { name: 'Allow anything' }).focus())
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(backend.called('update_profile').at(-1)?.args).toMatchObject({
        id: 'pg',
        fields: { agents: 'full' },
      }),
    )
    expect(await within(dialog).findByRole('note')).toBeTruthy()
    // The Agents dialog is still open behind it.
    expect(screen.getByRole('dialog', { name: 'AI agents' })).toBeTruthy()
  })

  it('lists the agents that connected, and forgets one', async () => {
    const now = Date.now()
    fakeBackend({
      profiles: [pg],
      catalog,
      agentClients: [
        {
          id: 'cursor',
          name: 'Cursor',
          client: 'cursor-vscode 1.2',
          firstSeenMs: now - 86_400_000,
          lastSeenMs: now - 10_000,
          calls: 12,
          lastTool: 'run_query',
        },
      ],
    })
    await boot()
    const user = userEvent.setup()
    render(<App />)
    act(() => openDialog({ kind: 'agents' }))
    const dialog = await screen.findByRole('dialog', { name: 'AI agents' })
    const tab = await within(dialog).findByRole('tab', { name: 'Connected agents (1)' })
    act(() => tab.focus())
    await user.keyboard('{Enter}')
    const list = within(dialog).getByRole('list', { name: 'Connected agents' })
    expect(list.textContent).toContain('Cursor')
    expect(list.textContent).toContain('cursor-vscode 1.2')
    expect(list.textContent).toContain('12 calls · last run query · just now')
    act(() => within(list).getByRole('button', { name: 'Forget' }).focus())
    await user.keyboard('{Enter}')
    expect(await within(dialog).findByText(/No agent has connected yet/)).toBeTruthy()
  })

  it('shows an agent’s query live in a tab of its own, without taking the front', async () => {
    await start()
    act(() => void newTab({ profileId: 'pg', database: 'quicksilver_dev' }, 'select 1'))
    const front = useApp.getState().activeTabId
    expect(front).not.toBeNull()
    await act(() =>
      showAgentActivity({
        agent: 'Claude Code',
        title: 'Slow checkouts',
        profileId: 'pg',
        database: 'quicksilver_dev',
        sql: 'select * from people',
        resultIds: [77],
        rows: 3,
        elapsedMs: 12,
        error: null,
        linked: null,
      }),
    )
    const tab = useApp.getState().tabs.find((t) => t.agent === 'Claude Code')
    expect(tab?.title).toBe('Claude Code')
    expect(tab?.sql).toMatch(/^-- Claude Code · .* · Slow checkouts\nselect \* from people;$/)
    expect(tab?.run?.results.map((r) => r.resultId)).toEqual([77])
    expect(useApp.getState().activeTabId).toBe(front)
    // A second query joins the same tab.
    await act(() =>
      showAgentActivity({
        agent: 'Claude Code',
        title: null,
        profileId: 'pg',
        database: 'quicksilver_dev',
        sql: 'select 2',
        resultIds: [],
        rows: 0,
        elapsedMs: 1,
        error: 'column "x" does not exist',
        linked: null,
      }),
    )
    const again = useApp.getState().tabs.filter((t) => t.agent === 'Claude Code')
    expect(again).toHaveLength(1)
    expect(again[0]?.sql.split('\n\n')).toHaveLength(2)
    expect(again[0]?.run?.status).toBe('failed')
    // A linked query shows with its sources; the next plain one drops them.
    const sources = [
      { profileId: 'pg', database: 'quicksilver_dev', alias: 'prod' },
      { profileId: 'pg', database: 'analytics', alias: 'stats' },
    ]
    await act(() =>
      showAgentActivity({
        agent: 'Claude Code',
        title: null,
        profileId: 'pg',
        database: null,
        sql: 'select 3 from prod.public.people join stats.public.visits using (id)',
        resultIds: [],
        rows: 0,
        elapsedMs: 1,
        error: null,
        linked: sources,
      }),
    )
    const linked = useApp.getState().tabs.find((t) => t.agent === 'Claude Code')
    expect(linked?.linked).toEqual(sources)
  })

  it('runs a proposed write only when approved', async () => {
    const { user, backend } = await start()
    const approval = {
      id: 5,
      agent: 'Cursor',
      profileId: 'pg',
      database: 'quicksilver_dev',
      statements: ['delete from sessions where expires_at < now()'],
      reason: 'Clear out expired sessions',
    }
    act(() => openDialog({ kind: 'agentApproval', approval }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Cursor wants to change prod-pg / quicksilver_dev',
    })
    expect(dialog.textContent).toContain('Clear out expired sessions')
    expect(dialog.textContent).toContain('delete from sessions')
    // Decline has focus: Enter never approves by accident.
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(backend.called('agent_answer').at(-1)?.args).toEqual({ id: 5, approved: false }),
    )

    act(() => openDialog({ kind: 'agentApproval', approval: { ...approval, id: 6 } }))
    const second = await screen.findByRole('dialog', { name: /Cursor wants to change/ })
    act(() => within(second).getByRole('button', { name: 'Approve and run' }).focus())
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(backend.called('agent_answer').at(-1)?.args).toEqual({ id: 6, approved: true }),
    )
  })
})
