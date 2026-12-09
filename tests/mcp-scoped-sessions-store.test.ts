/**
 * BUG-6 — the registry of sessions Harnu started for a step survives an app restart, so a worker resumed
 * after the restart (or after a usage-limit pause that outlived the app) still gets its credential back.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'
import {
  configureScopedSessionStore,
  rememberScopedSession,
  resetScopedSessionsForTest,
  scopedSessionFor
} from '../src/main/mcp/scoped-sessions'

const SID = '7b1d0c2e-aaaa-4bbb-8ccc-ddddeeeeffff'
const STEP = { role: 'worker', missionId: 'mnt-0465eb4c', stepId: 'stp-7' } as const

let dir: string
beforeEach(async () => {
  resetScopedSessionsForTest()
  dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-scoped-sessions-'))
})

describe('scoped-sessions store (BUG-6)', () => {
  it('remembers what a session was started as, and nothing for an unknown one', async () => {
    await rememberScopedSession(SID, STEP, '/work/example-web')
    expect(await scopedSessionFor(SID)).toMatchObject({ spawn: STEP, folder: '/work/example-web' })
    expect(await scopedSessionFor('0e4c2a9e-1111-4222-8333-444455556666')).toBeUndefined()
  })

  it('survives a restart: a fresh process reading the same store knows the session', async () => {
    await configureScopedSessionStore(dir)
    await rememberScopedSession(SID, STEP, '/work/example-web')
    const stat = await fs.stat(path.join(dir, 'scoped-sessions.json'))
    if (process.platform !== 'win32') expect(stat.mode & 0o777).toBe(0o600)

    resetScopedSessionsForTest() // the app quits
    await configureScopedSessionStore(dir) // ...and starts again
    expect(await scopedSessionFor(SID)).toMatchObject({ spawn: STEP, folder: '/work/example-web' })
  })

  it('never stores a bearer, only the scope', async () => {
    await configureScopedSessionStore(dir)
    await rememberScopedSession(SID, STEP, '/work/example-web')
    const body = await fs.readFile(path.join(dir, 'scoped-sessions.json'), 'utf8')
    expect(body).not.toContain('scp_')
  })

  it('a corrupt store reads as empty and does not throw', async () => {
    await fs.writeFile(path.join(dir, 'scoped-sessions.json'), '{not json')
    await configureScopedSessionStore(dir)
    expect(await scopedSessionFor(SID)).toBeUndefined()
  })

  it('drops entries that are not a step session', async () => {
    await fs.writeFile(
      path.join(dir, 'scoped-sessions.json'),
      JSON.stringify({
        sessions: {
          [SID]: { spawn: { role: 'observer', missionId: 'm', stepId: 's' }, folder: '/x', at: 1 },
          'not-a-uuid': { spawn: STEP, folder: '/x', at: 1 }
        }
      })
    )
    await configureScopedSessionStore(dir)
    expect(await scopedSessionFor(SID)).toBeUndefined()
    expect(await scopedSessionFor('not-a-uuid')).toBeUndefined()
  })
})
