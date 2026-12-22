/**
 * T545 D1: Copilot's sessions, listed from `$COPILOT_HOME/session-state/<id>/` (A4: `workspace.yaml`
 * plus `events.jsonl`). Listing never derives a state, reads no more than the head of the event
 * log, and tells "no sessions" from "could not look".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

/** Bytes returned by each `FileHandle.read`, so the head-only read can be counted. */
const reads = vi.hoisted((): number[] => [])
/** `workspace.yaml` reads in flight, and the most seen at once (review I-2: a bounded scan). */
const yamlReads = vi.hoisted(() => ({ now: 0, max: 0 }))
/** Folders whose `readdir` fails as a denied folder does on Windows (EPERM), on every platform. */
const denied = vi.hoisted(() => new Set<string>())
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    readdir: (async (...args: Parameters<typeof real.readdir>) => {
      if (denied.has(String(args[0]))) {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      }
      return real.readdir(...args)
    }) as typeof real.readdir,
    readFile: (async (...args: Parameters<typeof real.readFile>) => {
      yamlReads.now++
      yamlReads.max = Math.max(yamlReads.max, yamlReads.now)
      try {
        await new Promise((r) => setTimeout(r, 1))
        return await real.readFile(...args)
      } finally {
        yamlReads.now--
      }
    }) as typeof real.readFile,
    open: async (...args: Parameters<typeof real.open>) => {
      const h = await real.open(...args)
      const read = h.read.bind(h) as (...a: unknown[]) => Promise<{ bytesRead: number }>
      ;(h as unknown as { read: unknown }).read = async (...a: unknown[]) => {
        const res = await read(...a)
        reads.push(res.bytesRead)
        return res
      }
      return h
    }
  }
})
import {
  LIST_CONCURRENCY,
  copilotSessionExists,
  listCopilotSessions,
  readWorkspaceYaml
} from '../src/main/providers/copilot/session-store'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'
const D = '44444444-4444-4444-8444-444444444444'

let root: string

function session(
  id: string,
  opts: { yaml?: string; events?: string | null; mtimeS: number }
): void {
  const dir = join(root, id)
  mkdirSync(dir, { recursive: true })
  if (opts.yaml !== undefined) writeFileSync(join(dir, 'workspace.yaml'), opts.yaml)
  if (opts.events !== null) {
    const p = join(dir, 'events.jsonl')
    writeFileSync(p, opts.events ?? '')
    utimesSync(p, opts.mtimeS, opts.mtimeS)
  }
  utimesSync(dir, opts.mtimeS, opts.mtimeS)
}

const start = (cwd: string): string =>
  JSON.stringify({ type: 'session.start', data: { sessionId: 'x', context: { cwd } } }) + '\n'

beforeEach(() => {
  root = join(mkdtempSync(join(realTmpdir(), 'harnu-copilot-store-')), 'session-state')
  mkdirSync(root)
  session(A, {
    yaml: `id: ${A}\ncwd: /work/example-web\nname: Fix the login form\nbranch: main\nupdated_at: 2026-12-09T10:00:00.000Z\nmc_pending_repository_warning:\n  name: nested, not the title\n`,
    events: start('/work/example-web'),
    mtimeS: 1_000
  })
  session(B, {
    yaml: `id: ${B}\ncwd: '/work/api gateway'\nname: "Add a \\"retry\\" flag"\n`,
    events: start('/work/api gateway'),
    mtimeS: 3_000
  })
  // No workspace.yaml: the event log's session.start says where it ran.
  session(C, { events: start('/work/example-web'), mtimeS: 2_000 })
})

afterEach(() => {
  vi.restoreAllMocks()
  denied.clear()
  try {
    chmodSync(root, 0o755)
  } catch {
    // already gone
  }
  rmSync(join(root, '..'), { recursive: true, force: true })
})

describe('readWorkspaceYaml', () => {
  it('reads top-level scalars, unquotes them, and ignores nested keys', () => {
    expect(
      readWorkspaceYaml(
        `id: ${A}\ncwd: '/a b'\nname: "Say \\"hi\\""\nbranch: feat/x\nupdated_at: 2026-12-09T10:00:00.000Z\nwarn:\n  name: nested\n`
      )
    ).toEqual({
      id: A,
      cwd: '/a b',
      name: 'Say "hi"',
      branch: 'feat/x',
      updatedAt: Date.parse('2026-12-09T10:00:00.000Z')
    })
  })

  it('tolerates junk: an empty or unparseable file reads as nothing', () => {
    expect(readWorkspaceYaml('')).toEqual({})
    expect(readWorkspaceYaml('::::\n- a list\n')).toEqual({})
  })
})

describe('listCopilotSessions', () => {
  it('lists the sessions newest first with cwd, title, branch and modifiedAt', async () => {
    const { sessions } = await listCopilotSessions(root, {})
    expect(sessions).toEqual([
      {
        nativeId: B,
        cwd: '/work/api gateway',
        title: 'Add a "retry" flag',
        modifiedAt: 3_000_000,
        resumable: true
      },
      { nativeId: C, cwd: '/work/example-web', modifiedAt: 2_000_000, resumable: true },
      {
        nativeId: A,
        cwd: '/work/example-web',
        title: 'Fix the login form',
        branch: 'main',
        modifiedAt: 1_000_000,
        resumable: true
      }
    ])
  })

  it('filters by cwd', async () => {
    const { sessions } = await listCopilotSessions(root, { cwd: '/work/example-web' })
    expect(sessions.map((s) => s.nativeId)).toEqual([C, A])
  })

  it('pages with cursor and limit', async () => {
    const first = await listCopilotSessions(root, { limit: 2 })
    expect(first.sessions.map((s) => s.nativeId)).toEqual([B, C])
    const second = await listCopilotSessions(root, { limit: 2, cursor: first.cursor })
    expect(second.sessions.map((s) => s.nativeId)).toEqual([A])
    const third = await listCopilotSessions(root, { limit: 2, cursor: second.cursor })
    expect(third.sessions).toEqual([])
  })

  it('a folder with neither file, or not named by a session id, is skipped, not an error', async () => {
    session(D, { events: null, mtimeS: 9_000 })
    mkdirSync(join(root, 'not-a-session'))
    writeFileSync(join(root, 'stray.txt'), 'x')
    const { sessions } = await listCopilotSessions(root, {})
    expect(sessions.map((s) => s.nativeId)).toEqual([B, C, A])
  })

  it('a session with workspace.yaml but no events.jsonl is listed, not resumable', async () => {
    session(D, { yaml: `id: ${D}\ncwd: /work/portal\n`, events: null, mtimeS: 9_000 })
    const { sessions } = await listCopilotSessions(root, {})
    expect(sessions[0]).toEqual({
      nativeId: D,
      cwd: '/work/portal',
      modifiedAt: 9_000_000,
      resumable: false
    })
  })

  it('a missing root returns an empty page', async () => {
    expect(await listCopilotSessions(join(root, 'nope'), {})).toEqual({ sessions: [], cursor: '' })
  })

  it('an unreadable root throws', async () => {
    denied.add(root)
    await expect(listCopilotSessions(root, {})).rejects.toThrow(/EPERM/)
  })

  // chmod has no effect on Windows, where a folder is denied through its ACL (the case above).
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a root with no permissions throws',
    async () => {
      chmodSync(root, 0o000)
      await expect(listCopilotSessions(root, {})).rejects.toThrow()
    }
  )

  it('a 50 MB events.jsonl costs one 4 KiB read', async () => {
    rmSync(join(root, C, 'events.jsonl'))
    writeFileSync(
      join(root, C, 'events.jsonl'),
      start('/work/example-web') + 'x'.repeat(50 * 1024 * 1024)
    )
    reads.length = 0
    const { sessions } = await listCopilotSessions(root, {})
    expect(sessions.find((s) => s.nativeId === C)?.cwd).toBe('/work/example-web')
    // A (yaml), B (yaml) and C: only C has no workspace.yaml, so only C's log is opened.
    expect(reads.length).toBe(1)
    expect(reads[0]).toBeLessThanOrEqual(4096)
  })
})

describe('listCopilotSessions over a large store', () => {
  it('reads at most LIST_CONCURRENCY sessions at once, and lists them all under a raised limit', async () => {
    const ids = Array.from(
      { length: 60 },
      (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`
    )
    for (const [i, id] of ids.entries()) {
      session(id, { yaml: `cwd: /work/example-web\n`, events: '', mtimeS: 10_000 + i })
    }
    yamlReads.max = 0
    const res = await listCopilotSessions(root, { limit: 1_000 })
    expect(res.sessions).toHaveLength(63)
    expect(yamlReads.max).toBeLessThanOrEqual(LIST_CONCURRENCY)
  })
})

describe('copilotSessionExists', () => {
  it('true when events.jsonl exists, false when not, unknown when the root cannot be read', async () => {
    expect(await copilotSessionExists(root, A)).toBe(true)
    expect(await copilotSessionExists(root, D)).toBe(false)
    expect(await copilotSessionExists(join(root, 'nope'), A)).toBe(false)
    expect(await copilotSessionExists(root, '../x')).toBe(false)
    denied.add(root)
    expect(await copilotSessionExists(root, A)).toBe('unknown')
  })

  // chmod has no effect on Windows, where a folder is denied through its ACL (the case above).
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'unknown when the root has no permissions',
    async () => {
      chmodSync(root, 0o000)
      expect(await copilotSessionExists(root, A)).toBe('unknown')
    }
  )
})
