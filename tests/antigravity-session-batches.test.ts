/**
 * The Antigravity listing on a large store (T545 E10, P1): one `stat` per conversation, asked for in
 * batches so the event loop gets a turn between them. `stat` is a stub here, so what is counted is
 * how much work the listing hands the loop at once, not how fast this machine's disk is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ asked: 0, hold: undefined as Promise<void> | undefined }))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  stat: async (path: string): Promise<unknown> => {
    h.asked++
    await h.hold
    const n = Number(path.slice(-6))
    return { isDirectory: () => true, mtimeMs: Number.isFinite(n) ? n % 97 : 0 }
  }
}))

import {
  listAntigravitySessions,
  type OwnedConversation
} from '../src/main/providers/antigravity/session-store'
import { refreshAdapterSessions, startAdapterSessionSource } from '../src/main/adapter-sessions'
import { ANTIGRAVITY_MANIFEST_DEFAULTS } from '../src/main/providers/antigravity/adapter'

/** Valid ids, so every one is asked about. */
const conversation = (n: number): OwnedConversation => ({
  nativeId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  cwd: '/work/example-web',
  boundAt: n
})
const conversations = (count: number): OwnedConversation[] =>
  Array.from({ length: count }, (_, n) => conversation(n))

afterEach(() => {
  h.asked = 0
  h.hold = undefined
})

describe('the Antigravity listing on a large store', () => {
  it('gives the event loop a turn before it has asked about more than one batch', async () => {
    let askedAtFirstTurn = -1
    const turn = new Promise<void>((resolve) =>
      setTimeout(() => {
        askedAtFirstTurn = h.asked
        resolve()
      }, 0)
    )

    await listAntigravitySessions('/brain', conversations(3_000), {})
    await turn

    // The store itself, then at most one batch of 1,000. Smaller batches passed the 50 ms limit but
    // spent more than 250 ms of CPU at 10,000 conversations, on one pause after another.
    expect(askedAtFirstTurn).toBeGreaterThan(201)
    expect(askedAtFirstTurn).toBeLessThanOrEqual(1_001)
  })

  it('still lists every conversation, newest first then by id', async () => {
    const owned = conversations(2_500) // more than one batch

    const { sessions } = await listAntigravitySessions('/brain', owned, { limit: owned.length })

    const expected = owned
      .map((c, n) => ({ id: c.nativeId, at: n % 97 }))
      .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    expect(sessions.map((s) => s.nativeId)).toEqual(expected.map((e) => e.id))
  })
})

// A refresh takes several turns of the loop, so what changes meanwhile has to come out right.
describe('a refresh of the Antigravity list while the fleet changes', () => {
  it('runs one at a time, swaps whole lists, loses no new conversation and revives no dropped one', async () => {
    const ledger = conversations(450)
    const gone = ledger[3].nativeId
    const born = conversation(900)
    const applied: string[][] = []
    let listing = 0
    let overlapped = false
    let release!: () => void
    h.hold = new Promise<void>((resolve) => (release = resolve))
    const stop = startAdapterSessionSource(
      {
        providers: () => ['antigravity'],
        manifest: async () => ANTIGRAVITY_MANIFEST_DEFAULTS,
        list: async (_p, req) => {
          overlapped ||= ++listing > 1
          const page = await listAntigravitySessions('/brain', [...ledger], req)
          listing--
          return page
        },
        liveNativeIds: () => new Set(ledger.map((c) => c.nativeId)),
        apply: (_p, rows) => applied.push(rows.map((r) => r.sessionId))
      },
      60_000
    )
    // In the middle of the first pass: one conversation is bound, one dropped, a refresh asked for.
    await vi.waitFor(() => expect(h.asked).toBeGreaterThan(0), { interval: 1 })
    expect(applied).toEqual([])
    ledger.push(born)
    ledger.splice(3, 1)
    const followUp = refreshAdapterSessions('antigravity')
    release()
    await followUp
    stop()

    expect(overlapped).toBe(false)
    expect(applied).toHaveLength(2)
    expect(applied[0]).toHaveLength(449)
    expect(applied[0]).not.toContain(gone)
    expect(applied[1]).toHaveLength(450)
    expect(applied[1]).toContain(born.nativeId)
    expect(applied[1]).not.toContain(gone)
  })
})
