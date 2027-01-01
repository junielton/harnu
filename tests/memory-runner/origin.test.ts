import * as fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearClaudePathCache } from '../../src/main/claude-cli'
import {
  __resetFleetModelForTests,
  __setRootDirForTests,
  getFleetFolders
} from '../../src/main/fleet-model'
import { resolveMemoryLocation } from '../../src/main/mcp/memory-store'
import { registerMemoryReadHandlers } from '../../src/main/memory-ipc'
import {
  closeMemoryRunner,
  BEAT_MS,
  startMemoryRunner,
  type ConsolidationView
} from '../../src/main/memory-runner/runtime'
import { originCheck } from '../../src/main/memory-runner/stage'
import { mkRealTmp } from '../helpers/tmp'

/**
 * Memory U3 S-4 — who answered a session, judged on the transcripts on disk. The fleet model and
 * its reader are the app's own here: they list no file that cannot be opened, no link, no directory
 * and no `claude -p` session, so what they list cannot be what decides.
 */

const env = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => env.userData },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args: unknown) => unknown) => {
      env.handlers.set(channel, fn)
    },
    on: () => undefined
  },
  BrowserWindow: { getAllWindows: () => [] }
}))

const START = new Date(2026, 10, 10, 10, 0, 0).getTime()
const TODAY = '2026-11-10'
const ID = '11111111-0000-4000-8000-000000000001'
const OTHER_ID = '22222222-0000-4000-8000-000000000001'
const THIRD_ID = '33333333-0000-4000-8000-000000000001'
const CLOSED = 'transcripts-unreadable'
const AS_ROOT = process.getuid?.() === 0

const realDelay = setTimeout
const before = {
  path: process.env.PATH,
  config: process.env.CLAUDE_CONFIG_DIR,
  home: process.env.HOME
}

let root = ''
let projects = ''
let repo = ''
let memoryDir = ''
let sent = ''
const spoiled: string[] = []

const write = (file: string, content: string): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}
const unreadable = (file: string): void => {
  fs.chmodSync(file, 0o000)
  spoiled.push(file)
}

interface Written {
  folder?: string
  entrypoint?: string
  messageId?: string
}

/** A transcript where the CLI writes it, under the slug of the folder it ran in. */
function transcript(id: string, over: Written = {}): string {
  const cwd = over.folder ?? repo
  const file = path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
  const at = { sessionId: id, cwd, entrypoint: over.entrypoint ?? 'cli' }
  const line = (type: string, message: object): string =>
    JSON.stringify({
      type,
      uuid: `${type}-1`,
      timestamp: new Date(START).toISOString(),
      ...at,
      message
    })
  write(
    file,
    [
      line('user', { role: 'user', content: 'Keep one file per note.' }),
      line('assistant', {
        id: over.messageId ?? 'msg_01AbCdEf',
        role: 'assistant',
        model: 'claude-sonnet-4-5-20250929',
        content: [{ type: 'text', text: 'One file per note it is.' }]
      })
    ].join('\n') + '\n'
  )
  // Long quiet, by the clock the runner is given.
  fs.utimesSync(file, new Date(START - 7_200_000), new Date(START - 7_200_000))
  return file
}
const BEDROCK = { entrypoint: 'sdk-cli', messageId: 'msg_bdrk_01Fake000000000000000000' }

function digest(id = ID, date = TODAY): void {
  write(
    path.join(memoryDir, 'sessions', `${date}-${id.slice(0, 8)}.md`),
    `# Store notes on disk

## Evidence

**Commits (1)**

- the notes store writes one file per note

> provenance: author=harnu · at=${date} · branch=main · session=${id}
`
  )
}

const invoke = async <T>(channel: string, args: unknown): Promise<T> =>
  (await env.handlers.get(channel)!({}, args)) as T

const view = async (): Promise<ConsolidationView> =>
  (await invoke<{ data: ConsolidationView }>('memory:consolidation:view', { folder: repo })).data

/** Turns consolidation on and waits for what the first look says. */
async function look(): Promise<ConsolidationView> {
  await invoke('memory:consolidation:set', { folder: repo, on: true })
  for (let i = 0; i < 1000; i++) {
    await vi.advanceTimersByTimeAsync(i === 0 ? 65_000 : 0)
    const seen = await view()
    if (seen.lastReport) return seen
    await new Promise((done) => realDelay(done, 5))
  }
  throw new Error('no report')
}

const listed = async (): Promise<string[]> =>
  (await getFleetFolders()).flatMap((f) => f.sessions.map((s) => s.sessionId))

beforeEach(async () => {
  root = mkRealTmp('harnu-runner-origin-')
  projects = path.join(root, 'projects')
  repo = path.join(root, 'example-web')
  env.userData = path.join(root, 'userData')
  sent = path.join(root, 'sent.txt')
  for (const dir of [projects, repo, env.userData]) fs.mkdirSync(dir, { recursive: true })
  memoryDir = (await resolveMemoryLocation(repo)).memoryDir
  write(
    path.join(env.userData, 'projects.json'),
    JSON.stringify({ version: 1, projects: [{ path: repo, alias: 'example-web' }] })
  )
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude-config')
  // A CLI that keeps what it was sent and proposes nothing.
  const result = { type: 'result', is_error: false, result: '{"proposals":[]}', usage: {} }
  const bin = path.join(root, 'bin')
  write(
    path.join(bin, 'claude'),
    `#!/usr/bin/env node
let stdin = ''
process.stdin.on('data', (d) => (stdin += d))
process.stdin.on('end', () => {
  require('fs').appendFileSync(${JSON.stringify(sent)}, stdin)
  process.stdout.write(${JSON.stringify(JSON.stringify(result))})
})
`
  )
  fs.chmodSync(path.join(bin, 'claude'), 0o755)
  process.env.PATH = `${bin}${path.delimiter}${before.path}`
  clearClaudePathCache()
  await __resetFleetModelForTests()
  __setRootDirForTests(projects)
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
  vi.setSystemTime(START)
  registerMemoryReadHandlers()
  startMemoryRunner()
})

afterEach(async () => {
  await closeMemoryRunner()
  vi.useRealTimers()
  await __resetFleetModelForTests()
  __setRootDirForTests(null)
  process.env.PATH = before.path
  process.env.HOME = before.home
  if (before.config === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = before.config
  clearClaudePathCache()
  for (const file of spoiled.splice(0)) if (fs.existsSync(file)) fs.chmodSync(file, 0o700)
  fs.rmSync(root, { recursive: true, force: true })
})

/** Held: nothing ran, and the pane counts it. */
async function heldBack(): Promise<void> {
  expect(await look()).toMatchObject({
    lastReport: { skipped: 'nothing-new', otherModel: 1 },
    pending: 0
  })
  expect(fs.existsSync(sent)).toBe(false)
}

describe('a transcript the app does not list is still judged', () => {
  it.skipIf(AS_ROOT)('leaves out one that cannot be opened', async () => {
    unreadable(transcript(ID))
    digest()
    expect(await listed()).not.toContain(ID)
    await heldBack()
  })

  it('leaves out a link', async () => {
    const file = transcript(ID)
    fs.renameSync(file, `${file}.real`)
    fs.symlinkSync(`${file}.real`, file)
    digest()
    expect(await listed()).not.toContain(ID)
    await heldBack()
  })

  it('leaves out a directory', async () => {
    const file = transcript(ID)
    fs.rmSync(file)
    fs.mkdirSync(file)
    digest()
    expect(await listed()).not.toContain(ID)
    await heldBack()
  })

  it('leaves out a claude -p session that Bedrock answered', async () => {
    transcript(ID, BEDROCK)
    digest()
    expect(await listed()).not.toContain(ID)
    await heldBack()
  })

  it('judges every file under the id: one of two is enough', async () => {
    transcript(ID)
    transcript(ID, { ...BEDROCK, folder: path.join(root, 'example-web-side') })
    digest()
    await heldBack()
  })

  it('never reads a bot home, and leaves its session out', async () => {
    transcript(ID, { folder: path.join(root, '.harnu', 'bots', 'scribe'), entrypoint: 'sdk-cli' })
    digest()
    await heldBack()
  })
})

/** Turns the clock to the next tick and waits for what it says. */
async function nextTick(): Promise<ConsolidationView> {
  const last = (await view()).lastReport?.at
  for (let i = 0; i < 1000; i++) {
    await vi.advanceTimersByTimeAsync(i === 0 ? BEAT_MS + 10_000 : 0)
    const seen = await view()
    if (seen.lastReport && seen.lastReport.at !== last) return seen
    await new Promise((done) => realDelay(done, 5))
  }
  throw new Error('no next report')
}

/** A folder of the transcripts root that nobody can enter. */
function closedFolder(): string {
  const dir = path.join(projects, '-somebody-elses')
  fs.mkdirSync(dir)
  unreadable(dir)
  return dir
}

const spent = (): number =>
  JSON.parse(fs.readFileSync(path.join(env.userData, 'memory-runner', 'state.json'), 'utf8'))
    .spentAll.tokens

describe('nobody could look: nothing is marked done and the next tick asks again', () => {
  it.skipIf(AS_ROOT)('waits on a folder it cannot enter, and goes on once it can', async () => {
    const dir = closedFolder()
    for (const id of [ID, OTHER_ID, THIRD_ID]) digest(id)
    transcript(ID)

    const held = await look()
    expect(held).toMatchObject({ lastReport: { skipped: CLOSED, folder: dir }, pending: 3 })
    expect(held.lastReport).not.toHaveProperty('otherModel')
    expect(fs.existsSync(sent)).toBe(false)
    expect(spent()).toBe(0)

    fs.chmodSync(dir, 0o700)
    const opened = await nextTick()
    expect(opened.lastReport).toMatchObject({ status: 'ok', sessionId: ID })
    expect(opened.pending).toBe(2)
  })

  it.skipIf(AS_ROOT)('waits on a projects root it cannot list, and names it', async () => {
    transcript(ID)
    digest()
    unreadable(projects)

    const held = await look()
    expect(held).toMatchObject({ lastReport: { skipped: CLOSED, folder: projects }, pending: 1 })
    expect(fs.existsSync(sent)).toBe(false)

    fs.chmodSync(projects, 0o700)
    expect((await nextTick()).lastReport).toMatchObject({ status: 'ok', sessionId: ID })
  })

  it.skipIf(AS_ROOT)('still leaves out a session another folder shows to be Bedrock', async () => {
    closedFolder()
    for (const id of [ID, OTHER_ID, THIRD_ID]) digest(id)
    transcript(ID, BEDROCK)
    transcript(OTHER_ID)

    expect(await look()).toMatchObject({
      lastReport: { skipped: CLOSED, otherModel: 1 },
      pending: 2
    })
    expect(fs.existsSync(sent)).toBe(false)
  })

  // The watermark is a date and a name: passing a later digest would pass the one that waits too.
  it.skipIf(AS_ROOT)('stops at that digest, so a session behind it marks nothing', async () => {
    const dir = closedFolder()
    digest(ID)
    digest(OTHER_ID, '2026-11-11')
    transcript(OTHER_ID, BEDROCK)

    const held = await look()
    expect(held).toMatchObject({ lastReport: { skipped: CLOSED }, pending: 2 })
    expect(held.lastReport).not.toHaveProperty('otherModel')

    fs.chmodSync(dir, 0o700)
    expect((await nextTick()).lastReport).toMatchObject({ status: 'ok', sessionId: ID })
    expect(await nextTick()).toMatchObject({
      lastReport: { skipped: 'nothing-new', otherModel: 1 },
      pending: 0
    })
  })

  it.skipIf(AS_ROOT)('writes the folder from the home directory, as a shell takes it', async () => {
    process.env.HOME = root
    closedFolder()
    digest()
    expect((await look()).lastReport).toMatchObject({ folder: '~/projects/-somebody-elses' })
  })
})

describe('what still goes', () => {
  it('sends a session Anthropic answered, with its excerpt', async () => {
    transcript(ID)
    digest()
    expect((await look()).lastReport).toMatchObject({ status: 'ok' })
    expect(fs.readFileSync(sent, 'utf8')).toContain('One file per note it is.')
  })

  it.each<[string, () => void]>([
    ['there is no transcript anywhere', () => undefined],
    ['there is no projects root', () => fs.rmSync(projects, { recursive: true })]
  ])('sends the digest alone when %s', async (_, set) => {
    set()
    digest()
    expect((await look()).lastReport).toMatchObject({ status: 'ok' })
    expect(fs.readFileSync(sent, 'utf8')).toContain('writes one file per note')
  })

  it('is not held by a project folder that is gone', async () => {
    fs.symlinkSync(path.join(root, 'removed'), path.join(projects, '-removed'))
    transcript(ID)
    digest()
    expect((await look()).lastReport).toMatchObject({ status: 'ok' })
  })

  it('takes no excerpt from a file only the disk lookup found', async () => {
    transcript(ID, { entrypoint: 'sdk-cli' })
    digest()
    expect((await look()).lastReport).toMatchObject({ status: 'ok' })
    expect(fs.readFileSync(sent, 'utf8')).not.toContain('One file per note it is.')
  })
})

describe('the look on disk', () => {
  it('builds a path from nothing but the shape of a session id', async () => {
    // Where `../escape` would lead from a project folder.
    fs.mkdirSync(path.join(projects, 'slug'))
    write(path.join(projects, 'escape.jsonl'), '{"type":"assistant","message":{}}\n')
    expect(await originCheck()('../escape')).toBe('direct')
  })

  it('lists the project folders once for all the sessions it is asked about', async () => {
    transcript(ID)
    transcript(OTHER_ID, BEDROCK)
    await getFleetFolders()
    const check = originCheck()
    const spy = vi.spyOn(fsp, 'readdir')
    const answers = [await check(ID), await check(OTHER_ID), await check(ID)]
    const listings = spy.mock.calls.filter(([dir]) => dir === projects).length
    spy.mockRestore()
    expect(answers).toEqual(['direct', 'elsewhere', 'direct'])
    expect(listings).toBe(1)
  })
})
