import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  parseRegistryEntry,
  registryStatusToTaskState,
  startSessionRegistryWatcher,
  type SessionRegistryWire
} from '../src/main/session-registry-watch'
import { realTmpdir } from './helpers/tmp'

/**
 * T92 PID session-registry overlay (`~/.claude/sessions/<pid>.json`). The pure
 * parse/map core is the tested value; the chokidar effect is exercised via a temp
 * dir seeded BEFORE the watcher starts (deterministic initial scan) plus the
 * feature gate (absent dir → silent no-op).
 */

// A real registry file shape observed on the shipped CLI (v2.1.202, BG_SESSIONS on).
const SAMPLE = {
  pid: 1033129,
  sessionId: 'b1c3ee19-16ca-422d-8e65-3a8ec320fad1',
  cwd: '/home/u/proj',
  status: 'idle',
  statusUpdatedAt: 1783435387653,
  kind: 'interactive'
}

describe('parseRegistryEntry', () => {
  it('extracts sessionId/status/updatedAt from a real entry', () => {
    const e = parseRegistryEntry(JSON.stringify(SAMPLE))
    expect(e).toEqual({
      sessionId: 'b1c3ee19-16ca-422d-8e65-3a8ec320fad1',
      status: 'idle',
      waitingFor: undefined,
      updatedAt: 1783435387653
    })
  })

  it('captures waitingFor when the session is waiting', () => {
    const e = parseRegistryEntry(
      JSON.stringify({ ...SAMPLE, status: 'waiting', waitingFor: 'approve Bash' })
    )
    expect(e?.status).toBe('waiting')
    expect(e?.waitingFor).toBe('approve Bash')
  })

  it('falls back to updatedAt when statusUpdatedAt is absent', () => {
    const { statusUpdatedAt: _drop, ...rest } = SAMPLE
    const e = parseRegistryEntry(JSON.stringify({ ...rest, updatedAt: 42 }))
    expect(e?.updatedAt).toBe(42)
  })

  it('returns null for missing sessionId / invalid JSON / non-object', () => {
    expect(parseRegistryEntry(JSON.stringify({ pid: 1, status: 'idle' }))).toBeNull()
    expect(parseRegistryEntry('{not json')).toBeNull()
    expect(parseRegistryEntry(JSON.stringify([1, 2]))).toBeNull()
  })
})

describe('registryStatusToTaskState', () => {
  it('maps the three known statuses', () => {
    expect(registryStatusToTaskState('busy')).toBe('working')
    expect(registryStatusToTaskState('waiting')).toBe('needs-input')
    expect(registryStatusToTaskState('idle')).toBe('idle')
  })

  it('maps absent / unknown status to undefined (no override)', () => {
    expect(registryStatusToTaskState(undefined)).toBeUndefined()
    expect(registryStatusToTaskState('mystery')).toBeUndefined()
  })
})

describe('startSessionRegistryWatcher (effect)', () => {
  let cleanup: (() => void) | null = null
  afterEach(() => {
    cleanup?.()
    cleanup = null
  })

  it('feature gate: an absent sessions dir → silent no-op handle, never emits', () => {
    const sent: SessionRegistryWire[] = []
    const handle = startSessionRegistryWatcher((_c, p) => sent.push(p), {
      dir: join(realTmpdir(), 'harnu-no-such-dir-xyz-t92')
    })
    cleanup = () => void handle.close()
    expect(sent).toHaveLength(0)
  })

  it('emits the mapped task-state for a file present at startup (initial scan)', async () => {
    const dir = mkdtempSync(join(realTmpdir(), 'harnu-sessions-'))
    writeFileSync(join(dir, '1033129.json'), JSON.stringify({ ...SAMPLE, status: 'busy' }))

    const events: SessionRegistryWire[] = []
    const done = new Promise<void>((resolve) => {
      const handle = startSessionRegistryWatcher(
        (_c, p) => {
          events.push(p)
          resolve()
        },
        { dir }
      )
      cleanup = () => {
        void handle.close()
        rmSync(dir, { recursive: true, force: true })
      }
    })
    await Promise.race([done, new Promise((r) => setTimeout(r, 3000))])

    expect(events.length).toBeGreaterThanOrEqual(1)
    expect(events[0]).toMatchObject({
      sessionId: SAMPLE.sessionId,
      taskState: 'working',
      updatedAt: SAMPLE.statusUpdatedAt
    })
  })

  it('stp-6 AC-5: the boot seed sent before any renderer listened stays readable as a snapshot', async () => {
    const dir = mkdtempSync(join(realTmpdir(), 'harnu-sessions-'))
    writeFileSync(join(dir, '1033129.json'), JSON.stringify({ ...SAMPLE, status: 'busy' }))
    writeFileSync(
      join(dir, '1033130.json'),
      JSON.stringify({ ...SAMPLE, pid: 1033130, sessionId: 'quiet', status: undefined })
    )
    // No window exists yet: every seed event is sent into the void, as it is 0.6 s after spawn.
    let sent = 0
    const handle = startSessionRegistryWatcher(() => sent++, { dir })
    cleanup = () => {
      void handle.close()
      rmSync(dir, { recursive: true, force: true })
    }
    for (let i = 0; i < 60 && sent === 0; i++) await new Promise((r) => setTimeout(r, 50))
    expect(sent).toBeGreaterThanOrEqual(1)

    // The page asks once it is up (and again after a window reload): the busy session is still there.
    expect(handle.snapshot()).toEqual([
      { sessionId: SAMPLE.sessionId, taskState: 'working', updatedAt: SAMPLE.statusUpdatedAt }
    ])
    expect(handle.snapshot()).toEqual(handle.snapshot())

    // The process exits: its entry leaves the snapshot with the clear event.
    rmSync(join(dir, '1033129.json'))
    for (let i = 0; i < 60 && handle.snapshot().length > 0; i++)
      await new Promise((r) => setTimeout(r, 50))
    expect(handle.snapshot()).toEqual([])
  })
})
