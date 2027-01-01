// @vitest-environment jsdom
/**
 * T545 stp-11: who a row says started its session. A model answers in a Codex session an agent started, so
 * only a start an agent, a card or an automation asked for says `agent`; the launch of any other row says
 * nothing or `operator`, and main takes both as the operator.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { resolveSpawnSpec } from '../src/renderer/src/components/spawn-spec'

const A = '/repo/a'
const onDisk = {
  sessionId: '01a2cf2a-ef7e-78c2-8555-8539d420de2f',
  projectPath: A,
  provider: 'codex',
  status: 'active',
  resumable: true,
  fullPath: '',
  modified: '2026-12-31T00:00:00.000Z'
} as Session

beforeEach(() => {
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy({}, { get: () => () => () => {} })
  useSessionsStore().folders = [
    { path: A, alias: 'a', sessions: [onDisk], expanded: true, pinned: true }
  ]
})

describe('who a row says started its session', () => {
  const codex = { provider: 'codex' } as const
  it.each<[string, string | undefined, (s: ReturnType<typeof useSessionsStore>) => unknown]>([
    ['New session', 'operator', (s) => s.createNewSession(A, undefined, undefined, codex)],
    ['a fork', 'operator', (s) => s.createForkedSession(onDisk.sessionId)],
    ['one read from disk, as after a restart', undefined, () => undefined],
    [
      'create_session',
      'agent',
      (s) =>
        s.insertAgentSession(
          { folderPath: A, syntheticId: 'synthetic-1' } as never,
          'hi',
          {},
          codex
        )
    ],
    ['a card', 'agent', (s) => s.dispatchCardSession(A, 'hi', undefined, codex)]
  ])('%s: %s', (_, origin, make) => {
    const s = useSessionsStore()
    make(s)
    const rows = s.allSessions.filter((r) => r.synthetic === true)
    const row = rows[0] ?? s.allSessions[0]
    expect(rows).toHaveLength(origin ? 1 : 0)
    expect(resolveSpawnSpec(row, row.sessionId).spawnedBy).toBe(origin)
  })
})

describe('New session never hands over a row an agent made', () => {
  type Store = ReturnType<typeof useSessionsStore>
  const made: Array<[string, (s: Store, provider?: string) => unknown]> = [
    [
      'create_session',
      (s, provider) =>
        s.insertAgentSession(
          { folderPath: A, syntheticId: 'synthetic-1' } as never,
          'the agent’s prompt',
          {},
          provider ? { provider } : undefined
        )
    ],
    [
      'a card',
      (s, provider) =>
        s.dispatchCardSession(A, 'the card’s prompt', undefined, provider ? { provider } : {})
    ]
  ]
  const clients = [undefined, 'codex', 'copilot', 'antigravity']
  it.each(
    made.flatMap(([how, make]) => clients.map((c) => [how, c ?? 'claude', make, c] as const))
  )(
    '%s, %s: the operator gets a row of their own, with their choice and no prompt',
    (_how, _client, make, provider) => {
      const s = useSessionsStore()
      make(s, provider)
      const theirs = s.allSessions.find((r) => r.synthetic === true)!
      const options = { posture: 'ask' }
      const id = s.createNewSession(
        A,
        undefined,
        undefined,
        provider ? { provider, options } : undefined
      )!
      expect(id).not.toBe(theirs.sessionId)
      expect(s.selectedId).toBe(id)
      const row = s.findSessionById(id)!
      const spec = resolveSpawnSpec(row, id)
      expect(spec.spawnedBy).toBe('operator')
      expect(spec.agentControlled).toBeUndefined()
      expect(JSON.stringify(spec)).not.toContain('prompt')
      if (provider) expect(spec.agent).toMatchObject({ provider, options })
      // Pressed again, it is their own blank row that comes back, as before.
      expect(s.createNewSession(A, undefined, undefined, provider ? { provider } : undefined)).toBe(
        id
      )
    }
  )
})
