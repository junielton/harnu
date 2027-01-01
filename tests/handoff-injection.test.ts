/**
 * Boot injection of the memory handoff (memory U2, spec F-5/F-6): the real route of the Hook
 * Bridge, the real memory store and the real switch, over throwaway folders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { request } from 'node:http'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir, isPackaged: false },
  ipcMain: { handle: (): void => {} }
}))
// The known folders are the pinned ones here; this machine's own session index is not read.
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async () => []
}))

import { startHookServer } from '../src/main/hook-bridge'
import { encodePathToSlug } from '../src/shared/claude-slug'
import {
  readHandoffInjection,
  readLastInjection,
  writeHandoffInjection
} from '../src/main/memory-ipc'
import {
  createSessionStartInjection,
  injectionsSettled,
  lastInjection,
  INJECTIONS_KEPT
} from '../src/main/handoff-injection'
import {
  getUserProjectHandoffInjection,
  setUserProjectHandoffInjection
} from '../src/main/user-projects'

useFakeHome()

const SID = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
const GENERATED = '2026-12-23T12:00:00Z'
const SOURCE = '0b9e1d52-6f0a-4c43-9a1e-3f4d2c7a8b10'

let tmp: string
let repo: string
let memoryDir: string
let close: (() => Promise<void>) | null = null
let port = 0

const page = (body: string): string =>
  `---\nkind: handoff\nschema: 1\ngenerated: ${GENERATED}\nbranch: main\nlocale: en\n---\n\n${body}\n`

const writtenBy = (session: string): string =>
  page('WHERE-WE-LEFT-OFF').replace('branch: main\n', `session: ${session}\nbranch: main\n`)

const line = (at: string): string => `${JSON.stringify({ type: 'assistant', timestamp: at })}\n`

/** A transcript whose last dated line is at `at`, followed by a line with no time. */
function transcript(at: string): string {
  const path = join(tmp, `${at.replace(/\W/g, '')}.jsonl`)
  writeFileSync(
    path,
    [
      JSON.stringify({ type: 'user', timestamp: '2026-12-23T10:00:00.000Z' }),
      JSON.stringify({ type: 'assistant', timestamp: at }),
      JSON.stringify({ type: 'last-prompt', lastPrompt: 'x' }),
      ''
    ].join('\n')
  )
  return path
}

/**
 * The route finds the transcript from the session id and folder (memory chapter 6), so the file a
 * case names, and the one a fork copied beside it, go where the CLI keeps them.
 */
function keep(named: unknown): void {
  const project = join(process.env.HOME!, '.claude', 'projects', encodePathToSlug(repo))
  rmSync(project, { recursive: true, force: true })
  mkdirSync(project, { recursive: true })
  if (typeof named !== 'string') return
  const source = join(dirname(named), `${SOURCE}.jsonl`)
  if (existsSync(named)) copyFileSync(named, join(project, `${SID}.jsonl`))
  if (existsSync(source)) copyFileSync(source, join(project, `${SOURCE}.jsonl`))
}

function post(tag: string, body: Record<string, unknown>): Promise<string> {
  keep(body.transcript_path)
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({ session_id: SID, cwd: repo, ...body })
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: `/hook/tok/SessionStart/${tag}`,
        method: 'POST',
        headers: { 'content-length': Buffer.byteLength(data) }
      },
      (res) => {
        let text = ''
        res.on('data', (c) => (text += c))
        res.on('end', () => resolve(text))
      }
    )
    req.on('error', reject)
    req.end(data)
  })
}

const given = (answer: string): string =>
  (JSON.parse(answer) as { hookSpecificOutput?: { additionalContext: string } }).hookSpecificOutput
    ?.additionalContext ?? ''

beforeEach(async () => {
  tmp = mkRealTmp('handoff-inject-')
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'example-web')
  memoryDir = join(repo, '.harnu', 'memory')
  mkdirSync(memoryDir, { recursive: true })
  writeFileSync(join(memoryDir, 'hot.md'), page('WHERE-WE-LEFT-OFF'))
  const started = await startHookServer(() => undefined, 'tok', {
    sessionStart: createSessionStartInjection({ sessions: async () => [] })
  })
  close = started.close
  port = started.port
})

afterEach(async () => {
  await close?.()
  close = null
  await injectionsSettled()
  rmSync(tmp, { recursive: true, force: true })
})

describe('boot injection', () => {
  it('resume compact and agent sessions follow the rules', async () => {
    const after = transcript('2026-12-23T13:00:00.000Z')
    const before = transcript('2026-12-23T11:00:00.000Z')
    for (const source of ['resume', 'fork']) {
      // The handoff is older than what this session already holds: nothing to tell it.
      expect(await post('inject', { source, transcript_path: after })).toBe('{}')
      expect(given(await post('inject', { source, transcript_path: before }))).toContain(
        'WHERE-WE-LEFT-OFF'
      )
      expect(
        given(await post('inject', { source, transcript_path: join(tmp, 'absent.jsonl') }))
      ).toContain('WHERE-WE-LEFT-OFF')
    }
    for (const source of ['startup', 'clear', 'compact'])
      expect(given(await post('inject', { source, transcript_path: after }))).toContain(
        'WHERE-WE-LEFT-OFF'
      )
    for (const source of ['startup', 'compact', 'resume'])
      expect(await post('agent', { source, transcript_path: before })).toBe('{}')
    // A source the CLI has never sent is given nothing.
    expect(await post('inject', { source: 'something-new' })).toBe('{}')
  })

  it('a resume is never handed the page its own session wrote', async () => {
    writeFileSync(join(memoryDir, 'hot.md'), writtenBy(SID))
    // The page is derived when the session ends, so it is always later than the last line.
    const before = transcript('2026-12-23T11:00:00.000Z')
    expect(await post('inject', { source: 'resume', transcript_path: before })).toBe('{}')
    // With no transcript there is no conversation that holds it, and a new one starts without.
    for (const source of ['startup', 'clear'])
      expect(given(await post('inject', { source, transcript_path: before }))).toContain(
        'WHERE-WE-LEFT-OFF'
      )
    expect(
      given(await post('inject', { source: 'resume', transcript_path: join(tmp, 'absent.jsonl') }))
    ).toContain('WHERE-WE-LEFT-OFF')
  })

  it('a fork is judged on the conversation it copies', async () => {
    // The fork's own file is not written when it starts; the source's is beside it.
    const own = join(tmp, 'the-fork.jsonl')
    const from = (at: string): void => writeFileSync(join(tmp, `${SOURCE}.jsonl`), line(at))
    const fork = (): Promise<string> =>
      post(`inject/${SOURCE}`, { source: 'fork', transcript_path: own })

    from('2026-12-23T11:00:00.000Z')
    expect(given(await fork())).toContain('WHERE-WE-LEFT-OFF')
    from('2026-12-23T13:00:00.000Z')
    expect(await fork()).toBe('{}')

    writeFileSync(join(memoryDir, 'hot.md'), writtenBy(SOURCE))
    from('2026-12-23T11:00:00.000Z')
    expect(await fork()).toBe('{}')
  })

  it('switch persists and inherits and the record is bounded', async () => {
    const worktree = join(repo, '.claude', 'worktrees', 'card-one')
    mkdirSync(worktree, { recursive: true })
    await expect(getUserProjectHandoffInjection(worktree)).resolves.toBe(true)
    await setUserProjectHandoffInjection(repo, false)
    expect(await post('inject', { source: 'startup' })).toBe('{}')
    expect(await post('inject', { source: 'startup', cwd: worktree })).toBe('{}')
    await expect(lastInjection(memoryDir)).resolves.toBeNull()
    await setUserProjectHandoffInjection(repo, true)

    for (let i = 0; i < INJECTIONS_KEPT + 5; i++)
      await post('inject', { source: 'startup', session_id: `session-${i}` })
    await injectionsSettled()
    const file = JSON.parse(
      readFileSync(join(userData.dir, 'handoff-injections.json'), 'utf8')
    ) as Record<string, unknown[]>
    expect(Object.keys(file)).toEqual([memoryDir])
    expect(file[memoryDir]).toHaveLength(20)
    await expect(lastInjection(memoryDir)).resolves.toMatchObject({
      sessionId: `session-${INJECTIONS_KEPT + 4}`,
      source: 'startup',
      branch: 'main',
      snapshot: false,
      promptChars: 0
    })
    const last = await lastInjection(memoryDir)
    expect(last?.chars).toBeGreaterThan(100)
    expect(Number.isNaN(Date.parse(last!.at))).toBe(false)
  })
})

describe('what the Memory pane asks', () => {
  it('reads and sets injection only for a known folder', async () => {
    const stranger = join(tmp, 'elsewhere')
    mkdirSync(stranger)
    const refused = { ok: false, code: 'outside-roots' }
    expect(await readHandoffInjection(stranger)).toEqual(refused)
    expect(await readLastInjection(stranger)).toEqual(refused)
    expect(await writeHandoffInjection(stranger, false)).toEqual(refused)
    expect(await getUserProjectHandoffInjection(stranger)).toBe(true)
    expect(await writeHandoffInjection(repo, 'no' as unknown as boolean)).toEqual({
      ok: false,
      code: 'invalid-path'
    })

    await setUserProjectHandoffInjection(repo, true) // pins the folder
    expect(await readHandoffInjection(repo)).toEqual({ ok: true, enabled: true })
    expect(await readLastInjection(repo)).toEqual({ ok: true, last: null })

    expect(given(await post('inject', { source: 'startup' }))).toContain('WHERE-WE-LEFT-OFF')
    await injectionsSettled()
    expect(await readLastInjection(repo)).toMatchObject({
      ok: true,
      last: { sessionId: SID, source: 'startup' }
    })

    expect(await writeHandoffInjection(repo, false)).toEqual({ ok: true, enabled: false })
    expect(await readHandoffInjection(repo)).toEqual({ ok: true, enabled: false })
  })
})
