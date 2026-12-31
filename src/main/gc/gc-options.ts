// Parsing of the untrusted `gc:clean` options (T441 delta 1). The renderer is not trusted to
// send well-formed facts; a malformed entry is dropped, which makes that id fail closed with
// `missing-expected` instead of being compared against something invented.

import type { BotRef } from './gc-bot-facts'
import type { GcCleanOptions, GcExpected, GcPrep } from './gc-wire'

function botRefs(raw: unknown): BotRef[] | null {
  if (!Array.isArray(raw)) return null
  const refs = raw.map((x) => (x ?? {}) as Partial<BotRef>)
  return refs.every((x) => typeof x.id === 'string' && typeof x.notes === 'boolean')
    ? refs.map((x) => ({ id: x.id!, notes: x.notes! }))
    : null
}

/** Narrows an untrusted `expected` entry; anything malformed is dropped, which refuses that id. */
function parseExpected(raw: unknown): GcExpected | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  const strings = (v: unknown): string[] | null =>
    Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
  const bucket = e.bucket
  const stackIds = strings(e.stackIds)
  const ownedVolumes = strings(e.ownedVolumes)
  if (
    (bucket !== 'ready' &&
      bucket !== 'review' &&
      bucket !== 'in-use' &&
      bucket !== 'orphan-volume' &&
      bucket !== 'orphan-transcripts' &&
      bucket !== 'stack-leftover') ||
    !stackIds ||
    !ownedVolumes ||
    !(e.reasonCode === null || typeof e.reasonCode === 'string') ||
    !(e.headSha === null || typeof e.headSha === 'string') ||
    !(e.bytes === null || typeof e.bytes === 'number') ||
    !(e.path === null || typeof e.path === 'string')
  ) {
    return null
  }
  if (!(e.proof === undefined || e.proof === 'proven' || e.proof === 'not-found')) return null
  const networkIds = e.networkIds === undefined ? undefined : strings(e.networkIds)
  if (networkIds === null) return null
  const bots = e.bots === undefined ? undefined : botRefs(e.bots)
  if (bots === null || !(e.botsUnread === undefined || e.botsUnread === true)) return null
  const project = e.project === undefined || typeof e.project === 'string' || e.project === null
  if (!project) return null
  if (!(e.workStamp === undefined || e.workStamp === null || typeof e.workStamp === 'string')) {
    return null
  }
  return {
    bucket,
    reasonCode: e.reasonCode,
    headSha: e.headSha,
    stackIds,
    ownedVolumes,
    bytes: e.bytes,
    path: e.path,
    ...(e.workStamp !== undefined ? { workStamp: e.workStamp as string | null } : {}),
    ...(e.project !== undefined ? { project: e.project as string | null } : {}),
    ...(networkIds ? { networkIds } : {}),
    ...(bots ? { bots } : {}),
    ...(e.botsUnread === true ? { botsUnread: true } : {}),
    ...(e.proof !== undefined ? { proof: e.proof } : {})
  }
}

/** Narrows an untrusted guided prep; anything else is dropped, so that id gets no prep. */
function parsePrep(raw: unknown): GcPrep | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Record<string, unknown>
  if (p.kind === 'unlock' || p.kind === 'close-session') return { kind: p.kind }
  if (p.kind === 'stop-stack' || p.kind === 'leave-stack') {
    const ids = p.stackIds
    if (
      Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= 50 &&
      ids.every((x) => typeof x === 'string' && x.length > 0)
    ) {
      return { kind: p.kind, stackIds: ids as string[] }
    }
  }
  return null
}

/**
 * One prep, or a list of them for an item with stacked causes: at most one of each kind, never both stack
 * kinds, never more than three. Anything malformed drops the whole entry, so that id gets no prep.
 */
function parsePreps(raw: unknown): GcPrep | GcPrep[] | null {
  if (!Array.isArray(raw)) return parsePrep(raw)
  if (raw.length === 0 || raw.length > 3) return null
  const out: GcPrep[] = []
  for (const x of raw) {
    const p = parsePrep(x)
    if (!p) return null
    out.push(p)
  }
  const kinds = new Set(out.map((p) => p.kind))
  if (kinds.size !== out.length) return null
  if (kinds.has('stop-stack') && kinds.has('leave-stack')) return null
  return out
}

/**
 * `confirmed`, `expected` and `prepare` from an untrusted payload. There is deliberately no blanket
 * "confirm everything" flag: a stray `confirmDecide` or `confirmReview` is ignored, so it confirms nothing.
 */
export function parseOptions(raw: unknown): GcCleanOptions {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const confirmed = Array.isArray(r.confirmed)
    ? r.confirmed.filter((x): x is string => typeof x === 'string').slice(0, 500)
    : []
  const expected: Record<string, GcExpected> = {}
  if (r.expected && typeof r.expected === 'object' && !Array.isArray(r.expected)) {
    for (const [id, value] of Object.entries(r.expected as Record<string, unknown>)) {
      const parsed = parseExpected(value)
      if (parsed) expected[id] = parsed
    }
  }
  const deleteRemote = Array.isArray(r.deleteRemote)
    ? r.deleteRemote.filter((x): x is string => typeof x === 'string').slice(0, 500)
    : undefined
  const confirmedNotFound = Array.isArray(r.confirmedNotFound)
    ? r.confirmedNotFound.filter((x): x is string => typeof x === 'string').slice(0, 500)
    : undefined
  const confirmedUndigested = Array.isArray(r.confirmedUndigested)
    ? r.confirmedUndigested.filter((x): x is string => typeof x === 'string').slice(0, 500)
    : undefined
  const prepare: Record<string, GcPrep | GcPrep[]> = {}
  if (r.prepare && typeof r.prepare === 'object' && !Array.isArray(r.prepare)) {
    for (const [id, value] of Object.entries(r.prepare as Record<string, unknown>)) {
      const parsed = parsePreps(value)
      if (parsed) prepare[id] = parsed
    }
  }
  return {
    confirmed,
    expected,
    ...(deleteRemote ? { deleteRemote } : {}),
    ...(confirmedNotFound ? { confirmedNotFound } : {}),
    ...(confirmedUndigested ? { confirmedUndigested } : {}),
    ...(Object.keys(prepare).length > 0 ? { prepare } : {})
  }
}
