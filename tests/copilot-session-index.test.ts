/**
 * T545 D8 (P13): the Copilot listing works from what changed. A second listing of an unchanged store
 * reads no session file; a session that changed, appeared or went away shows on the next listing; and
 * a session past the newest 1,000 that comes back to life shows within INDEX_COLD_ROUNDS listings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

/** `workspace.yaml` reads, so "read nothing" is a count. */
const yamlReads = vi.hoisted(() => ({ n: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    readFile: (async (...args: Parameters<typeof real.readFile>) => {
      yamlReads.n++
      return real.readFile(...args)
    }) as typeof real.readFile
  }
})
import {
  INDEX_COLD_ROUNDS,
  INDEX_HOT,
  listCopilotSessions
} from '../src/main/providers/copilot/session-store'

let root: string

const idOf = (n: number): string =>
  `${n.toString(16).padStart(8, '0')}-aaaa-4aaa-8aaa-${n.toString(16).padStart(12, '0')}`

function session(n: number, opts: { cwd?: string; name?: string; mtimeS: number }): string {
  const id = idOf(n)
  const dir = join(root, id)
  mkdirSync(dir, { recursive: true })
  const yaml = join(dir, 'workspace.yaml')
  const events = join(dir, 'events.jsonl')
  writeFileSync(
    yaml,
    `id: ${id}\ncwd: ${opts.cwd ?? '/work/example-web'}\n${opts.name ? `name: ${opts.name}\n` : ''}`
  )
  writeFileSync(events, '{"type":"session.start","data":{}}\n')
  utimesSync(yaml, opts.mtimeS, opts.mtimeS)
  utimesSync(events, opts.mtimeS, opts.mtimeS)
  return id
}

beforeEach(() => {
  root = mkdtempSync(join(realTmpdir(), 'harnu-copilot-index-'))
  yamlReads.n = 0
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the Copilot session index', () => {
  it('reads no session file again when nothing changed', async () => {
    for (let n = 1; n <= 20; n++) session(n, { mtimeS: 1_000 + n })
    await listCopilotSessions(root, {})
    expect(yamlReads.n).toBe(20)
    await listCopilotSessions(root, {})
    expect(yamlReads.n).toBe(20)
  })

  it('a changed session is read again on the next listing', async () => {
    session(1, { name: 'Old title', mtimeS: 1_000 })
    session(2, { mtimeS: 2_000 })
    await listCopilotSessions(root, {})
    session(1, { name: 'New title', mtimeS: 3_000 })
    const { sessions } = await listCopilotSessions(root, {})
    expect(sessions[0]).toMatchObject({
      nativeId: idOf(1),
      title: 'New title',
      modifiedAt: 3_000_000
    })
  })

  it('a new session shows, and a removed one goes, on the next listing', async () => {
    session(1, { mtimeS: 1_000 })
    await listCopilotSessions(root, {})
    session(2, { mtimeS: 2_000 })
    rmSync(join(root, idOf(1)), { recursive: true })
    const { sessions } = await listCopilotSessions(root, {})
    expect(sessions.map((s) => s.nativeId)).toEqual([idOf(2)])
  })

  it('a store that went away lists empty, and a new one at the same path is read fresh', async () => {
    session(1, { mtimeS: 1_000 })
    await listCopilotSessions(root, {})
    rmSync(root, { recursive: true })
    expect((await listCopilotSessions(root, {})).sessions).toEqual([])
    mkdirSync(root)
    session(2, { mtimeS: 2_000 })
    expect((await listCopilotSessions(root, {})).sessions.map((s) => s.nativeId)).toEqual([idOf(2)])
  })

  it('concurrent listings share one refresh', async () => {
    for (let n = 1; n <= 10; n++) session(n, { mtimeS: 1_000 + n })
    await Promise.all([listCopilotSessions(root, {}), listCopilotSessions(root, { limit: 3 })])
    expect(yamlReads.n).toBe(10)
  })

  it(`a session past the newest ${INDEX_HOT} that comes back shows within ${INDEX_COLD_ROUNDS} listings`, async () => {
    const total = INDEX_HOT + 20
    for (let n = 1; n <= total; n++) session(n, { mtimeS: 10_000 + n })
    await listCopilotSessions(root, {})
    // The oldest session is resumed outside Harnu: it is now the newest.
    session(1, { name: 'Back again', mtimeS: 50_000 })
    const seen: number[] = []
    for (let round = 1; round <= INDEX_COLD_ROUNDS; round++) {
      const { sessions } = await listCopilotSessions(root, { limit: 1 })
      if (sessions[0].nativeId === idOf(1)) seen.push(round)
    }
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[0]).toBeLessThanOrEqual(INDEX_COLD_ROUNDS)
  }, 60_000)
})
