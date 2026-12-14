/**
 * Keystroke-to-echo on the PTY output path (spec 2026-12-09 typing path, AC-1).
 *
 * The real `createPtyFlusher` over a fake node-pty on a fake clock: one PTY receives operator keys
 * while N others stream. Every echo is reported: whether it waited for the coalesce timer, what left
 * through the fast path, and how many sends per second reached `onFlush`.
 *
 * S-1 is the baseline, so it asserts only that every echo is reported. S-2 adds the fast-path
 * assertions (AC-4, AC-5): no echo waits for the timer, and every keystroke window keeps its limits.
 *
 * A "fast path" send here is one that left inside the `push` that brought its bytes, below the burst
 * watermark: it never waited for the coalesce. That is judged from outside, so it reads the same
 * before and after S-2.
 */

import { describe, expect, it } from 'vitest'
import { createPtyFlusher, HIGH_WATERMARK } from '../../src/main/pty-flush'
import { createFakeClock } from './support/fake-clock'
import { createEchoPty, createStreamingPty } from './support/fake-pty'

const KEYS = 200
const ECHO_LATENCY_MS = 1
const TYPED = 'typed'
// Built from the code points so no control character sits in the source.
const TOKEN = new RegExp(`${String.fromCharCode(27)}\\]7777;(\\d+)${String.fromCharCode(7)}`, 'g')

interface EchoRow {
  n: number
  waitedForTimer: boolean
  delayMs: number
  /** Bytes and sends of the typed PTY that left through the fast path since this key. */
  fastBytes: number
  fastSends: number
}

/** One keystroke window, and what left through the fast path inside it. */
interface KeyWindow {
  openedAt: number
  until: number
  extended: boolean
  sends: number
  bytes: number
}

/** The typed PTY prints `bytes` every `everyMs` while the operator types, as `cat` would. */
interface Flood {
  bytes: number
  everyMs: number
}

interface EchoReport {
  streamers: number
  echoes: EchoRow[]
  windows: KeyWindow[]
  /** Fast sends of the typed PTY that fell in no window, and fast sends of any other PTY. */
  strayFastSends: number
  seconds: number
  sendsPerSecond: number
  typedSendsPerSecond: number
}

/** Key intervals between 20 and 150 ms, the same every run (mulberry32). */
function keyIntervals(count: number, seed = 0x7696): number[] {
  let a = seed
  return Array.from({ length: count }, () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return 20 + Math.round((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 130)
  })
}

function measure(streamers: number, flood?: Flood): EchoReport {
  const clock = createFakeClock()
  // S-2's window rule, written again from the spec: what the flusher's fast sends are held to.
  const windows: KeyWindow[] = []
  let strayFastSends = 0
  const noteKey = (): void => {
    const at = clock.now()
    const w = windows.at(-1)
    if (!w || at >= w.until) {
      windows.push({ openedAt: at, until: at + 100, extended: false, sends: 0, bytes: 0 })
    } else if (!w.extended && at - w.openedAt >= 50) {
      w.until = at + 100
      w.extended = true
    }
  }
  const echoes: EchoRow[] = []
  const arrivedAt = new Map<number, number>()
  let sends = 0
  let typedSends = 0
  let fastBytes = 0
  let fastSends = 0
  let pushingBytes: number | null = null

  const flusher = createPtyFlusher({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onFlush: (id, data) => {
      sends++
      if (id !== TYPED) {
        if (pushingBytes !== null && Buffer.byteLength(data, 'utf8') < HIGH_WATERMARK) {
          strayFastSends++
        }
        return
      }
      typedSends++
      const bytes = Buffer.byteLength(data, 'utf8')
      const fast = pushingBytes !== null && bytes < HIGH_WATERMARK
      if (fast) {
        fastSends++
        fastBytes += bytes
        const w = windows.at(-1)
        if (w && clock.now() < w.until) {
          w.sends++
          w.bytes += bytes
        } else strayFastSends++
      }
      for (const m of data.matchAll(TOKEN)) {
        const n = Number(m[1])
        echoes.push({
          n,
          waitedForTimer: !fast,
          delayMs: clock.now() - arrivedAt.get(n)!,
          fastBytes,
          fastSends
        })
      }
    }
  })

  const typed = createEchoPty(clock, ECHO_LATENCY_MS)
  typed.onData((data) => {
    for (const m of data.matchAll(TOKEN)) arrivedAt.set(Number(m[1]), clock.now())
    pushingBytes = Buffer.byteLength(data, 'utf8')
    flusher.push(TYPED, data)
    pushingBytes = null
  })

  const busy = Array.from({ length: streamers }, (_, i) => {
    const pty = createStreamingPty(clock)
    pty.onData((data) => {
      pushingBytes = Buffer.byteLength(data, 'utf8')
      flusher.push(`stream-${i}`, data)
      pushingBytes = null
    })
    return pty
  })

  let flooding = flood !== undefined
  if (flood) {
    const chunk = 'f'.repeat(flood.bytes)
    const tick = (): void => {
      if (!flooding) return
      typed.emit(chunk)
      clock.setTimer(tick, flood.everyMs)
    }
    clock.setTimer(tick, flood.everyMs)
  }

  for (const gap of keyIntervals(KEYS)) {
    clock.advance(gap)
    fastBytes = 0
    fastSends = 0
    noteKey()
    flusher.noteInput(TYPED, clock.now())
    typed.write('a')
  }
  // Long enough for the last echo and its coalesce.
  clock.advance(100)
  flooding = false
  for (const pty of busy) pty.stop()

  const seconds = clock.now() / 1000
  return {
    streamers,
    echoes,
    windows,
    strayFastSends,
    seconds,
    sendsPerSecond: sends / seconds,
    typedSendsPerSecond: typedSends / seconds
  }
}

function describeReport(r: EchoReport): string {
  const waited = r.echoes.filter((e) => e.waitedForTimer).length
  const delays = r.echoes.map((e) => e.delayMs).sort((a, b) => a - b)
  const sum = (pick: (e: EchoRow) => number): number => r.echoes.reduce((t, e) => t + pick(e), 0)
  return [
    `[perf] echo-latency N=${r.streamers}: ${r.echoes.length} echoes over ${r.seconds.toFixed(1)} s`,
    `  waited for the coalesce timer: ${waited}/${r.echoes.length}`,
    `  delay in the flusher: min ${delays[0]} ms, max ${delays[delays.length - 1]} ms`,
    `  fast path: ${sum((e) => e.fastSends)} sends, ${sum((e) => e.fastBytes)} bytes`,
    `  sends to onFlush per second: ${r.sendsPerSecond.toFixed(0)} (typed PTY ${r.typedSendsPerSecond.toFixed(1)})`,
    // One character per echo, in order: w waited for the timer, . did not.
    `  per echo: ${r.echoes.map((e) => (e.waitedForTimer ? 'w' : '.')).join('')}`
  ].join('\n')
}

describe('keystroke echo through the PTY flusher', () => {
  it('reports every echo and whether it waited for the coalesce timer', () => {
    const everyKey = Array.from({ length: KEYS }, (_, i) => i + 1)
    for (const streamers of [0, 10, 30]) {
      const report = measure(streamers)
      console.log(describeReport(report))
      expect(
        report.echoes.map((e) => e.n),
        `N=${streamers}`
      ).toEqual(everyKey)
    }
  })

  it('no echo waits for the coalesce timer', () => {
    for (const streamers of [0, 10, 30]) {
      const report = measure(streamers)
      expect(report.echoes).toHaveLength(KEYS)
      expect(
        report.echoes.filter((e) => e.waitedForTimer).map((e) => e.n),
        `N=${streamers}`
      ).toEqual([])
    }
  })

  it('the fast path stays within its window limits', () => {
    const most = (w: KeyWindow[], pick: (x: KeyWindow) => number): number =>
      Math.max(...w.map(pick))
    for (const streamers of [0, 10, 30]) {
      // Small chunks reach the send limit first, large ones the byte limit.
      for (const flood of [undefined, { bytes: 64, everyMs: 2 }, { bytes: 4096, everyMs: 5 }]) {
        const label = `N=${streamers}, flood ${flood?.bytes ?? 0} B`
        const { windows, strayFastSends } = measure(streamers, flood)
        console.log(
          `[perf] echo-latency ${label}: ${windows.length} windows, at most ` +
            `${most(windows, (w) => w.sends)} fast sends and ${most(windows, (w) => w.bytes)} bytes in one`
        )
        expect(strayFastSends, label).toBe(0)
        expect(
          most(windows, (w) => w.sends),
          label
        ).toBeLessThanOrEqual(16)
        expect(
          most(windows, (w) => w.bytes),
          label
        ).toBeLessThanOrEqual(32 * 1024)
        for (const w of windows) {
          const inSecond = windows.filter(
            (x) => x.openedAt >= w.openedAt && x.openedAt < w.openedAt + 1000
          )
          expect(inSecond.length, label).toBeLessThanOrEqual(10)
        }
        // The limits are reached, so the assertions above are about something.
        if (flood?.bytes === 64)
          expect(
            most(windows, (w) => w.sends),
            label
          ).toBe(16)
        if (flood?.bytes === 4096)
          expect(
            most(windows, (w) => w.bytes),
            label
          ).toBe(32 * 1024)
        if (!flood)
          expect(
            most(windows, (w) => w.sends),
            label
          ).toBeGreaterThan(0)
      }
    }
  })
})
