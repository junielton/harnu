import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  bodyHash,
  buildTickInput,
  simulateSweep,
  type LiveTarget,
  type RawProposal
} from '../../src/main/memory-runner/core'
import { parseReply } from '../../src/main/memory-runner/reply'
import type { TranscriptEntry } from '../../src/main/transcript-truth'

/**
 * Memory U3 S-3 — the reply of the closed call. It is text a model wrote after reading untrusted
 * transcripts: parsing it only reads, and every entry is then judged by the core, once.
 */

const staged = buildTickInput({
  repo: 'example-web',
  sessionId: '11111111-0000-4000-8000-000000000001',
  digestPage: 'sessions/2026-11-02-11111111',
  date: '2026-11-02',
  digestText: '# Store notes on disk\n\n## Evidence\n\nstore each note as a file',
  transcript: [
    {
      type: 'user',
      uuid: 'u-1',
      message: { role: 'user', content: 'One file per note, please.' }
    } as TranscriptEntry
  ],
  signals: {
    stopFailure: false,
    noCommits: false,
    unmetCriteria: false,
    repeatDispatch: false
  },
  candidates: []
})

const proposal = (n: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'decision',
  title: `Notes rule number ${n} of this store`,
  body: `The store follows rule ${n} when it writes a note.`,
  evidence: ['u1'],
  ...extra
})

/** What `claude -p --output-format json` prints. */
const envelope = (result: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result,
    total_cost_usd: 0.031,
    usage: {
      input_tokens: 10,
      cache_creation_input_tokens: 24_000,
      cache_read_input_tokens: 500,
      output_tokens: 700,
      service_tier: 'standard'
    },
    ...extra
  })

const replyOf = (proposals: unknown[]): string => envelope(JSON.stringify({ proposals }))

const parsed = (stdout: string): RawProposal[] => {
  const reply = parseReply(stdout)
  if (!reply.ok) throw new Error(reply.reason)
  return reply.proposals
}

describe('proposals are parsed, refused and never written', () => {
  it('returns the proposals of the object inside the result, with tokens and cost', () => {
    const reply = parseReply(
      replyOf([proposal(1, { watches: ['src/notes/store.ts'], supersedes: 'e-0f0f0f0f' })])
    )
    expect(reply).toEqual({
      ok: true,
      tokens: 25_210,
      costUsd: 0.031,
      proposals: [{ ...proposal(1), watches: ['src/notes/store.ts'], supersedes: 'e-0f0f0f0f' }]
    })
  })

  it('keeps only the fields a proposal has, so nothing the model says about itself survives', () => {
    const [only] = parsed(
      replyOf([proposal(1, { taint: null, decision: 'auto', author: 'human' })])
    )
    expect(Object.keys(only).sort()).toEqual(['body', 'evidence', 'kind', 'title'])
  })

  it('reads the object through a code fence or a sentence around it', () => {
    const object = JSON.stringify({ proposals: [proposal(1)] })
    for (const text of [`\`\`\`json\n${object}\n\`\`\``, `Here is the reply.\n${object}\n`]) {
      expect(parsed(envelope(text))).toHaveLength(1)
    }
    expect(parsed(replyOf([]))).toEqual([])
  })

  it('fails the tick on an error result or one that does not parse, and still says what it cost', () => {
    const failed = [
      envelope('Credit balance is too low', { is_error: true }),
      envelope(JSON.stringify({ proposals: [proposal(1)] }), { is_error: true }),
      envelope('No JSON here.'),
      envelope('{"proposals": [}'),
      envelope('{"pages": []}'),
      envelope('{"proposals": "all of them"}'),
      envelope(null)
    ]
    for (const stdout of failed) {
      expect(parseReply(stdout)).toMatchObject({ ok: false, tokens: 25_210, costUsd: 0.031 })
    }
    for (const stdout of ['', 'not json', '[]', 'null']) {
      expect(parseReply(stdout)).toMatchObject({ ok: false, tokens: 0, costUsd: 0 })
    }
  })

  it('refuses an invalid entry, a duplicate and every entry past the eighth, once each', () => {
    const twin = proposal(1)
    const live: LiveTarget = {
      id: 'e-aaaaaaaa',
      page: 'pages/decision-notes-rule-number-3-of-this-store',
      kind: 'decision',
      title: String(proposal(3).title),
      watches: [],
      author: 'worker',
      validFrom: '2026-10-01',
      bodyHash: bodyHash(String(proposal(3).body))
    }
    const raw = parsed(
      replyOf([
        twin,
        twin,
        proposal(3),
        proposal(4, { kind: 'hot' }),
        proposal(5, { evidence: ['u9'] }),
        'a string, not a proposal',
        proposal(7),
        proposal(8),
        proposal(9),
        proposal(10)
      ])
    )
    const outcomes = simulateSweep([{ staged, raw }], [live], { approvalOn: false })
    expect(outcomes.map((o) => o.reason)).toEqual([
      'clean',
      'DUPLICATE',
      'DUPLICATE',
      'BAD_KIND',
      'UNKNOWN_SPAN',
      'BAD_KIND',
      'clean',
      'clean',
      'PROPOSAL_LIMIT',
      'PROPOSAL_LIMIT'
    ])
  })

  it('refuses the second of two identical proposals also when the first one parks', () => {
    const raw = parsed(replyOf([proposal(1), proposal(1)]))
    const outcomes = simulateSweep([{ staged, raw }], [], { approvalOn: true })
    expect(outcomes.map((o) => [o.result, o.reason])).toEqual([
      ['park', 'approval-on'],
      ['refuse', 'DUPLICATE']
    ])
  })

  it('only reads: the parser imports no value, so it can neither write a file nor call again', () => {
    const source = readFileSync(
      path.join(__dirname, '../../src/main/memory-runner/reply.ts'),
      'utf8'
    )
    expect(
      source.split('\n').filter((l) => /^import (?!type )|\brequire\(|\bimport\(/.test(l))
    ).toEqual([])
  })
})
