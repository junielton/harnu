/**
 * Cold boot on the scale fixture (fast-cold-boot S-2, AC-21 — the event-loop clause).
 *
 * Runs the boot scan the app runs (`openFoldersStream`, then the completion job it starts) against the
 * reference fleet of T697 (1,000 slugs, 10,000 transcripts) and measures the MAIN event loop while it
 * works, with simulated keystrokes arriving during the completion:
 *
 *  - the p99 event-loop delay stays under 50 ms (the typing path's budget, P1 of docs/dev/performance-contract.md);
 *  - a probe that behaves like an IPC request (a `MessageChannel` round trip, queued on the same loop
 *    as `ipcMain.handle`) answers within 100 ms the whole time.
 *
 * It also prints the time to the first chunk and to the complete list, the two numbers the step is
 * about. The overlay clause of AC-21 (task state, AI summary, failure survive chunks and the `done`
 * commit) is proved in CI by `tests/sessions-store-stream.test.ts`; this file is the extra evidence.
 */

import { readdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { MessageChannel } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  __resetFleetModelForTests,
  __setRootDirForTests,
  __flushCompletionForTests,
  openFoldersStream
} from '../../src/main/fleet-model'
import { operatorTyping } from '../../src/shared/operator-input'
import { REFERENCE_SCALE, buildScaleFixture, type ScaleFixture } from './support/scale-fixture'

/** The typing path's budget: no task holds the main thread longer than this at p99. */
const P99_BUDGET_MS = 50
/** A probe IPC must be answered within this, at its worst. */
const PROBE_BUDGET_MS = 100
const RESOLUTION_MS = 10

let fixture: ScaleFixture

/**
 * The shared fixture puts every transcript under one cwd, which makes the whole fleet a single folder. A
 * cold boot is about many folders, so give each slug its own (gone) project directory and make one
 * transcript per slug large enough (80 KB, past the 64 KB head window) to need the full tier.
 */
async function reshapeTranscripts(f: ScaleFixture): Promise<void> {
  const pad = JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(900) }] }
  })
  const big = Array.from({ length: 90 }, () => pad).join('\n') + '\n'
  // Old files: the tier that reads only the head applies to a transcript whose project is gone and that is not recent.
  const old = new Date(Date.now() - 90 * 24 * 3600 * 1000)
  for (let i = 0; i < f.slugs.length; i++) {
    const dir = join(f.projectsRoot, f.slugs[i])
    const names = (await readdir(dir)).filter((n) => n.endsWith('.jsonl')).sort()
    const cwd = `/home/dev/Workspace/org/proj${i}/www`
    const line = (sid: string): string =>
      JSON.stringify({
        type: 'user',
        sessionId: sid,
        cwd,
        message: { role: 'user', content: `work in project ${i}` },
        timestamp: '2026-11-01T09:00:00.000Z'
      }) + '\n'
    await Promise.all(
      names.map((name, k) => {
        const sid = name.replace(/\.jsonl$/, '')
        const file = join(dir, name)
        return writeFile(file, line(sid) + (k === 0 ? big : '')).then(() => utimes(file, old, old))
      })
    )
  }
}

beforeAll(async () => {
  fixture = await buildScaleFixture(REFERENCE_SCALE)
  await reshapeTranscripts(fixture)
  await __resetFleetModelForTests()
  __setRootDirForTests(fixture.projectsRoot)
}, 120_000)

afterAll(async () => {
  await __resetFleetModelForTests()
  await fixture.cleanup()
})

/** Round-trip latency of a message that has to wait its turn on this thread's event loop. */
function startProbe(): { stop(): number[] } {
  const { port1, port2 } = new MessageChannel()
  const samples: number[] = []
  let sentAt = 0
  let running = true
  port2.on('message', () => port2.postMessage(null))
  port1.on('message', () => {
    samples.push(performance.now() - sentAt)
  })
  const timer = setInterval(() => {
    if (!running) return
    sentAt = performance.now()
    port1.postMessage(null)
  }, 20)
  return {
    stop() {
      running = false
      clearInterval(timer)
      port1.close()
      port2.close()
      return samples
    }
  }
}

describe('cold boot on the scale fixture', () => {
  it(
    'keeps the event loop responsive while the boot scan and the completion run',
    { timeout: 180_000 },
    async () => {
      const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
      const probe = startProbe()
      histogram.enable()

      // Keystrokes arrive during the whole run: the completion job must pause for them and the loop must
      // stay free for them. Every 100 ms for the first 2 s after the scan, then the operator stops.
      const t0 = performance.now()
      let firstChunkMs = -1
      let chunks = 0
      const run = await openFoldersStream(() => {
        chunks++
        if (firstChunkMs < 0) firstChunkMs = performance.now() - t0
      })
      const completeMs = performance.now() - t0

      const typing = setInterval(() => operatorTyping.note('a'), 100)
      const stopTyping = setTimeout(() => clearInterval(typing), 2000)
      const c0 = performance.now()
      await __flushCompletionForTests()
      const completionMs = performance.now() - c0
      clearTimeout(stopTyping)
      clearInterval(typing)

      histogram.disable()
      const samples = probe.stop()
      // monitorEventLoopDelay reports the timer's whole period; what is over the resolution is lag.
      const p99 = Math.max(0, histogram.percentile(99) / 1e6 - RESOLUTION_MS)
      const worstProbe = Math.max(0, ...samples)

      console.info(
        `[cold-boot] ${run.folders.length} folders, ${chunks} chunks · first chunk ${firstChunkMs.toFixed(0)} ms · ` +
          `boot scan complete ${completeMs.toFixed(0)} ms · completion ${completionMs.toFixed(0)} ms · ` +
          `event-loop p99 lag ${p99.toFixed(1)} ms (max ${Math.max(0, histogram.max / 1e6 - RESOLUTION_MS).toFixed(1)} ms) · ` +
          `probe ${samples.length} samples, worst ${worstProbe.toFixed(1)} ms`
      )

      expect(run.ok).toBe(true)
      expect(chunks).toBeGreaterThan(1)
      expect(run.folders.length).toBeGreaterThan(900)
      expect(run.folders.length).toBeGreaterThan(900)
      expect(firstChunkMs).toBeGreaterThan(0)
      expect(firstChunkMs).toBeLessThan(completeMs)
      expect(samples.length).toBeGreaterThan(10)
      expect(p99, `event-loop p99 lag ${p99.toFixed(1)} ms`).toBeLessThan(P99_BUDGET_MS)
      expect(worstProbe, `worst probe ${worstProbe.toFixed(1)} ms`).toBeLessThan(PROBE_BUDGET_MS)
    }
  )
})
