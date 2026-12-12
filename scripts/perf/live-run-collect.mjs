/**
 * Collects one live stall-monitor run from an isolated Harnu instance over CDP (T545 D8, plan
 * D-5): starts the System Monitor sampler in the renderer, keeps every `monitor:sample` for
 * `--minutes`, then writes them and a summary to `--out`. Procedure: `scripts/perf/live-run.md`.
 *
 *   node scripts/perf/live-run-collect.mjs --port 9333 --minutes 15 --out <run folder> --label on-1
 *
 * Reads only what the app pushes; it clicks nothing and changes no setting.
 */
import http from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const port = Number(arg('port', '9333'))
const minutes = Number(arg('minutes', '15'))
const out = arg('out')
const label = arg('label', 'run')
if (!out) {
  console.error('Give --out <run folder>.')
  process.exit(2)
}

const get = (u) =>
  new Promise((res, rej) =>
    http
      .get(u, (r) => {
        let d = ''
        r.on('data', (c) => (d += c))
        r.on('end', () => res(JSON.parse(d)))
      })
      .on('error', rej)
  )

const page = (await get(`http://127.0.0.1:${port}/json`)).find(
  (t) => t.type === 'page' && t.webSocketDebuggerUrl
)
if (!page) throw new Error(`No page target on port ${port}`)
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m)
    pending.delete(m.id)
  }
})
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true })
  ws.addEventListener('error', rej, { once: true })
})
const evaluate = (expression) =>
  new Promise((res) => {
    const i = ++id
    pending.set(i, (m) => res(m.result?.result?.value))
    ws.send(
      JSON.stringify({
        id: i,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true }
      })
    )
  })

const title = await evaluate('document.title')
console.log(`[live-run] page "${title}", collecting ${minutes} min`)
await evaluate(`(async () => {
  window.__d8 = []
  window.__d8Off = window.api.onMonitorSample((s) => window.__d8.push(s))
  await window.api.monitorStart()
  return true
})()`)
await new Promise((r) => setTimeout(r, minutes * 60_000))
const samples = await evaluate(`(async () => {
  window.__d8Off?.()
  await window.api.monitorStop?.()
  return window.__d8
})()`)
ws.close()

const busy = (thread) =>
  samples.map((s) => s.stalls?.[thread]?.busyPct).filter((v) => typeof v === 'number')
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
const summary = {
  label,
  title,
  minutes,
  samples: samples.length,
  mainBusyPctMean: mean(busy('main')),
  rendererBusyPctMean: mean(busy('renderer')),
  busyApprox: samples.some((s) => s.stalls?.main?.busyApprox),
  lastStalls: samples.at(-1)?.stalls ?? null
}
mkdirSync(out, { recursive: true })
writeFileSync(join(out, `${label}.samples.json`), JSON.stringify(samples))
writeFileSync(join(out, `${label}.summary.json`), JSON.stringify(summary, null, 2) + '\n')
console.log(JSON.stringify(summary, null, 2))
