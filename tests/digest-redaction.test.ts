import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, promises as fs } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import * as os from 'node:os'
import { join } from 'node:path'
import { createDigestEngine } from '../src/main/mcp/digest-engine'
import { readTranscriptFacts, readTranscriptTruth } from '../src/main/mcp/digest-io'
import { memoryDirFor } from '../src/main/mcp/memory-core'
import { appendMemoryEntry } from '../src/main/mcp/memory-store'
import { mergeHot, renderDigest, type GitEvidence } from '../src/main/mcp/digest-core'
import {
  emptyFacts,
  scanTranscriptLines,
  ITEM_MAX,
  LAST_TEXT_MAX
} from '../src/main/mcp/digest-transcript'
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
  tmp = await mkdtemp(join(os.tmpdir(), 'digest-redact-'))
  folder = join(tmp, 'proj')
  await fs.mkdir(folder, { recursive: true })
})

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true })
})

interface GitFields {
  subject?: string
  file?: string
}

/** Runs the real engine over a transcript on disk, writing through the real memory store. */
async function digestSession(
  fields: SecretTranscriptFields,
  git: GitFields = {}
): Promise<{ page: string; hot: string; refusals: string[] }> {
  const transcriptPath = join(tmp, `${SID}.jsonl`)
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
  const memoryDir = memoryDirFor(folder)
  const engine = createDigestEngine({
    resolveSession: async () => ({ transcriptPath, folder, branch: 'main' }),
    readFacts: readTranscriptFacts,
    readTruth: readTranscriptTruth,
    gatherGit: async () => evidence,
    writeDigest: async (_f, page, entry, sessionId) => {
      const res = await appendMemoryEntry({
        memoryDir,
        page,
        entry,
        author: 'agent',
        branch: 'main',
        sessionId,
        now: NOW
      })
      if (!res.ok) refusals.push(`${res.error}: ${res.detail}`)
      return res
    },
    writeHot: async (_f, sessionId, branch, _title, hot) => {
      const res = await appendMemoryEntry({
        memoryDir,
        page: 'hot',
        entry: hot,
        author: 'agent',
        ...(branch ? { branch } : {}),
        sessionId,
        now: NOW
      })
      if (!res.ok) refusals.push(`${res.error}: ${res.detail}`)
    },
    readHot: async () => {
      const p = join(memoryDir, 'hot.md')
      return existsSync(p) ? fs.readFile(p, 'utf8') : null
    },
    memoryCheckout: async (f) => f,
    now: () => NOW,
    setTimer: () => undefined,
    clearTimer: () => undefined
  })
  await engine.digestNow(SID, 'ended')
  engine.close()
  const sessions = join(memoryDir, 'sessions')
  const names = existsSync(sessions) ? await fs.readdir(sessions) : []
  const name = names.find((n) => n.endsWith(`-${SID.slice(0, 8)}.md`))
  const page = name ? await fs.readFile(join(sessions, name), 'utf8') : ''
  const hotPath = join(memoryDir, 'hot.md')
  const hot = existsSync(hotPath) ? await fs.readFile(hotPath, 'utf8') : ''
  return { page, hot, refusals }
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

  it('redacts in hot.md too, where the title and the open questions are quoted', async () => {
    const t = ghToken()
    const q = fixture('slack-token')
    const { hot } = await digestSession({ title: `Ship ${t}`, lastText: `Should I post ${q} now?` })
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
    expect(page).toContain('All done[31m red text here.')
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

  it('the hot.md title, commit subject, open questions and last prompt', () => {
    const t = ghToken()
    const base = {
      date: '2026-12-01',
      title: 'T'.repeat(180) + ' ' + t,
      branch: 'main',
      commits: [commit('s'.repeat(180) + ' ' + t)],
      digestPage: 'sessions/2026-12-01-abcdef12'
    }
    const withQuestions = mergeHot({
      current: null,
      currentKey: null,
      next: { ...base, openQuestions: ['q'.repeat(280) + ' ' + t + '?'] },
      nextKey: 'main'
    })
    expect(withQuestions).not.toContain(prefixOf(t))
    const withPrompt = mergeHot({
      current: null,
      currentKey: null,
      next: { ...base, lastPrompt: 'p'.repeat(480) + ' ' + t },
      nextKey: 'main'
    })
    expect(withPrompt).not.toContain(prefixOf(t))
    // The Parallel line of another branch cuts the title at 80.
    const parallel = mergeHot({
      current: withPrompt,
      currentKey: 'main',
      next: { ...base, title: 'P'.repeat(60) + ' ' + t },
      nextKey: 'feature'
    })
    expect(parallel).not.toContain(prefixOf(t))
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
