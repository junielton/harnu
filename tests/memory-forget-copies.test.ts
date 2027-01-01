/**
 * Forget's other copies under `userData`: what Harnu keeps of a session outside its prompt index
 * and command log. Invented sessions, a fake home, real git.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir, getVersion: () => '0.0.0', getLocale: () => 'en' },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { forgetCopies } from '../src/main/memory-forget-copies'
import { closeDigestEngine, registerDigestEngine } from '../src/main/memory-digest'
import { handoffLabelsFor } from '../src/main/mcp/handoff-core'
import { emptyFacts } from '../src/main/mcp/digest-transcript'
import {
  LABELS_FILE,
  STATE_FILE,
  openYourMoveStore,
  setYourMoveStore
} from '../src/main/your-move/store'
import type { YourMoveCard } from '../src/main/your-move/core'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const GONE = 'aaaaaaaa-0000-4000-8000-000000000001'
const LIVE = 'bbbbbbbb-0000-4000-8000-000000000002'
const ELSEWHERE = 'cccccccc-0000-4000-8000-000000000003'

let tmp: string
let repo: string
let other: string
let memory: string

const git = (cwd: string, ...args: string[]): void => {
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args],
    { stdio: 'ignore' }
  )
}

async function put(file: string, text: string): Promise<string> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
  return file
}

const read = (file: string): Promise<string> => fs.readFile(file, 'utf8')

const realHome = process.env.HOME
const projects = (): string => path.join(os.homedir(), '.claude', 'projects')

beforeEach(async () => {
  tmp = mkRealTmp('forget-copies-')
  userData.dir = path.join(tmp, 'userData')
  await fs.mkdir(userData.dir, { recursive: true })
  for (const name of ['example-web', 'api-gateway']) {
    await fs.mkdir(path.join(tmp, name))
    git(path.join(tmp, name), 'init', '-q')
    git(path.join(tmp, name), 'commit', '-q', '--allow-empty', '-m', 'first')
  }
  repo = path.join(tmp, 'example-web')
  other = path.join(tmp, 'api-gateway')
  memory = path.join(repo, '.harnu', 'memory')
  for (const id of [GONE, LIVE]) {
    await put(path.join(memory, 'sessions', `2026-12-20-${id.slice(0, 8)}.md`), '# page\n')
  }
  // A home of this case's own: nothing under a home folder is ever removed.
  process.env.HOME = path.join(tmp, 'home')
})

afterEach(async () => {
  closeDigestEngine()
  setYourMoveStore(null)
  process.env.HOME = realHome
  await fs.rm(tmp, { recursive: true, force: true })
})

const withTranscript = (): Promise<string> =>
  put(path.join(projects(), 'slug', `${LIVE}.jsonl`), '{}\n')

const snapshotPage = (id: string, locale = 'en'): string => {
  const { labels } = handoffLabelsFor(locale)
  return [
    '---',
    'kind: handoff',
    'schema: 1',
    'generated: 2026-12-20T15:00:00Z',
    'session: 11111111-0000-4000-8000-000000000000',
    `locale: ${locale}`,
    '---',
    '',
    '# Title',
    '',
    `## ${labels.nextAction}`,
    '',
    '- "walrus said next" · 3 h ago',
    '',
    `## ${labels.lastSession}`,
    '',
    `> walrus concluded ([[sessions/2026-12-20-${id.slice(0, 8)}]]) · 3 h ago`,
    '',
    `## ${labels.openQuestions}`,
    '',
    '- D-2 a question of a spec (spec x, open)',
    '- walrus asked? (session) · 3 h ago',
    '',
    `## ${labels.notes}`,
    '',
    '<!-- harnu:notes:begin -->',
    'typed by a person',
    '## Last session',
    '> typed by a person too',
    '<!-- harnu:notes:end -->',
    '',
    '> provenance: harnu · 2026-12-20 15:00 · session 11111111',
    ''
  ].join('\n')
}

const snapshot = (name: string): string =>
  path.join(
    userData.dir,
    'handoff-snapshots',
    createHash('sha256').update(memory).digest('hex').slice(0, 12),
    name
  )

describe('the handoff snapshots', () => {
  beforeEach(withTranscript)

  it.each(['en', 'pt-BR'])('lose the quotes of a gone session, %s', async (locale) => {
    const file = await put(snapshot('_.md'), snapshotPage(GONE, locale))
    const then = new Date('2026-12-20T15:00:00Z')
    await fs.utimes(file, then, then)

    await forgetCopies(repo)

    const after = await read(file)
    expect(after).not.toContain('walrus')
    expect(after).toContain('D-2 a question of a spec')
    expect(after).toContain('typed by a person\n## Last session\n> typed by a person too')
    expect(after).toContain('generated: 2026-12-20T15:00:00Z')
    expect(after).toContain('> provenance: harnu')
    expect((await fs.stat(file)).mtimeMs).toBe(then.getTime())
  })

  it('keep the quotes of a session whose transcript is there', async () => {
    const file = await put(snapshot('_.md'), snapshotPage(LIVE))
    await forgetCopies(repo)
    expect(await read(file)).toBe(snapshotPage(LIVE))
  })
})

describe('the digest state', () => {
  const entry = (word: string): object => ({
    lastDigestAt: Date.now() - 1000,
    last: { head: 'abc', userTurns: 4 },
    scan: {
      offset: 77,
      facts: {
        ...emptyFacts(),
        userTurns: 4,
        asked: [{ question: `${word} q`, answer: `${word} a` }],
        openQuestions: [`${word} open`],
        lastAssistantText: `${word} said`,
        lastAssistantTail: `${word} tail`
      }
    }
  })

  beforeEach(withTranscript)

  it('loses the text of this repository’s gone sessions and keeps the dates and ids', async () => {
    const file = path.join(userData.dir, 'memory-digest-state.json')
    const sessions = {
      [GONE]: entry('walrus'),
      [LIVE]: entry('otter'),
      [ELSEWHERE]: entry('heron')
    }
    await put(file, JSON.stringify({ version: 1, sessions }))
    registerDigestEngine()

    await forgetCopies(repo)

    const after = JSON.parse(await read(file)).sessions
    expect(JSON.stringify(after[GONE])).not.toContain('walrus')
    expect(after[GONE].lastDigestAt).toBe((sessions[GONE] as { lastDigestAt: number }).lastDigestAt)
    expect(after[GONE].last).toEqual({ head: 'abc', userTurns: 4 })
    expect(after[GONE].scan.offset).toBe(77)
    expect(after[LIVE]).toEqual(sessions[LIVE])
    expect(after[ELSEWHERE]).toEqual(sessions[ELSEWHERE])
  })
})

describe('Your move', () => {
  beforeEach(withTranscript)

  const card = (id: string, sessionId: string, folder: string, over = {}): YourMoveCard => ({
    id,
    sessionId,
    folder,
    kind: 'question',
    ask: `${id} walrus`,
    source: 'judge',
    lane: 'live',
    openedAt: Date.now(),
    updatedAt: Date.now(),
    ...over
  })

  it('loses the cards and labels of this repository’s gone sessions', async () => {
    const cards = [
      card('gone-open', GONE, repo),
      card('gone-closed', GONE, repo, { closedAt: Date.now(), closedBy: 'answered' }),
      card('live', LIVE, repo),
      card('elsewhere', ELSEWHERE, other),
      card('mission', GONE, repo, { source: 'mission' })
    ]
    const state = await put(
      path.join(userData.dir, STATE_FILE),
      JSON.stringify({ version: 1, cards, cursors: {} })
    )
    const labels = await put(
      path.join(userData.dir, LABELS_FILE),
      cards.map((c) => `${JSON.stringify({ ts: 1, label: 'answered', card: c })}\n`).join('')
    )
    setYourMoveStore(await openYourMoveStore(state))

    await forgetCopies(repo)

    const kept = ['live', 'elsewhere', 'mission']
    expect(JSON.parse(await read(state)).cards.map((c: YourMoveCard) => c.id)).toEqual(kept)
    const lines = (await read(labels)).trim().split('\n')
    expect(lines.map((l) => JSON.parse(l).card.id)).toEqual(kept)
  })

  it('says so when its file cannot be reached', async () => {
    await put(path.join(userData.dir, STATE_FILE), '{}')
    await expect(forgetCopies(repo)).rejects.toThrow()
  })
})

describe('transcripts that cannot be listed', () => {
  it('erases nothing, and says so', async () => {
    const file = await put(snapshot('_.md'), snapshotPage(GONE))
    await put(projects(), 'not a folder')
    await expect(forgetCopies(repo)).rejects.toThrow()
    expect(await read(file)).toContain('walrus')
  })
})
