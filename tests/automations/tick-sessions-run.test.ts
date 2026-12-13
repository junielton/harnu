/**
 * Automations P5 S-12 (R-7, AC-4): the set a run's own credential feeds. Sessions a run starts are
 * withheld records (never evicted by count, persisted, dropped only when their transcript is gone);
 * the run's own session ids keep S-2's cap. A run's `message_session` marks the recipient's next
 * turn; a pending note tells `pty:create` which spawn a run asked for.
 */
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  MESSAGE_MARK_TTL_MS,
  TICK_SESSIONS_CAP,
  configureTickSessionStore,
  heldByMessagedTurn,
  isTickSession,
  isWithheldSession,
  markMessagedTurn,
  noteRunSpawn,
  noteRunSpawnedSession,
  noteTickSession,
  resetTickSessionsForTests,
  takeRunSpawn,
  tickSessions,
  unmarkMessagedTurn
} from '../../src/main/automations/tick-sessions'
import { sessionEvent } from '../../src/main/automations/events-core'
import { realTmpdir } from '../helpers/tmp'

const CHILD = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

const stop = (sessionId: string) =>
  sessionEvent(
    { sessionId, folder: '/work/repo', prev: 'working', next: 'idle', event: 'Stop', ts: 1 },
    tickSessions()
  )

describe('sessions a run started (withheld records)', () => {
  beforeEach(() => resetTickSessionsForTests())

  it('a session a run started is in the set and its Stop emits nothing; an operator session does', async () => {
    await noteRunSpawnedSession(CHILD)
    expect(isTickSession(CHILD)).toBe(true)
    expect(isWithheldSession(CHILD)).toBe(true)
    expect(stop(CHILD)).toBeNull()
    expect(stop(OTHER)).not.toBeNull()
  })

  it('stays in the set after 1,000 later runs: withheld records are never evicted by count', async () => {
    await noteRunSpawnedSession(CHILD)
    for (let i = 0; i <= TICK_SESSIONS_CAP; i++) noteTickSession(`run-${i}`)
    expect(isTickSession('run-0')).toBe(false)
    expect(isWithheldSession(CHILD)).toBe(true)
    expect(isTickSession(CHILD)).toBe(true)
    expect(stop(CHILD)).toBeNull()
  })

  it('a run id that is also withheld stays in the set when the run id is evicted', async () => {
    noteTickSession(CHILD)
    await noteRunSpawnedSession(CHILD)
    for (let i = 0; i <= TICK_SESSIONS_CAP; i++) noteTickSession(`run-${i}`)
    expect(tickSessions().has(CHILD)).toBe(true)
  })
})

describe('the store', () => {
  beforeEach(() => resetTickSessionsForTests())

  it('persists both records to a 0600 file and reads them back after a restart', async () => {
    const dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ticks-'))
    await configureTickSessionStore(dir, { transcriptGone: async () => false })
    noteTickSession('run-a')
    await noteRunSpawnedSession(CHILD)
    const file = path.join(dir, 'automation-run-sessions.json')
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600)

    resetTickSessionsForTests()
    expect(isTickSession(CHILD)).toBe(false)
    await configureTickSessionStore(dir, { transcriptGone: async () => false })
    expect(isWithheldSession(CHILD)).toBe(true)
    expect(isTickSession('run-a')).toBe(true)
  })

  it('drops a withheld record at load when its transcript is gone, and keeps one it cannot check', async () => {
    const dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ticks-'))
    await configureTickSessionStore(dir, { transcriptGone: async () => false })
    await noteRunSpawnedSession(CHILD)
    await noteRunSpawnedSession(OTHER)
    resetTickSessionsForTests()
    await configureTickSessionStore(dir, { transcriptGone: async (sid) => sid === CHILD })
    expect(isWithheldSession(CHILD)).toBe(false)
    expect(isWithheldSession(OTHER)).toBe(true)
  })

  it('a corrupt file reads as empty', async () => {
    const dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-ticks-'))
    await fs.writeFile(path.join(dir, 'automation-run-sessions.json'), '{not json')
    await configureTickSessionStore(dir, { transcriptGone: async () => false })
    expect(tickSessions().size).toBe(0)
  })
})

describe('a pending run spawn', () => {
  beforeEach(() => resetTickSessionsForTests())

  it("create_session's note is taken only by the agent-controlled spawn in its folder, once", () => {
    noteRunSpawn({ run: 'run-sid', folder: '/work/repo', agentOnly: true }, 0)
    expect(takeRunSpawn('/work/repo', 1, { prompt: 'card boot' })).toBeUndefined()
    expect(takeRunSpawn('/work/other', 1, { agentControlled: true })).toBeUndefined()
    expect(takeRunSpawn('/work/repo', 1, { agentControlled: true })).toBe('run-sid')
    expect(takeRunSpawn('/work/repo', 2, { agentControlled: true })).toBeUndefined()
  })

  it("a card's note is matched by its boot prompt, whatever folder the card spawns in", () => {
    noteRunSpawn({ run: 'run-sid', prompt: '  boot card A  ' }, 0)
    expect(takeRunSpawn('/work/repo', 1, { prompt: 'boot card B' })).toBeUndefined()
    expect(takeRunSpawn('/work/wt', 1, { agentControlled: true })).toBeUndefined()
    expect(takeRunSpawn('/work/wt', 1, { prompt: 'boot card A' })).toBe('run-sid')
  })

  it('a note expires, and its undo takes it back', () => {
    const undo = noteRunSpawn({ run: 'r1', prompt: 'p' }, 0)
    undo()
    expect(takeRunSpawn('/x', 1, { prompt: 'p' })).toBeUndefined()
    noteRunSpawn({ run: 'r2', folder: '/x', agentOnly: true }, 0)
    expect(takeRunSpawn('/x', 10 * 60_000, { agentControlled: true })).toBeUndefined()
  })
})

describe("the turn a run's message causes", () => {
  beforeEach(() => resetTickSessionsForTests())
  const SENT = 1_000_000
  const ev = (event: string, next: string, ts: number, prev?: string) =>
    ({ sessionId: OTHER, event, next, ts, ...(prev ? { prev } : {}) }) as const

  it('drops the needs-input inside the turn and the stop that ends it, then lapses', () => {
    markMessagedTurn(OTHER, SENT)
    expect(heldByMessagedTurn(ev('UserPromptSubmit', 'working', SENT + 5, 'idle'), SENT + 5)).toBe(
      true
    )
    expect(
      heldByMessagedTurn(ev('Notification', 'needs-input', SENT + 6, 'working'), SENT + 6)
    ).toBe(true)
    expect(heldByMessagedTurn(ev('PreToolUse', 'working', SENT + 7, 'needs-input'), SENT + 7)).toBe(
      true
    )
    expect(heldByMessagedTurn(ev('Stop', 'idle', SENT + 8, 'working'), SENT + 8)).toBe(true)
    // The turn ended: the next turn is the operator's again.
    expect(heldByMessagedTurn(ev('UserPromptSubmit', 'working', SENT + 9, 'idle'), SENT + 9)).toBe(
      false
    )
    expect(heldByMessagedTurn(ev('Stop', 'idle', SENT + 10, 'working'), SENT + 10)).toBe(false)
  })

  it('drops the failure that ends the turn', () => {
    markMessagedTurn(OTHER, SENT)
    expect(heldByMessagedTurn(ev('UserPromptSubmit', 'working', SENT + 1), SENT + 1)).toBe(true)
    expect(heldByMessagedTurn(ev('StopFailure', 'failed', SENT + 2, 'working'), SENT + 2)).toBe(
      true
    )
    expect(heldByMessagedTurn(ev('UserPromptSubmit', 'working', SENT + 3), SENT + 3)).toBe(false)
  })

  it('keeps a started turn past 10 minutes until it ends', () => {
    markMessagedTurn(OTHER, SENT)
    const late = SENT + MESSAGE_MARK_TTL_MS - 1
    expect(heldByMessagedTurn(ev('UserPromptSubmit', 'working', late, 'idle'), late)).toBe(true)
    const much = SENT + 3 * MESSAGE_MARK_TTL_MS
    expect(heldByMessagedTurn(ev('Notification', 'needs-input', much, 'working'), much)).toBe(true)
    expect(heldByMessagedTurn(ev('Stop', 'idle', much + 1, 'working'), much + 1)).toBe(true)
  })

  it('a turn that starts after 10 minutes is not held', () => {
    markMessagedTurn(OTHER, SENT)
    const after = SENT + MESSAGE_MARK_TTL_MS + 1
    expect(heldByMessagedTurn(ev('UserPromptSubmit', 'working', after, 'idle'), after)).toBe(false)
    expect(heldByMessagedTurn(ev('Stop', 'idle', after + 1, 'working'), after + 1)).toBe(false)
  })

  it('the stop of a turn already running at the send is not held (the recipient was busy)', () => {
    markMessagedTurn(OTHER, SENT)
    expect(heldByMessagedTurn(ev('Stop', 'idle', SENT + 1, 'working'), SENT + 1)).toBe(false)
    expect(
      heldByMessagedTurn(ev('Notification', 'needs-input', SENT + 2, 'working'), SENT + 2)
    ).toBe(false)
    // Its own turn, once the busy one ended and the message drained.
    expect(heldByMessagedTurn(ev('UserPromptSubmit', 'working', SENT + 3, 'idle'), SENT + 3)).toBe(
      true
    )
  })

  it('a turn seen only as idle → working (no prompt hook) counts as the start', () => {
    markMessagedTurn(OTHER, SENT)
    expect(heldByMessagedTurn(ev('PreToolUse', 'working', SENT + 1, 'idle'), SENT + 1)).toBe(true)
    expect(heldByMessagedTurn(ev('Stop', 'idle', SENT + 2, 'working'), SENT + 2)).toBe(true)
  })

  it('an unmarked session, and a mark taken back after a failed send, hold nothing', () => {
    expect(heldByMessagedTurn(ev('UserPromptSubmit', 'working', SENT), SENT)).toBe(false)
    markMessagedTurn(OTHER, SENT)
    unmarkMessagedTurn(OTHER)
    expect(heldByMessagedTurn(ev('UserPromptSubmit', 'working', SENT + 1), SENT + 1)).toBe(false)
  })
})
