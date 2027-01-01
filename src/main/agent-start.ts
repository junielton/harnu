/**
 * T545 stp-11: the one start Harnu makes for an agent's request, which is the only one a model may answer
 * in. The window starts the terminal, so main hands it a ticket with the request and takes it back in
 * `pty:create`. The ticket is good once, for that client, folder and prompt, and only while the request is
 * open. A row, a terminal or a click has none, and nothing else the window says can ask for auto mode.
 */
import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import type { ProviderId } from '../shared/agent-adapter'

export interface AgentStart {
  provider: ProviderId
  folder: string
  prompt?: string
}

const open = new Map<string, AgentStart>()

/** An agent asked for a session: its ticket, and the call that ends the request, started or not. */
export function openAgentStart(start: AgentStart): { ticket: string; end: () => void } {
  const ticket = randomUUID()
  open.set(ticket, start)
  return { ticket, end: () => void open.delete(ticket) }
}

/** Whether `start` is the one the ticket was made for. The ticket is spent either way. */
export function takeAgentStart(ticket: unknown, start: AgentStart): boolean {
  if (typeof ticket !== 'string') return false
  const asked = open.get(ticket)
  open.delete(ticket)
  return (
    asked !== undefined &&
    asked.provider === start.provider &&
    path.resolve(asked.folder) === path.resolve(start.folder) &&
    (asked.prompt ?? '').trim() === (start.prompt ?? '').trim()
  )
}

/** How many requests are open (tests). */
export const openAgentStarts = (): number => open.size
