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
import {
  SECRET_COMMIT_MS,
  secretTranscriptLines,
  type SecretTranscriptFields
} from './helpers/secret-transcript'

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
    expect(hot).not.toContain('**Parallel:**')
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
