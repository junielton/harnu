/**
 * T545 D7 (review and re-review of #563): a `[harnu-message]` notice reaches a terminal only when the
 * operator has stopped typing there, the client's own screen shows an empty composer at an idle prompt,
 * and the hooks agree. It is submitted only while the composer holds exactly the notice. Never because
 * a cap ran out.
 */
import { describe, expect, it } from 'vitest'
import {
  OPERATOR_QUIET_CAP_MS,
  createOperatorInputTracker,
  pasteNoticeWhenSafe,
  type NoticePasteDeps
} from '../src/renderer/src/lib/operator-input'
import { createNoticeGuard, isPointerMotion } from '../src/main/message-notice-guard'
import type { ComposerState } from '../src/shared/agent-adapter'

/** A clock and timer queue driven by hand. */
function harness(opts: { write?: 'pasted' | 'busy' | 'gone' | 'stranded' } = {}) {
  let now = 0
  const timers: Array<{ at: number; fn: () => void }> = []
  const tracker = createOperatorInputTracker(() => now)
  const writes: string[] = []
  const deps: NoticePasteDeps = {
    tracker,
    now: () => now,
    setTimer: (fn, ms) => void timers.push({ at: now + ms, fn }),
    deliver: async (_id, text) => {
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
  return { deps, writes, advance, type: (s: string) => tracker.note('p', s) }
}

describe('pasteNoticeWhenSafe (the renderer waits for the operator, main decides)', () => {
  it('a quiet terminal hands the notice to main', async () => {
    const h = harness()
    expect(await pasteNoticeWhenSafe(h.deps, 'p', 'notice')).toBe('pasted')
    expect(h.writes).toEqual(['notice'])
  })

  it('waits for the operator to stop typing, then hands it over', async () => {
    const h = harness()
    h.type('a prompt')
    const p = pasteNoticeWhenSafe(h.deps, 'p', 'notice')
    await h.advance(1000)
    expect(h.writes).toEqual([])
    await h.advance(600)
    expect(await p).toBe('pasted')
  })

  it('20 s of typing: the cap running out never pastes', async () => {
    const h = harness()
    h.type('a')
    const p = pasteNoticeWhenSafe(h.deps, 'p', 'notice')
    for (let t = 0; t <= OPERATOR_QUIET_CAP_MS + 2000; t += 500) {
      h.type('a')
      await h.advance(500)
    }
    expect(await p).toBe('busy')
    expect(h.writes).toEqual([])
  })

  it.each(['busy', 'gone', 'stranded'] as const)("main's answer %s is passed on", async (w) => {
    const h = harness({ write: w })
    expect(await pasteNoticeWhenSafe(h.deps, 'p', 'notice')).toBe(w)
  })
})

describe('the notice delivery in main', () => {
  const LINE = '[harnu-message] a notice'
  const PASTE = `\x1b[200~${LINE}\x1b[201~`

  /**
   * A fake terminal: `composer` is what the client's screen shows, `onWrite` lets a test say how the
   * client reacts to each write. By default a paste fills the composer, and Enter empties it and starts
   * a turn (the hooks leave idle). `ops` counts operator writes to the PTY; `stale` makes the barrier
   * time out.
   */
  function rig(start: { state?: string; composer?: ComposerState; screen?: boolean } = {}) {
    let now = 0
    const h = {
      state: ('state' in start ? start.state : 'idle') as string | undefined,
      composer: start.composer ?? ({ kind: 'empty' } as ComposerState),
      writes: [] as string[],
      ops: 0,
      stale: false,
      onWrite: (data: string, _unlessTyped?: boolean): void => {
        if (data === PASTE) h.composer = { kind: 'text', text: LINE }
        else if (data === '\r') {
          h.composer = { kind: 'empty' }
          h.state = 'working'
        } else if (data === '\x15') h.composer = { kind: 'empty' }
      }
    }
    const screen = {
      read: async () => ({
        stale: h.stale,
        snapshot: { rows: [], cursor: { row: 0, col: 0 }, altScreen: true }
      })
    }
    const g = createNoticeGuard({
      stateOf: () => h.state as never,
      ptyIdFor: () => 'pty-1',
      screenOf: () => (start.screen === false ? undefined : screen),
      composerOf: () => h.composer,
      operatorWrites: () => h.ops,
      write: (_p, data, unlessTyped) => {
        h.writes.push(data)
        h.onWrite(data, unlessTyped)
      },
      sleep: async (ms) => void (now += ms),
      now: () => now
    })
    g.arm('key', 'copilot:abc')
    return { g, h }
  }

  it('an idle, empty composer gets the notice and one Enter', async () => {
    const { g, h } = rig()
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('pasted')
    expect(h.writes).toEqual([PASTE, '\r'])
  })

  // The review's cases: a draft, a recalled line, a picker or a dialog on screen, whatever the keys
  // and the hooks said.
  it.each([
    ['a draft or a recalled line', { kind: 'text', text: 'rename the' }],
    ['a picker, a dialog or a running turn', { kind: 'unknown' }]
  ] as const)('%s: nothing is written', async (_n, composer) => {
    const { g, h } = rig({ composer })
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('busy')
    expect(h.writes).toEqual([])
  })

  it.each(['working', 'needs-input', undefined])(
    'a session the hooks call %s gets nothing',
    async (state) => {
      const { g, h } = rig({ state })
      expect(await g.deliver('key', 'pty-1', LINE)).toBe('busy')
      expect(h.writes).toEqual([])
    }
  )

  it('without a screen to read, nothing is written', async () => {
    const { g, h } = rig({ screen: false })
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('busy')
    expect(h.writes).toEqual([])
  })

  it('the hub leaves idle between the paste and Enter: no Enter, the notice is cleared', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) {
        h.composer = { kind: 'text', text: LINE }
        h.state = 'working'
      } else if (data === '\x15') h.composer = { kind: 'empty' }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('busy')
    expect(h.writes).toEqual([PASTE, '\x15'])
  })

  it('the operator typed after the notice: no Enter, and their text is never cleared', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: `${LINE} and more` }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(h.writes).toEqual([PASTE])
  })

  it('a dialog covers the composer after the paste: nothing more is typed', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'unknown' }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(h.writes).toEqual([PASTE])
  })

  it('an Enter the client missed is sent once more', async () => {
    const { g, h } = rig()
    let enters = 0
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r' && ++enters === 2) {
        h.composer = { kind: 'empty' }
        h.state = 'working'
      }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('pasted')
    expect(h.writes).toEqual([PASTE, '\r', '\r'])
  })

  it('an Enter taken while the screen lags is not sent twice, nor the notice cleared', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') h.state = 'working'
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('pasted')
    expect(h.writes).toEqual([PASTE, '\r'])
  })

  it('two missed Enters: the notice is cleared and the message waits', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\x15') h.composer = { kind: 'empty' }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('busy')
    expect(h.writes).toEqual([PASTE, '\r', '\r', '\x15'])
  })

  // Third review, 4: once the paste bytes are written, an empty composer does not prove they are gone.
  it('a paste that never shows is stranded, never requeued', async () => {
    const { g, h } = rig()
    h.onWrite = () => undefined
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(h.writes).toEqual([PASTE])
  })

  // Third review, 1 (probe P1): a slow Enter and one operator key: the composer reads "<notice>x" and
  // the hooks never move. Only the hooks prove an Enter was taken.
  it('a composer that changed after Enter while the hooks stay idle is stranded, not delivered', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') h.composer = { kind: 'text', text: `${LINE}x` }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(h.writes).toEqual([PASTE, '\r'])
  })

  it('the hooks catching up after the composer changed count as taken', async () => {
    const { g, h } = rig()
    let t = 0
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') h.composer = { kind: 'empty' }
    }
    // The hooks move only after a few reads: later than the screen.
    Object.defineProperty(h, 'state', { get: () => (++t > 20 ? 'working' : 'idle') })
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('pasted')
    expect(h.writes).toEqual([PASTE, '\r'])
  })

  // Third review, 6: an empty composer with the hooks still idle is never Entered again or cleared.
  it('an empty composer after Enter with the hooks still idle gets no second Enter and no clear', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') h.composer = { kind: 'empty' }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(h.writes).toEqual([PASTE, '\r'])
  })

  // Third review, 2 (probe P2): a key the operator pressed after the paste, not drawn yet.
  it('an operator key after the paste stops Enter even when the screen shows only the notice', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) {
        h.composer = { kind: 'text', text: LINE }
        h.ops++
      }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(h.writes).toEqual([PASTE])
  })

  // The window's key reached the PTY host first and main has not been told yet: the host drops the
  // Enter and the clear, so neither can send or erase that key.
  it('a key main has not heard of yet: the dropped Enter is not repeated and nothing is cleared', async () => {
    const { g, h } = rig()
    const dropped: string[] = []
    h.onWrite = (data, unlessTyped) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (unlessTyped) {
        dropped.push(data)
        h.ops++ // the note of the key arrives after the host dropped the write
      }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(dropped).toEqual(['\r'])
    expect(h.writes).toEqual([PASTE, '\r'])
  })

  // Probe P3: the operator's key lands between a missed Enter and the clear: Ctrl+U never goes out.
  it('an operator key after a missed Enter stops the clear', async () => {
    const { g, h } = rig()
    let enters = 0
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r' && ++enters === 2) h.ops++
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(h.writes).toEqual([PASTE, '\r', '\r'])
  })

  // Final review of #563, 2: only `working`, or a composer that no longer holds the notice, proves a
  // submit. `completed` (a SessionEnd before the PTY is gone) over the notice proves nothing.
  it('the hooks saying completed while the composer still holds the notice is not delivered', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') h.state = 'completed'
      else if (data === '\x15') h.composer = { kind: 'empty' }
    }
    const r = await g.deliver('key', 'pty-1', LINE)
    expect(r).not.toBe('pasted')
    expect(h.writes.filter((w) => w === '\r')).toHaveLength(1)
  })

  it('a stray event that leaves idle over the notice is not delivered', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') h.state = 'needs-input'
    }
    expect(await g.deliver('key', 'pty-1', LINE)).not.toBe('pasted')
  })

  it('working over a composer that still shows the notice is taken (the screen lags)', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') h.state = 'working'
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('pasted')
  })

  it('completed with the notice gone from the composer is taken', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') {
        h.composer = { kind: 'empty' }
        h.state = 'completed'
      }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('pasted')
  })

  it('operator keys before the paste do not count', async () => {
    const { g, h } = rig()
    h.ops = 5
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('pasted')
  })

  // Third review, 3: a barrier that timed out leaves a stale screen.
  it('a stale screen writes nothing', async () => {
    const { g, h } = rig()
    h.stale = true
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('busy')
    expect(h.writes).toEqual([])
    expect(g.lastHold('copilot:abc')).toBe('unreadable')
  })

  it('a stale screen after the paste stops Enter', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) {
        h.composer = { kind: 'text', text: LINE }
        h.stale = true
      }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(h.writes).toEqual([PASTE])
  })

  // Review of the worker move (#563), 2: an unknown read does not show the notice gone.
  it('a stale screen after Enter with the hooks at needs-input is not delivered', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') {
        h.state = 'needs-input'
        h.stale = true
      }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('stranded')
    expect(h.writes).toEqual([PASTE, '\r'])
  })

  it('a stale screen after Enter with the hooks at working is delivered', async () => {
    const { g, h } = rig()
    h.onWrite = (data) => {
      if (data === PASTE) h.composer = { kind: 'text', text: LINE }
      else if (data === '\r') {
        h.state = 'working'
        h.stale = true
      }
    }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('pasted')
  })

  // Review of the worker move (#563), 1: a caller that lost the outcome asks whether it was typed.
  it('says whether the notice was typed since it was armed', async () => {
    const { g, h } = rig({ composer: { kind: 'text', text: 'draft' } })
    expect(g.typed('key')).toBe(false)
    await g.deliver('key', 'pty-1', LINE)
    expect(g.typed('key')).toBe(false)
    h.composer = { kind: 'empty' }
    await g.deliver('key', 'pty-1', LINE)
    expect(g.typed('key')).toBe(true)
    g.disarm('key')
    expect(g.typed('key')).toBe(true)
    g.arm('key', 'copilot:abc')
    expect(g.typed('key')).toBe(false)
  })

  it('says why the last attempt wrote nothing, and forgets it once a notice is written', async () => {
    const { g, h } = rig({ composer: { kind: 'text', text: 'draft' } })
    await g.deliver('key', 'pty-1', LINE)
    expect(g.lastHold('copilot:abc')).toBe('not-empty')
    h.state = 'working'
    await g.deliver('key', 'pty-1', LINE)
    expect(g.lastHold('copilot:abc')).toBe('not-idle')
    h.state = 'idle'
    h.composer = { kind: 'empty' }
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('pasted')
    expect(g.lastHold('copilot:abc')).toBeUndefined()
  })

  it('an unarmed key, or another terminal, gets nothing', async () => {
    const { g, h } = rig()
    expect(await g.deliver('key', 'pty-2', LINE)).toBe('gone')
    g.disarm('key')
    expect(await g.deliver('key', 'pty-1', LINE)).toBe('gone')
    expect(h.writes).toEqual([])
  })
})

// Final review of #563, 1: Copilot turns on any-motion mouse tracking, so pointer motion over the pane
// reaches the PTY as SGR reports. Motion is not a key; a click is, and so is the wheel, which changes
// Copilot's screen over a picker (review of the worker move, 3).
describe('isPointerMotion', () => {
  it.each([
    ['SGR motion, no button', '\x1b[<35;40;12M'],
    ['SGR drag with the left button', '\x1b[<32;10;5M'],
    ['several motion reports in one write', '\x1b[<35;1;1M\x1b[<35;2;1M\x1b[<35;3;1M'],
    ['legacy X10 motion', `\x1b[M${String.fromCharCode(32 + 35)}!!`]
  ])('%s does not count', (_n, data) => {
    expect(isPointerMotion(data)).toBe(true)
  })

  it.each([
    ['SGR left click', '\x1b[<0;40;12M'],
    ['SGR release', '\x1b[<0;40;12m'],
    ['SGR right click', '\x1b[<2;40;12M'],
    ['SGR wheel up and down', '\x1b[<64;40;12M\x1b[<65;40;13M'],
    ['motion followed by a wheel report', '\x1b[<35;40;12M\x1b[<64;40;12M'],
    ['legacy X10 wheel', `\x1b[M${String.fromCharCode(32 + 64)}!!`],
    ['legacy X10 click', `\x1b[M${String.fromCharCode(32)}!!`],
    ['motion followed by a key', '\x1b[<35;40;12Mx'],
    ['a key', 'x'],
    ['nothing', '']
  ])('%s counts', (_n, data) => {
    expect(isPointerMotion(data)).toBe(false)
  })
})
