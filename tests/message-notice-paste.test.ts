/**
 * T545 D7 (review of #563): a `[harnu-message]` notice is pasted only into a quiet, empty composer of a
 * session that is idle when the bytes are written. Never because a cap ran out, never on top of a draft.
 */
import { describe, expect, it } from 'vitest'
import {
  OPERATOR_QUIET_CAP_MS,
  createOperatorInputTracker,
  pasteNoticeWhenSafe,
  type NoticePasteDeps
} from '../src/renderer/src/lib/operator-input'
import { createNoticeGuard } from '../src/main/message-notice-guard'

describe('the draft estimate', () => {
  const t = (): ReturnType<typeof createOperatorInputTracker> => createOperatorInputTracker(() => 0)

  it('typed text is a draft; Enter submits it', () => {
    const tr = t()
    tr.note('p', 'fix the')
    expect(tr.hasDraft('p')).toBe(true)
    tr.note('p', '\r')
    expect(tr.hasDraft('p')).toBe(false)
  })

  it('erasing every character leaves no draft', () => {
    const tr = t()
    tr.note('p', 'ab')
    tr.note('p', '\x7f')
    expect(tr.hasDraft('p')).toBe(true)
    tr.note('p', '\x7f\x7f')
    expect(tr.hasDraft('p')).toBe(false)
  })

  it.each([
    ['Ctrl+C', '\x03'],
    ['Ctrl+U', '\x15']
  ])('%s clears the composer', (_n, key) => {
    const tr = t()
    tr.note('p', 'half a prompt')
    tr.note('p', key)
    expect(tr.hasDraft('p')).toBe(false)
  })

  it('arrow keys, a focus report and a mouse report are not text', () => {
    const tr = t()
    tr.note('p', '\x1b[A')
    tr.note('p', '\x1b[I')
    tr.note('p', '\x1b[<0;10;5M')
    expect(tr.hasDraft('p')).toBe(false)
  })

  it('an operator paste is a draft until submitted', () => {
    const tr = t()
    tr.note('p', '\x1b[200~pasted text\x1b[201~')
    expect(tr.hasDraft('p')).toBe(true)
  })

  it('a draft is per terminal, and forget drops it', () => {
    const tr = t()
    tr.note('p', 'x')
    expect(tr.hasDraft('q')).toBe(false)
    tr.forget('p')
    expect(tr.hasDraft('p')).toBe(false)
  })
})

/** A clock and timer queue driven by hand. */
function harness(opts: { write?: 'pasted' | 'busy' | 'gone' } = {}) {
  let now = 0
  const timers: Array<{ at: number; fn: () => void }> = []
  const tracker = createOperatorInputTracker(() => now)
  const writes: string[] = []
  const deps: NoticePasteDeps = {
    tracker,
    now: () => now,
    setTimer: (fn, ms) => void timers.push({ at: now + ms, fn }),
    write: async (_id, text) => {
      writes.push(text)
      return opts.write ?? 'pasted'
    }
  }
  const advance = async (ms: number): Promise<void> => {
    const end = now + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > end) break
      timers.shift()
      now = next.at
      next.fn()
      await Promise.resolve()
    }
    now = end
  }
  return {
    deps,
    tracker,
    writes,
    advance,
    type: (s: string) => tracker.note('p', s),
    set now(v: number) {
      now = v
    },
    get now() {
      return now
    }
  }
}

describe('pasteNoticeWhenSafe', () => {
  it('a quiet, empty composer gets the notice', async () => {
    const h = harness()
    expect(await pasteNoticeWhenSafe(h.deps, 'p', 'notice')).toBe('pasted')
    expect(h.writes).toEqual(['notice'])
  })

  it('a half-typed prompt and a 1.5 s pause: nothing is written, the notice waits', async () => {
    const h = harness()
    h.type('rename the')
    const p = pasteNoticeWhenSafe(h.deps, 'p', 'notice')
    await h.advance(1600)
    expect(await p).toBe('busy')
    expect(h.writes).toEqual([])
  })

  it('20 s of typing: the cap running out never pastes', async () => {
    const h = harness()
    h.type('a\x7f')
    const p = pasteNoticeWhenSafe(h.deps, 'p', 'notice')
    for (let t = 0; t <= OPERATOR_QUIET_CAP_MS + 2000; t += 500) {
      h.type('a\x7f') // typing, but nothing left in the composer
      await h.advance(500)
    }
    expect(await p).toBe('busy')
    expect(h.writes).toEqual([])
  })

  it('typing that ends with Enter, then quiet: written after the window', async () => {
    const h = harness()
    h.type('a prompt')
    h.type('\r')
    const p = pasteNoticeWhenSafe(h.deps, 'p', 'notice')
    await h.advance(1600)
    // Main re-checks the session's state at the write; here it answered it is still idle.
    expect(await p).toBe('pasted')
  })

  it("main's state check at the write wins: not idle any more is busy", async () => {
    const h = harness({ write: 'busy' })
    expect(await pasteNoticeWhenSafe(h.deps, 'p', 'notice')).toBe('busy')
  })

  it('a terminal that went away is gone', async () => {
    const h = harness({ write: 'gone' })
    expect(await pasteNoticeWhenSafe(h.deps, 'p', 'notice')).toBe('gone')
  })
})

describe('the main-side guard at the write', () => {
  function guard(state: string | undefined, pty: string | null = 'pty-1') {
    const writes: Array<{ ptyId: string; data: string }> = []
    const g = createNoticeGuard({
      stateOf: () => state as never,
      ptyIdFor: () => pty,
      write: (ptyId, data) => void writes.push({ ptyId, data })
    })
    return { g, writes }
  }

  it('an armed, idle session with the expected terminal is written to', () => {
    const { g, writes } = guard('idle')
    g.arm('key', 'copilot:abc')
    expect(g.write('key', 'pty-1', 'x')).toBe('written')
    expect(writes).toEqual([{ ptyId: 'pty-1', data: 'x' }])
  })

  // The review's case: idle when the message arrived, then the operator submitted and the agent
  // stopped at a permission prompt. Pasting now would answer that prompt.
  it.each(['working', 'needs-input', undefined])(
    'a session that is %s at the write gets nothing',
    (state) => {
      const { g, writes } = guard(state)
      g.arm('key', 'copilot:abc')
      expect(g.write('key', 'pty-1', 'x')).toBe('busy')
      expect(writes).toEqual([])
    }
  )

  it('an unarmed key, or another terminal, gets nothing', () => {
    const { g, writes } = guard('idle')
    expect(g.write('key', 'pty-1', 'x')).toBe('gone')
    g.arm('key', 'copilot:abc')
    expect(g.write('key', 'pty-2', 'x')).toBe('gone')
    g.disarm('key')
    expect(g.write('key', 'pty-1', 'x')).toBe('gone')
    expect(writes).toEqual([])
  })
})
