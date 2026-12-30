/**
 * The Antigravity listing on a large store (T545 E10, P1): one `stat` per conversation, asked for in
 * batches so the event loop gets a turn between them. `stat` is a stub here, so what is counted is
 * how much work the listing hands the loop at once, not how fast this machine's disk is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  asked: 0,
  hold: undefined as Promise<void> | undefined,
  /** The conversation folders the store holds. */
  folders: [] as string[],
  /** Folder → its time, when a test sets one. */
  times: new Map<string, number>(),
  /** Folders `stat` cannot read. */
  denied: new Set<string>(),
  statted: [] as string[]
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readdir: async (): Promise<string[]> => [...h.folders],
  stat: async (path: string): Promise<unknown> => {
    h.asked++
    const id = path.slice(-36)
    h.statted.push(id)
    await h.hold
    if (h.denied.has(id)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    const at = h.times.get(id)
    if (at !== undefined) return { isDirectory: () => true, mtimeMs: at }
    const n = Number(path.slice(-6))
    return { isDirectory: () => true, mtimeMs: Number.isFinite(n) ? n % 97 : 0 }
  }
}))

import {
  createConversationIndex,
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
/** `count` bound conversations, each with its folder in the store. */
const conversations = (count: number): OwnedConversation[] => {
  const owned = Array.from({ length: count }, (_, n) => conversation(n))
  h.folders = owned.map((c) => c.nativeId)
  return owned
}

afterEach(() => {
  h.asked = 0
  h.hold = undefined
  h.folders = []
  h.times.clear()
  h.denied.clear()
  h.statted.length = 0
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

    // At most one batch of 1,000. Smaller batches passed the 50 ms limit but
    // spent more than 250 ms of CPU at 10,000 conversations, on one pause after another.
    expect(askedAtFirstTurn).toBeGreaterThan(201)
    expect(askedAtFirstTurn).toBeLessThanOrEqual(1_000)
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

// The 30 s refresh: only the first listing looks at every conversation.
describe('a listing that remembers the last one', () => {
  const COUNT = 3_000
  /** Newest first: conversation 0 is the newest. */
  const aged = (): OwnedConversation[] => {
    const owned = conversations(COUNT).map((c) => ({ ...c, boundAt: 1 }))
    owned.forEach((c, n) => h.times.set(c.nativeId, 1_000_000 - n))
    return owned
  }
  const setup = async (
    owned: OwnedConversation[]
  ): Promise<() => ReturnType<typeof listAntigravitySessions>> => {
    const index = createConversationIndex()
    const list = (): ReturnType<typeof listAntigravitySessions> =>
      listAntigravitySessions('/brain', owned, { limit: COUNT + 1 }, 'linux', index)
    await list()
    h.statted.length = 0
    return list
  }

  it('looks again at the newest 1,000 and about a tenth of the rest', async () => {
    const owned = aged()
    const list = await setup(owned)
    const { sessions } = await list()
    expect(sessions).toHaveLength(COUNT)
    const asked = new Set(h.statted)
    expect(owned.slice(0, 1_000).every((c) => asked.has(c.nativeId))).toBe(true)
    expect(asked.size).toBeGreaterThan(1_000)
    expect(asked.size).toBeLessThanOrEqual(1_300)
  })

  it('looks at every conversation within ten refreshes, and shows its new time', async () => {
    const owned = aged()
    const list = await setup(owned)
    const oldest = owned[COUNT - 1].nativeId
    h.times.set(oldest, 2_000_000)
    let last = await list()
    for (let n = 1; n < 10; n++) last = await list()
    expect(new Set(h.statted).size).toBe(COUNT)
    expect(last.sessions[0]).toMatchObject({ nativeId: oldest, modifiedAt: 2_000_000 })
  })

  it('sees at once a folder that appeared or went, and an old conversation bound again', async () => {
    const owned = aged()
    const born = conversation(COUNT + 1)
    owned.push(born)
    const list = await setup(owned)
    expect((await list()).sessions.find((s) => s.nativeId === born.nativeId)?.resumable).toBe(false)

    const gone = owned[2_500].nativeId
    const again = owned[2_900]
    owned[2_900] = { ...again, boundAt: 3_000_000 }
    h.times.set(again.nativeId, 3_000_001)
    h.folders = [...h.folders.filter((id) => id !== gone), born.nativeId]
    const { sessions } = await list()
    const row = (id: string): unknown => sessions.find((s) => s.nativeId === id)
    expect(row(born.nativeId)).toMatchObject({ resumable: true })
    expect(row(gone)).toMatchObject({ resumable: false, modifiedAt: 1 })
    expect(row(again.nativeId)).toMatchObject({ resumable: true, modifiedAt: 3_000_001 })
  })

  it('looks again next time at a folder it could not read', async () => {
    const owned = aged()
    const id = owned[2_999].nativeId
    h.denied.add(id)
    const list = await setup(owned)
    h.denied.clear()
    const { sessions } = await list()
    expect(sessions.find((s) => s.nativeId === id)?.resumable).toBe(true)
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
    h.folders.push(born.nativeId)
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
