import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent', isPackaged: false } }))

import { startHookServer, type BridgeEvent } from '../src/main/hook-bridge'
import { buildHookConfig } from '../src/main/hook-installer'
import { buildHookSettingsBlob } from '../src/main/hook-settings-blob'

/**
 * T936 — which background agents are still running, read from the hooks Claude Code posts. The
 * payloads are the golden corpus's real ones: a `Stop` that lists a running agent, that agent's
 * `SubagentStop` (which still lists itself as running) and the next `Stop`.
 */

interface Body {
  session_id: string
  hook_event_name: string
  agent_id?: string
  background_tasks?: { id: string; type: string; status: string }[]
}

const corpus = readFileSync(
  join(__dirname, '../src/main/providers/claude/contract/corpus/hooks.ndjson'),
  'utf8'
)
  .split('\n')
  .filter((l) => l.trim() !== '')
  .map((l) => JSON.parse(l) as Body)

const stopWithAgent = corpus.find(
  (b) => b.hook_event_name === 'Stop' && (b.background_tasks?.length ?? 0) > 0
)!
const agent = stopWithAgent.background_tasks![0].id
const session = stopWithAgent.session_id
const agentStop = corpus.find((b) => b.hook_event_name === 'SubagentStop' && b.agent_id === agent)!
const sessionStart = { session_id: session, hook_event_name: 'SessionStart' }

let close: (() => Promise<void>) | null = null
afterEach(async () => {
  await close?.()
  close = null
})

async function bridge(): Promise<{
  post: (body: object, tag?: string) => Promise<void>
  lists: [string, string[]][]
  folded: BridgeEvent[]
}> {
  const lists: [string, string[]][] = []
  const folded: BridgeEvent[] = []
  const server = await startHookServer((ev) => folded.push(ev), 'tok', {
    onBackgroundAgents: (sessionId: string, agentIds: string[]) => lists.push([sessionId, agentIds])
  } as never)
  close = server.close
  const post = (body: object, tag = '_'): Promise<void> =>
    new Promise((resolve, reject) => {
      const event = (body as Body).hook_event_name
      const req = request(
        { port: server.port, method: 'POST', path: `/hook/tok/${event}/${tag}` },
        (res) => res.resume().on('end', () => resolve())
      )
      req.on('error', reject)
      req.end(JSON.stringify(body))
    })
  return { post, lists, folded }
}

describe('background agents from hooks', () => {
  it('reports the agents a Stop lists as still running', async () => {
    const { post, lists } = await bridge()
    await post(stopWithAgent)
    expect(lists).toEqual([[session, [agent]]])
  })

  it('drops an agent on its SubagentStop, even though later payloads still list it', async () => {
    const { post, lists } = await bridge()
    await post(stopWithAgent)
    await post(agentStop, 'agent')
    await post(stopWithAgent)
    expect(lists).toEqual([
      [session, [agent]],
      [session, []]
    ])
  })

  it('counts a resumed agent again', async () => {
    const { post, lists } = await bridge()
    await post(agentStop, 'agent')
    await post({ session_id: session, hook_event_name: 'SubagentStart', agent_id: agent }, 'agent')
    await post(stopWithAgent)
    expect(lists.at(-1)).toEqual([session, [agent]])
  })

  it('forgets the agents when a new process starts, but not on a compaction', async () => {
    const { post, lists } = await bridge()
    await post(stopWithAgent)
    await post({ ...sessionStart, source: 'compact' })
    expect(lists).toHaveLength(1)
    await post({ ...sessionStart, source: 'resume' })
    expect(lists.at(-1)).toEqual([session, []])
  })

  it('ignores background shells and finished tasks', async () => {
    const { post, lists } = await bridge()
    await post({
      ...stopWithAgent,
      background_tasks: [
        { id: 'sh-1', type: 'shell', status: 'running' },
        { id: 'a-2', type: 'subagent', status: 'completed' }
      ]
    })
    expect(lists).toEqual([])
  })

  it('keeps the subagent hooks out of the task-state fold', async () => {
    const { post, folded } = await bridge()
    await post(agentStop, 'agent')
    expect(folded).toEqual([])
  })

  it('subscribes both installs to the subagent hooks', () => {
    for (const config of [buildHookConfig(1, 't'), buildHookSettingsBlob(1, 't').hooks]) {
      for (const event of ['SubagentStart', 'SubagentStop']) {
        expect(JSON.stringify(config[event]), event).toContain(`/hook/t/${event}/agent`)
      }
    }
  })
})
