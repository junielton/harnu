import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  ipcMain: { handle: (): void => {} }
}))

import { createHandoffWriter } from '../src/main/memory-handoff'
import { createDigestEngine } from '../src/main/mcp/digest-engine'
import { readTranscriptFacts, readTranscriptTruth } from '../src/main/mcp/digest-io'
import { memoryDirFor } from '../src/main/mcp/memory-core'
import { appendMemoryEntry } from '../src/main/mcp/memory-store'
import { renderDigest, type GitEvidence } from '../src/main/mcp/digest-core'
import {
  emptyFacts,
  scanTranscriptLines,
  ITEM_MAX,
  LAST_TEXT_MAX
} from '../src/main/mcp/digest-transcript'
import { realTmpdir } from './helpers/tmp'
import { SECRET_FIXTURES, ghToken, secretValueOf } from './helpers/secret-fixtures'
import { SHAPES } from './helpers/capture-shapes'
import { createPromptIndex } from '../src/main/mcp/prompt-index'
import { lastSessionFromDigest, renderBootBlock } from '../src/main/mcp/handoff-core'
import { createMissionRecord } from '../src/main/missions/record-store'
import { writeDigest } from '../src/main/memory-digest'
import { buildTickInput, renderRollup } from '../src/main/memory-runner/core'
import type { TranscriptEntry } from '../src/main/transcript-truth'
import {
  SECRET_COMMIT_MS,
  secretTranscriptLines,
  type SecretTranscriptFields
} from './helpers/secret-transcript'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

/**
 * Memory S-1b: a secret in a session no longer drops its digest. The digest path replaces each
 * match with `[redacted:<kind>]` before any cut, the write path still refuses what survives.
 */

const SID = '5ec2e7a1-0000-4000-8000-000000000000'
const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const fixture = (kind: string): string => SECRET_FIXTURES.find(([k]) => k === kind)![1]

let tmp: string
let folder: string

beforeEach(async () => {
  tmp = await mkdtemp(join(realTmpdir(), 'digest-redact-'))
  folder = join(tmp, 'proj')
  await fs.mkdir(folder, { recursive: true })
  userData.dir = join(tmp, 'userData')
})

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true })
})

interface GitFields {
  subject?: string
  file?: string
}

/** Runs the real engine over a transcript on disk, writing through the real memory store. */
interface SessionOpts {
  /** Makes the folder a git repo on the session's branch, with this commit subject. */
  repoSubject?: string
  /** The session's branch (default `main`). */
  branch?: string
  /** The session id (default {@link SID}); a second session in the same folder needs its own. */
  sid?: string
}

async function digestSession(
  fields: SecretTranscriptFields,
  git: GitFields = {},
  opts: SessionOpts = {}
): Promise<{ page: string; hot: string; refusals: string[]; state: string }> {
  const sid = opts.sid ?? SID
  const branch = opts.branch ?? 'main'
  const transcriptPath = join(tmp, `${sid}.jsonl`)
  await fs.writeFile(transcriptPath, secretTranscriptLines(fields).join('\n') + '\n')
  const head = '1'.repeat(40)
  const evidence: GitEvidence = {
    kind: 'repo',
    head,
    commits: [
      {
        hash: head,
        shortHash: head.slice(0, 8),
        committedAt: Math.floor(SECRET_COMMIT_MS / 1000),
        subject: git.subject ?? 'fix the login flow'
      }
    ],
    fileStats: [{ added: 3, deleted: 1, file: git.file ?? 'src/login.ts' }],
    dirtyCount: 0
  }
  const refusals: string[] = []
  let state = ''
  const memoryDir = memoryDirFor(folder)
  // The handoff reads the branch and the last commit from the folder's own git.
  const subject = opts.repoSubject ?? (opts.branch ? 'fix: rotate' : undefined)
  if (subject !== undefined && !existsSync(join(folder, '.git'))) {
    const run = (...args: string[]): Buffer => execFileSync('git', ['-C', folder, ...args])
    run('init', '-q', '-b', branch)
    run('config', 'user.email', 'dev@example.test')
    run('config', 'user.name', 'Dev')
    run('config', 'commit.gpgsign', 'false')
    run('commit', '-q', '--allow-empty', '-m', subject)
  }
  const engine = createDigestEngine({
    resolveSession: async () => ({ transcriptPath, folder, branch }),
    readFacts: readTranscriptFacts,
    readTruth: readTranscriptTruth,
    gatherGit: async () => evidence,
    writeDigest: async (_f, page, entry, sessionId) => {
      const res = await appendMemoryEntry({
        memoryDir,
        page,
        entry,
        author: 'agent',
        sessionId,
        now: NOW
      })
      if (!res.ok) refusals.push(`${res.error}: ${res.detail}`)
      return res
    },
    writeHandoff: createHandoffWriter({
      now: () => NOW,
      locale: () => 'en',
      prs: async () => null,
      log: () => {}
    }),
    captureRefusal: async () => null,
    memoryCheckout: async (f) => f,
    saveState: (s) => {
      state = JSON.stringify(s)
    },
    now: () => NOW,
    setTimer: () => undefined,
    clearTimer: () => undefined
  })
  await engine.onTaskEdge({
    sessionId: sid,
    event: 'SessionEnd',
    taskState: 'completed',
    ts: NOW,
    source: 'hook'
  })
  engine.close()
  const sessions = join(memoryDir, 'sessions')
  const names = existsSync(sessions) ? await fs.readdir(sessions) : []
  const name = names.find((n) => n.endsWith(`-${sid.slice(0, 8)}.md`))
  const page = name ? await fs.readFile(join(sessions, name), 'utf8') : ''
  const hotPath = join(memoryDir, 'hot.md')
  const hot = existsSync(hotPath) ? await fs.readFile(hotPath, 'utf8') : ''
  return { page, hot, refusals, state }
}

describe('a secret in a digested field is redacted, not fatal (AC-R1)', () => {
  const cases: [string, string, (s: string) => [SecretTranscriptFields, GitFields]][] = [
    ['the title', 'anthropic-key', (s) => [{ title: `Rotate ${s} today` }, {}]],
    [
      'the last message',
      'openai-project-key',
      (s) => [{ lastText: `I used ${s} for the call.` }, {}]
    ],
    ['an asked question', 'github-token', (s) => [{ question: `Is ${s} the right token?` }, {}]],
    ['an answer', 'stripe-key', (s) => [{ answer: `Use ${s}` }, {}]],
    [
      'an open question',
      'gitlab-token',
      (s) => [{ lastText: `Done. Should I revoke ${s} now?` }, {}]
    ],
    [
      'the recap',
      'npm-token',
      (s) => [{ awaySummary: `Goal: publish with ${s}. Next: ship.` }, {}]
    ],
    [
      'the last prompt',
      'bearer-token',
      (s) => [{ lastPrompt: `call the API with ${s} please` }, {}]
    ],
    ['a commit subject', 'github-fine-grained-token', (s) => [{}, { subject: `add ${s} to ci` }]],
    ['a file path', 'pypi-token', (s) => [{}, { file: `config/${s}.txt` }]],
    [
      'a private key in the last message',
      'private-key-block',
      (s) => [{ lastText: `Here it is:\n${s}\nDone.` }, {}]
    ],
    [
      'a URL password in the last message',
      'url-password',
      (s) => [{ lastText: `Connect with ${s} and retry.` }, {}]
    ]
  ]

  it.each(cases)('%s', async (_label, kind, place) => {
    const secret = fixture(kind)
    const value = secretValueOf(kind, secret)
    const [fields, git] = place(secret)
    const { page, hot, refusals } = await digestSession(fields, git)
    expect(refusals).toEqual([])
    expect(page).not.toBe('')
    expect(page).toContain(`[redacted:${kind}]`)
    expect(page).not.toContain(value)
    expect(hot).not.toBe('')
    expect(hot).not.toContain(value)
    // The whole memory dir holds the value nowhere (index, timeline, anything).
    const all = await readTree(memoryDirFor(folder))
    expect(all).not.toContain(value)
  })

  it('redacts in hot.md too, where the conclusion and the open questions are quoted', async () => {
    const t = ghToken()
    const q = fixture('slack-token')
    const { hot } = await digestSession({ lastText: `Shipped ${t}. Should I post ${q} now?` })
    expect(hot).toContain('[redacted:github-token]')
    expect(hot).toContain('[redacted:slack-token]')
    expect(hot).not.toContain(t)
    expect(hot).not.toContain(q)
  })
})

describe('control characters are removed from quoted transcript text (AC-R6)', () => {
  it('through the engine and the real writer', async () => {
    const { page, hot } = await digestSession({
      title: 'Fix\u0007 the‮ login\u0000 flow',
      lastText: 'All done\u001B[31m red\u009B text⁦ here. Next?',
      lastPrompt: 'run\u0008 it\u0085 again'
    })
    expect(page).toContain('# Fix the login flow')
    expect(page).toContain('All done red text here.')
    expect(page).toContain('run it again')
    // eslint-disable-next-line no-control-regex
    const controls = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]/
    expect(page).not.toMatch(controls)
    expect(hot).not.toMatch(controls)
  })
})

describe('redaction runs before every cut (AC-R2)', () => {
  /** The token's first characters: a cut that ran first would leave exactly these behind. */
  const prefixOf = (t: string): string => t.slice(0, 8)

  it('the last message, cut at LAST_TEXT_MAX', () => {
    const t = ghToken()
    const text = 'x'.repeat(LAST_TEXT_MAX - 20) + ' ' + t + ' tail'
    const f = scanTranscriptLines(
      [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-12-01T10:00:00.000Z',
          message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text }] }
        })
      ],
      emptyFacts()
    )
    expect(f.lastAssistantText).not.toContain(prefixOf(t))
    expect(f.lastAssistantTail).not.toContain(prefixOf(t))
  })

  it('an asked question and its answer, cut at ITEM_MAX', () => {
    const t = ghToken()
    const long = 'q'.repeat(ITEM_MAX - 20) + ' ' + t
    const f = scanTranscriptLines([
      JSON.stringify({
        type: 'assistant',
        message: {
          id: 'm1',
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'a1', name: 'AskUserQuestion', input: {} }]
        }
      }),
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a1' }] },
        toolUseResult: { answers: { [long]: long } }
      })
    ])
    expect(f.asked).toHaveLength(1)
    expect(f.asked[0].question).not.toContain(prefixOf(t))
    expect(f.asked[0].answer).not.toContain(prefixOf(t))
  })

  it('an open question, cut at ITEM_MAX', () => {
    const t = ghToken()
    const text = 'Should I ' + 'w'.repeat(ITEM_MAX - 25) + ' ' + t + ' now?'
    const f = scanTranscriptLines([
      JSON.stringify({
        type: 'assistant',
        message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text }] }
      })
    ])
    expect(f.openQuestions).toHaveLength(1)
    expect(f.openQuestions[0]).not.toContain(prefixOf(t))
  })

  const commit = (subject: string) => ({
    hash: '2'.repeat(40),
    shortHash: '22222222',
    committedAt: 1,
    subject
  })
  const repo = (subject: string): GitEvidence => ({
    kind: 'repo',
    head: '2'.repeat(40),
    commits: [commit(subject)],
    fileStats: [],
    dirtyCount: 0
  })

  it('the digest title, the recap and the left-off line', () => {
    const t = ghToken()
    const out = renderDigest({
      date: '2026-12-01',
      title: 'T'.repeat(180) + ' ' + t,
      sessionShort: 'abcdef12',
      reason: 'ended',
      plan: { action: 'write', evidence: 'commits', relevance: 'commits' },
      git: repo('fix'),
      facts: emptyFacts(),
      awaySummary: 'r'.repeat(1480) + ' ' + t,
      lastPrompt: 'p'.repeat(480) + ' ' + t
    })
    expect(out).not.toContain(prefixOf(t))
  })

  it('the hot.md commit subject, conclusion and open questions', async () => {
    const t = ghToken()
    const { hot } = await digestSession(
      { lastText: 'p'.repeat(280) + ' ' + t + '. Should I ' + 'q'.repeat(150) + ' ' + t + '?' },
      {},
      { repoSubject: 's'.repeat(180) + ' ' + t }
    )
    expect(hot).toContain('## Last session')
    expect(hot).toContain('## Branch')
    expect(hot).not.toContain(prefixOf(t))
  })
})

describe('delta 1 · D-3: a private-key block split across text blocks of one message', () => {
  const pem = fixture('private-key-block')
  const cut = pem.indexOf('\n', pem.indexOf('\n') + 1) // after the BEGIN line and one body line
  const first = `Here is the key:\n${pem.slice(0, cut)}`
  const second = `${pem.slice(cut + 1)}\nThat was all.`
  const bodyLines = pem.split('\n').slice(1, -1)
  const line = (text: string): string =>
    JSON.stringify({
      type: 'assistant',
      message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text }] }
    })

  it('the scan masks both halves, and the text after the END line stays', () => {
    const f = scanTranscriptLines([line(first), line(second)])
    for (const body of bodyLines) {
      expect(f.lastAssistantText).not.toContain(body)
      expect(f.lastAssistantTail).not.toContain(body)
    }
    expect(f.lastAssistantTail).not.toContain('PRIVATE KEY')
    expect(f.lastAssistantTail).toContain('[redacted:private-key-block]')
    expect(f.lastAssistantTail).toContain('That was all.')
    // Incremental: the scan resumed between the two halves gives the same facts.
    expect(scanTranscriptLines([line(second)], scanTranscriptLines([line(first)]))).toEqual(f)
  })

  it('a block still open after three parts masks the middle part whole', () => {
    const mid = bodyLines[1]
    const f = scanTranscriptLines([
      line(first),
      line(mid),
      line(`${pem.split('\n').slice(-1)[0]}\nend.`)
    ])
    expect(f.lastAssistantTail).not.toContain(mid)
    expect(f.lastAssistantTail).toContain('end.')
  })

  it('an END line that ends its part closes the block: the next part is kept', () => {
    const endLine = pem.split('\n').slice(-1)[0]
    const f = scanTranscriptLines([
      line(first),
      line(bodyLines.slice(1).join('\n') + '\n' + endLine),
      line('Is the third part kept?')
    ])
    expect(f.lastAssistantTail).toContain('Is the third part kept?')
    expect(f.openQuestions).toContain('Is the third part kept?')
    expect(f.openKeyBlock).toBeUndefined()
  })

  it('a new message closes an open block: its text is kept', () => {
    const f = scanTranscriptLines([
      line(first),
      JSON.stringify({
        type: 'assistant',
        message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'fresh start' }] }
      })
    ])
    expect(f.lastAssistantText).toBe('fresh start')
  })

  it('through the engine: the page and the persisted state hold neither half', async () => {
    const { page, state, refusals } = await digestSession({ lastTexts: [first, second] })
    expect(refusals).toEqual([])
    expect(page).toContain('[redacted:private-key-block]')
    expect(page).toContain('That was all.')
    expect(state).not.toBe('')
    for (const body of bodyLines) {
      expect(page).not.toContain(body)
      expect(state).not.toContain(body)
    }
    expect(page).not.toContain('PRIVATE KEY')
    expect(state).not.toContain('PRIVATE KEY')
  })
})

describe('delta 1 · D-5: a secret in the branch name', () => {
  const branch = `fix/${ghToken()}`

  it('is redacted where the digest and hot.md print it, and the digest is written', async () => {
    const { page, hot, refusals } = await digestSession({}, {}, { branch })
    expect(refusals).toEqual([])
    expect(page).not.toBe('')
    expect(page).toContain('branch `fix/[redacted:github-token]`')
    expect(page).not.toContain(ghToken())
    expect(hot).not.toBe('')
    expect(hot).toContain('[redacted:github-token]')
    expect(hot).not.toContain(ghToken())
    expect(await readTree(memoryDirFor(folder))).not.toContain(ghToken())
  })

  it('keys hot.md the same way twice: a second session on that branch replaces the snapshot', async () => {
    await digestSession({ lastText: 'First pass.' }, {}, { branch })
    const second = '5ec2e7a2-0000-4000-8000-000000000000'
    const { hot, refusals } = await digestSession(
      { lastText: 'Second pass.' },
      {},
      { branch, sid: second }
    )
    expect(refusals).toEqual([])
    expect(hot).toContain('Second pass')
    expect(hot).not.toContain('First pass')
  })
})

/** Every file under `dir`, concatenated. */
async function readTree(dir: string): Promise<string> {
  if (!existsSync(dir)) return ''
  let out = ''
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    out += e.isDirectory() ? await readTree(p) : await fs.readFile(p, 'utf8')
  }
  return out
}

describe('no listed shape survives any copy (memory capture gaps S-1)', () => {
  /** Whether half of the value, from either end, is in `text`. */
  const holds = (out: string, secret: string): boolean => {
    // A marker's kind is Harnu's own word: `url-password` holds the end of a made-up value.
    const text = out.replace(/\[redacted(?::[a-z-]+)?\]/g, '[x]')
    const half = Math.ceil(secret.length / 2)
    return text.includes(secret.slice(0, half)) || text.includes(secret.slice(-half))
  }

  /** The branch Harnu reads off the folder's own git: only a text git takes as a name. */
  const refName = (text: string): string =>
    /^[^\s~^:?*[\\]+$/.test(text) && !text.includes('..') && !text.includes('//')
      ? `fix/${text}`
      : 'fix/rotate'

  /** The mission, the card and the decision the handoff copies from, each holding `text`. */
  async function writeSources(text: string, branch: string): Promise<void> {
    const memoryDir = memoryDirFor(folder)
    await fs.mkdir(join(memoryDir, 'roadmap'), { recursive: true })
    await fs.writeFile(
      join(memoryDir, 'roadmap', 'PROJ-231.md'),
      `---\nid: PROJ-231\ntitle: ${text.split('\n')[0]}\nstatus: in-progress\nexecutedIn: ${branch}\n---\n\n- [ ] ${text.split('\n')[0]}\n`
    )
    await fs.writeFile(
      join(memoryDir, 'roadmap', 'PROJ-232.md'),
      `---\nid: PROJ-232\ntitle: ${text.split('\n')[0]}\nstatus: in-progress\nexecutedIn: fix/other\n---\n\nbody\n`
    )
    await appendMemoryEntry({
      memoryDir,
      page: 'decisions',
      entry: `Rotate ${text.split('\n')[0]}`,
      author: 'operator',
      sessionId: SID,
      now: NOW
    })
    // A write that holds a fixed format is refused: a page typed by hand is not.
    await fs.appendFile(
      join(memoryDir, 'decisions.md'),
      `\n## 2026-12-01\n\nKeep ${text.split('\n')[0]}\n\n> entry: e-1a2b3c4d · valid_from=2026-12-01\n> provenance: author=operator · at=2026-12-01\n`
    )
    await createMissionRecord(
      folder,
      {
        schemaVersion: 4,
        id: 'mnt-0a1b2c3d',
        title: text,
        doneWhen: text,
        status: 'open',
        milestones: [],
        steps: [
          {
            id: 'stp-1',
            title: text,
            acs: [{ id: 'ac-1', text, by: 'operator' }],
            links: [],
            blockers: [{ id: 'blk-1', reason: text, ask: text, owner: 'operator' }]
          }
        ],
        sessions: [{ id: SID, role: 'leads', from: '2026-12-01T09:00:00Z', to: null }],
        links: [],
        blockers: []
      },
      `### 2026-12-01T10:00:00Z · surprise · stp-1\n${text.split('\n')[0]}\n`,
      'capture'
    )
  }

  /** Every index file the typed prompt made, as one string. */
  async function indexed(text: string): Promise<string> {
    const dir = join(userData.dir, 'prompt-index')
    const transcriptPath = join(tmp, 'typed.jsonl')
    await fs.writeFile(
      transcriptPath,
      JSON.stringify({
        type: 'user',
        uuid: 'u-1',
        timestamp: '2026-12-01T10:00:00.000Z',
        message: { role: 'user', content: `rotate this: ${text}` },
        origin: { kind: 'human' }
      }) + '\n'
    )
    const index = createPromptIndex({
      dir: () => dir,
      sessions: async () => [{ sessionId: SID, transcriptPath, folder }],
      refusal: async () => null,
      switchStamp: () => 0,
      now: () => NOW
    })
    await index.refresh(folder)
    const answer = await index.search(folder, 'rotate this', { build: false })
    index.close()
    await index.settled()
    const names = await fs.readdir(dir)
    const files = await Promise.all(names.map((n) => fs.readFile(join(dir, n), 'utf8')))
    expect(files.join(''), 'the prompt was indexed').toContain('rotate this')
    return files.join('') + JSON.stringify(answer)
  }

  /** The block a session boots with, from a page typed by hand. */
  function injected(text: string): string {
    const branch = refName(text)
    const hot = [
      '---',
      'kind: handoff',
      'schema: 1',
      'generated: 2026-12-01T10:00:00Z',
      `session: ${SID}`,
      `branch: ${branch}`,
      'locale: en',
      '---',
      '',
      `# Handoff\n\n${text}`,
      ''
    ].join('\n')
    return renderBootBlock({
      hot,
      sessionId: SID,
      source: 'startup',
      cwd: folder,
      branch: `${branch}-now`,
      newer: { branch, generated: '2026-12-01T11:00:00Z' },
      session: { id: SID, branch, at: '2026-12-01T11:30:00Z' },
      prompts: { head: [text], tail: [text], whole: false }
    } as Parameters<typeof renderBootBlock>[0])
  }

  /** What the consolidation call reads. */
  function staged(text: string): string {
    const entry = (type: 'user' | 'assistant', content: unknown): TranscriptEntry =>
      ({
        type,
        uuid: `u-${type}`,
        origin: { kind: 'human' },
        message: { role: type, content }
      }) as unknown as TranscriptEntry
    return buildTickInput({
      repo: text,
      sessionId: SID,
      digestPage: `sessions/2026-12-01-${SID.slice(0, 8)}`,
      date: '2026-12-01',
      digestText: `# ${text}\n\n_Session \`5ec2e7a1\` · ended_\n\n## Left off\n\n> ${text}\n\n## Last message\n\n> ${text}`,
      transcript: [
        entry('user', `please use ${text}`),
        entry('assistant', [{ type: 'text', text: `I used ${text}` }]),
        entry('user', [{ type: 'tool_result', tool_use_id: 't1', content: `out: ${text}` }]),
        // The tool cut falls inside the value: a cut before the mask would keep its first half.
        entry('user', [
          {
            type: 'tool_result',
            tool_use_id: 't2',
            content: `${'n '.repeat(1_000 - Math.ceil(text.length / 4))}${text}`
          }
        ])
      ],
      signals: {
        stopFailure: false,
        noCommits: false,
        unmetCriteria: false,
        repeatDispatch: false
      },
      candidates: [{ id: 'e-1a2b3c4d', title: text, watches: [], validFrom: '2026-12-01' } as never]
    }).text
  }

  it('no listed shape survives any write', async () => {
    const left: string[] = []
    let n = 0
    for (const [name, text, secret] of SHAPES) {
      folder = join(tmp, `proj-${++n}`)
      await fs.mkdir(folder, { recursive: true })
      userData.dir = join(tmp, `userData-${n}`)
      const sid = `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
      const branch = refName(text)
      const first = text.split('\n')[0]
      const run = (...args: string[]): Buffer => execFileSync('git', ['-C', folder, ...args])
      run('init', '-q', '-b', branch)
      run('config', 'user.email', 'dev@example.test')
      run('config', 'user.name', 'Dev')
      run('config', 'commit.gpgsign', 'false')
      run('commit', '-q', '--allow-empty', '-m', text)
      if (!first.includes('/') && Buffer.byteLength(first) < 200)
        await fs.writeFile(join(folder, `${first}.txt`), 'x\n')
      await writeSources(text, branch)
      const outputs: [string, string][] = []
      // One session says the shape everywhere it can; the other only where a title does not
      // come first, so that no earlier field hides what a later one copies.
      const everywhere = await digestSession(
        {
          title: text,
          question: `Is this right: ${text}`,
          answer: `Use ${text}`,
          lastText: `${text}\n\nShould I keep ${text.split('\n')[0]}?`,
          awaySummary: `Goal: rotate. Next: ${text}`,
          lastPrompt: `call it with ${text}`
        },
        { subject: text, file: `config/${first}.txt` },
        { sid, branch: text }
      )
      const lastPromptOnly = await digestSession(
        { awaySummary: '', lastPrompt: `call it with ${text}` },
        {},
        { sid: `f${sid.slice(1)}`, branch: text }
      )
      for (const [k, v] of Object.entries(everywhere))
        outputs.push([`digest ${k}`, Array.isArray(v) ? v.join('\n') : v])
      for (const [k, v] of Object.entries(lastPromptOnly))
        outputs.push([`second digest ${k}`, Array.isArray(v) ? v.join('\n') : v])
      expect(everywhere.page, name).not.toBe('')
      expect(everywhere.hot, name).not.toBe('')

      const stamped = `sessions/2026-12-01-${sid.slice(0, 8)}-late`
      await writeDigest(folder, stamped, '# Late\n\nbody', sid, { at: NOW, branch: text })
      outputs.push([
        'stamped page',
        await fs.readFile(join(memoryDirFor(folder), `${stamped}.md`), 'utf8')
      ])
      outputs.push(['prompt index', await indexed(text)])
      outputs.push(['injected block', injected(text)])
      outputs.push(['consolidation input', staged(text)])
      outputs.push([
        'weekly rollup',
        renderRollup(
          '2026-W49',
          [
            {
              file: stamped,
              date: '2026-12-01',
              sessionShort: sid.slice(0, 8),
              title: text,
              branch: text
            } as Parameters<typeof renderRollup>[1][number]
          ],
          '2026-12-01'
        )
      ])

      for (const [where, out] of outputs) if (holds(out, secret)) left.push(`${name} · ${where}`)
    }
    expect(left).toEqual([])
  }, 300_000)

  // NG-1 leaves such a page as it is on disk; what the handoff copies out of it is masked.
  it('a digest page written before the mask is quoted masked', () => {
    for (const [name, text, secret] of SHAPES) {
      if (text.includes('\n')) continue
      const page = [
        '# Old session',
        '',
        `_Session \`5ec2e7a1\` · ended · auto-digest · evidence: commits_`,
        '',
        '## Open questions',
        '',
        `- Keep ${text}?`,
        '',
        '## Last message',
        '',
        `> ${text}`,
        ''
      ].join('\n')
      const quote = lastSessionFromDigest(page, 'sessions/2026-12-01-5ec2e7a1')!
      expect(holds(quote.conclusion, secret), name).toBe(false)
      expect(holds(quote.questions.join('\n'), secret), name).toBe(false)
    }
  })
})

// The write lint and the mask give one answer: a page the mask made is never refused.
describe('a line that only reads a secret costs no page (memory capture gaps S-1)', () => {
  const line = `apiKey = process.env.API_KEY`
  const cases: [string, SecretTranscriptFields, GitFields][] = [
    ['the last message', { lastText: `Done. config.ts now reads ${line} at start.` }, {}],
    ['an answer', { answer: `Use ${line}` }, {}],
    ['the recap', { awaySummary: `Goal: read the key. Set ${line}.` }, {}],
    ['the title', { title: `Set ${line}` }, {}],
    ['the last prompt', { awaySummary: '', lastPrompt: `write ${line} in config` }, {}],
    ['a commit subject', {}, { subject: `feat: ${line}` }]
  ]
  it.each(cases)('in %s', async (_label, fields, git) => {
    const { page, hot, refusals } = await digestSession(fields, git, {
      repoSubject: git.subject ?? 'fix: the login'
    })
    expect(refusals).toEqual([])
    expect(page).not.toBe('')
    expect(hot).not.toBe('')
  })
})

describe('a hot.md row that quotes code reading a secret', () => {
  it('keeps the next action of a card', async () => {
    const run = (...args: string[]): Buffer => execFileSync('git', ['-C', folder, ...args])
    run('init', '-q', '-b', 'fix/rotate')
    run('config', 'user.email', 'dev@example.test')
    run('config', 'user.name', 'Dev')
    run('config', 'commit.gpgsign', 'false')
    run('commit', '-q', '--allow-empty', '-m', 'fix: rotate')
    const memoryDir = memoryDirFor(folder)
    await fs.mkdir(join(memoryDir, 'roadmap'), { recursive: true })
    await fs.writeFile(
      join(memoryDir, 'roadmap', 'PROJ-231.md'),
      '---\nid: PROJ-231\ntitle: Rotate the key\nstatus: in-progress\nexecutedIn: fix/rotate\n---\n\n- [ ] Set apiKey = process.env.API_KEY in config.ts\n'
    )
    const write = createHandoffWriter({
      now: () => NOW,
      locale: () => 'en',
      prs: async () => null,
      log: () => {}
    })
    await write(folder, SID)
    const hot = await fs.readFile(join(memoryDir, 'hot.md'), 'utf8')
    expect(hot).toContain('Set apiKey = process.env.API_KEY')
  })
})
