/**
 * Memory U3 S-3 — the reply of the closed call, pure. The CLI prints one JSON result
 * (`--output-format json`) and the model's answer is a JSON object inside its `result`.
 *
 * Parsing only reads. It keeps the fields a proposal has and judges none of them: the core does.
 */

import type { RawProposal } from './core'

export type ParsedReply =
  | { ok: true; proposals: RawProposal[]; tokens: number; costUsd: number }
  | { ok: false; reason: string; tokens: number; costUsd: number }

const FIELDS = ['kind', 'title', 'body', 'evidence', 'watches', 'supersedes'] as const

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

const count = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0)

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Input, output, cache write and cache read: what a tick is charged. */
function tokensOf(usage: unknown): number {
  if (!isObj(usage)) return 0
  return (
    count(usage.input_tokens) +
    count(usage.output_tokens) +
    count(usage.cache_creation_input_tokens) +
    count(usage.cache_read_input_tokens)
  )
}

/** The fields of one entry. What the model wrote there is still unchecked. */
function pick(entry: unknown): RawProposal {
  const out: Obj = {}
  if (isObj(entry)) {
    for (const field of FIELDS) if (Object.hasOwn(entry, field)) out[field] = entry[field]
  }
  return out as unknown as RawProposal
}

/**
 * The proposals of one run, with what it cost. A run that reports an error, or whose answer is not
 * the object asked for, fails; its tokens are still returned, since they were spent.
 */
export function parseReply(stdout: string): ParsedReply {
  const read = json(stdout)
  const envelope = isObj(read) ? read : {}
  const spent = { tokens: tokensOf(envelope.usage), costUsd: count(envelope.total_cost_usd) }
  const fail = (reason: string): ParsedReply => ({ ok: false, reason, ...spent })

  if (!isObj(read)) return fail('the CLI output is not a JSON result')
  if (read.is_error === true) return fail('the CLI reported an error')
  if (typeof read.result !== 'string') return fail('the CLI result holds no text')

  // A code fence or a sentence around the object is let through; the object itself must parse.
  const start = read.result.indexOf('{')
  const end = read.result.lastIndexOf('}')
  const body = start === -1 || end < start ? undefined : json(read.result.slice(start, end + 1))
  if (!isObj(body) || !Array.isArray(body.proposals)) {
    return fail('the reply is not the object asked for')
  }
  return { ok: true, proposals: body.proposals.map(pick), ...spent }
}
