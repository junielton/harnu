import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent', isPackaged: false } }))

import { startHookServer, type BridgeEvent } from '../src/main/hook-bridge'
import {
  addTaskEventObserver,
  configureHub,
  ingest,
  resetHubForTests
} from '../src/main/detect/task-state-hub'
import { addRouterSink, type RoutedEvent } from '../src/main/adapter-router'
import { parseStatusLineBlob, foldFleetTelemetry } from '../src/main/statusline-parse'
import type { SessionTelemetry } from '../src/main/statusline-parse'

/**
 * T545 C4: the golden corpus's event derivations (ADR-0028 §8, "A wider T542 corpus"). Same
 * contract as `golden-corpus.test.ts`: a snapshot that moves is a behaviour change, explained in
 * the PR that moves it.
 *
 *  - **Hook fan-out.** Every body of `hooks.ndjson` is POSTed to the real hook server (so the
 *    bridge's own normalization runs: matcher, failure reason, payload, agent id), and the event it
 *    emits enters the task-state hub. The snapshot records what the hub fanned out: the renderer's
 *    `claude:hook` wire and the in-main observers' edge. Committed before the fold moved behind the
 *    Claude adapter, so the move is held to it.
 *  - **Hook body to adapter events.** The same run, read at the router: the `AdapterEvent`s the
 *    Claude adapter emitted for each hook the hub admitted, with the address each was routed by
 *    (`adapter-events.json`).
 *  - **Status line to telemetry.** Every blob of `statusline.ndjson` (a scrubbed capture, see the
 *    corpus README) through `parseStatusLineBlob`, and the fleet fold over the blobs seen so far.
 */

const CORPUS = join(__dirname, '../src/main/providers/claude/contract/corpus')
const SNAPSHOTS = join(CORPUS, 'snapshots')

function readNdjson<T>(file: string): T[] {
  return readFileSync(join(CORPUS, file), 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as T)
}

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

function post(port: number, path: string, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }
      },
      (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      }
    )
    req.on('error', reject)
    req.end(data)
  })
}

describe('golden corpus: hook fan-out', () => {
  beforeEach(() => {
    resetHubForTests()
    configureHub({ isHibernated: () => false })
  })
  afterEach(() => resetHubForTests())

  it('every hook body fans out to the snapshot', async () => {
    const token = 'golden-corpus-token'
    const emitted: BridgeEvent[] = []
    const server = await startHookServer((ev) => emitted.push(ev), token)
    const bodies = readNdjson<Record<string, unknown>>('hooks.ndjson')
    const sent: Array<{ channel: string; payload: Record<string, unknown> }> = []
    const window = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: Record<string, unknown>) => sent.push({ channel, payload })
      }
    }
    const observed: Array<Record<string, unknown>> = []
    const unobserve = addTaskEventObserver((ev) => observed.push({ ...ev }))
    const routed: RoutedEvent[] = []
    const unroute = addRouterSink((r) => routed.push(r))
    const trace: unknown[] = []
    const adapterTrace: unknown[] = []
    try {
      for (const [i, body] of bodies.entries()) {
        const event = String(body.hook_event_name ?? '')
        // The URL tag the installer bakes in: the notification type for a Notification.
        const tag = event === 'Notification' ? String(body.notification_type ?? '_') : '_'
        const before = emitted.length
        expect(await post(server.port, `/hook/${token}/${event}/${tag}`, body)).toBe(200)
        // `ts` is the server's clock: replaced by the line number so nothing reads the clock.
        const evs = emitted.slice(before).map((ev) => ({ ...ev, ts: i + 1 }))
        const sentBefore = sent.length
        const observedBefore = observed.length
        const routedBefore = routed.length
        for (const ev of evs) {
          ingest({ ...ev, source: 'hook' }, () => window as never)
        }
        trace.push({
          line: i + 1,
          event,
          bridge: evs,
          renderer: sent.slice(sentBefore),
          observers: observed.slice(observedBefore)
        })
        adapterTrace.push({ line: i + 1, event, adapter: routed.slice(routedBefore) })
      }
    } finally {
      unroute()
      unobserve()
      await server.close()
    }
    await expect(pretty(trace)).toMatchFileSnapshot(join(SNAPSHOTS, 'hook-fanout.json'))
    await expect(pretty(adapterTrace)).toMatchFileSnapshot(join(SNAPSHOTS, 'adapter-events.json'))
  })
})

describe('golden corpus: status line to telemetry', () => {
  it('every status-line blob parses and folds to the snapshot', async () => {
    const rows = readNdjson<{ at: number; blob: unknown }>('statusline.ndjson')
    const live = new Map<string, SessionTelemetry>()
    const trace = rows.map((row, i) => {
      const parsed = parseStatusLineBlob(JSON.stringify(row.blob), row.at)
      if (parsed) live.set(parsed.sessionId, parsed)
      return { line: i + 1, parsed, fleet: foldFleetTelemetry(live, row.at) }
    })
    await expect(pretty(trace)).toMatchFileSnapshot(join(SNAPSHOTS, 'telemetry.json'))
  })
})
