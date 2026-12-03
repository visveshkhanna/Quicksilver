// Chat with the agent the user already has (Claude Code, Codex, Gemini CLI,
// Cursor), through Quicksilver's tools only.

import { Channel, invoke } from '@tauri-apps/api/core'
import type { AgentKind } from './generated/AgentKind'
import type { AgentStatus } from './generated/AgentStatus'
import type { ChatContext } from './generated/ChatContext'
import type { ChatEvent } from './generated/ChatEvent'

export type { AgentKind, AgentStatus, ChatContext, ChatEvent }

/** Every agent Quicksilver knows, installed or not, and whether each is signed in. */
export function chatAgents(): Promise<AgentStatus[]> {
  return invoke('chat_agents')
}

/** Starts a chat; `onEvent` receives its events. Resolves to the chat's id. */
export function chatStart(
  kind: AgentKind,
  model: string | null,
  resume: string | null,
  context: ChatContext,
  onEvent: (event: ChatEvent) => void,
): Promise<number> {
  const channel = new Channel<ChatEvent>()
  channel.onmessage = onEvent
  return invoke('chat_start', { kind, model, resume, context, onEvent: channel })
}

export function chatSend(id: number, text: string): Promise<void> {
  return invoke('chat_send', { id, text })
}

export function chatInterrupt(id: number): Promise<void> {
  return invoke('chat_interrupt', { id })
}

export function chatClose(id: number): Promise<void> {
  return invoke('chat_close', { id })
}
