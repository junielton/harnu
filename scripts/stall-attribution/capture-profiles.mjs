#!/usr/bin/env node
/**
 * AC-3 / AC-4 capture for T893: CPU profiles of the renderer during sidebar stalls, over CDP.
 *
 * Attaches to an already running isolated instance (launched with --remote-debugging-port=<port>),
 * then runs repeated sidebar refreshes (`window.api.rescan()` then `window.api.foldersLoad()`)
 * inside fixed-length profiling chunks. A chunk is kept only when the page reported a long task of
 * at least --threshold ms in that chunk. For each kept chunk it writes the raw .cpuprofile and a
 * split of self-time into:
 *   - computed:   Vue computed evaluation (`computed`, `ComputedRefImpl`, `getter`, `refreshComputed`)
 *   - render:     component render and patch entry points (`renderComponentRoot`, `componentUpdateFn`, ...)
 *   - dom/layout: DOM mutation, style and layout (`patch`, `insertBefore`, `RecalculateStyle`, `Layout`, ...)
 *   - other:      everything else (the named function is always listed)
 * It also reports the self-time of any function whose name or URL mentions `listed` or
 * `SidebarTreeFolder`, because the card names that computed explicitly.
 *
 * Usage (under nice, long jobs in the foreground):
 *   nice -n 19 node scripts/stall-attribution/capture-profiles.mjs --port 9333 \
 *     --chunks 6 --chunk-ms 8000 --threshold 150 --out .harnu/out/stall-attribution/profiles
 *
 * Self-test of the classifier without an app:  node capture-profiles.mjs --self-test
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback
}

const CATEGORY_RULES = [
  ['computed', /computed|ComputedRefImpl|refreshComputed|getter/i],
  [
    'render',
    /renderComponentRoot|componentUpdateFn|renderComponent|setupRenderEffect|updateComponent|instance\.render|ReactiveEffect/i
  ],
  [
    'dom/layout',
    /patch(Element|Children|Props)?$|insertBefore|appendChild|setAttribute|createElement|RecalculateStyle|UpdateLayoutTree|Layout|recalc|setText/i
  ]
]

/** The category of one self-time entry, from its function name and URL. */
export function categorize(functionName, url) {
  const hay = `${functionName} ${url}`
  for (const [name, re] of CATEGORY_RULES) if (re.test(hay)) return name
  return 'other'
}

/**
 * Splits a .cpuprofile's self-time (µs) by category. `nodes` and `samples`/`timeDeltas` are the
 * standard Chrome format. Returns totals in ms and the top self-time functions.
 */
export function analyzeProfile(profile) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]))
  const selfUs = new Map()
  for (let i = 0; i < profile.samples.length; i++) {
    const dt = profile.timeDeltas[i + 1] ?? 0
    selfUs.set(profile.samples[i], (selfUs.get(profile.samples[i]) ?? 0) + dt)
  }
  const totals = { computed: 0, render: 0, 'dom/layout': 0, other: 0 }
  const fns = new Map()
  for (const [id, us] of selfUs) {
    const node = byId.get(id)
    if (!node) continue
    const cf = node.callFrame
    const name = cf.functionName || '(anonymous)'
    const where = `${cf.url.split('/').pop() || cf.url}:${cf.lineNumber + 1}`
    const cat = categorize(name, cf.url)
    totals[cat] = (totals[cat] ?? 0) + us / 1000
    const key = `${name} ${where}`
    const prev = fns.get(key) ?? { name, where, category: cat, selfMs: 0 }
    prev.selfMs += us / 1000
    fns.set(key, prev)
  }
  const top = [...fns.values()].sort((a, b) => b.selfMs - a.selfMs).slice(0, 15)
  const listed = [...fns.values()].filter(
    (f) => /\blisted\b/.test(f.name) || /SidebarTreeFolder/.test(f.where)
  )
  return { totalsMs: totals, top, listed }
}

function selfTest() {
  // A tiny profile: one computed, one render, one layout, one unrelated frame.
  const nodes = [
    { id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: 0 } },
    {
      id: 2,
      callFrame: { functionName: 'computedGetter', url: 'SidebarTreeFolder.vue', lineNumber: 99 }
    },
    { id: 3, callFrame: { functionName: 'renderComponentRoot', url: 'runtime.js', lineNumber: 9 } },
    { id: 4, callFrame: { functionName: 'RecalculateStyle', url: 'native', lineNumber: 0 } },
    { id: 5, callFrame: { functionName: 'bundleFn', url: 'index.js', lineNumber: 4 } }
  ]
  const profile = {
    nodes,
    samples: [2, 2, 3, 4, 5],
    timeDeltas: [0, 1000, 1000, 2000, 1000, 1000]
  }
  const r = analyzeProfile(profile)
  const ok =
    r.totalsMs.computed === 2 &&
    r.totalsMs.render === 2 &&
    r.totalsMs['dom/layout'] === 1 &&
    r.totalsMs.other === 1
  console.log(ok ? 'self-test ok' : `self-test FAILED ${JSON.stringify(r.totalsMs)}`)
  process.exit(ok ? 0 : 1)
}

async function main() {
  const port = Number(arg('port', 9333))
  const chunks = Number(arg('chunks', 6))
  const chunkMs = Number(arg('chunk-ms', 8000))
  const threshold = Number(arg('threshold', 150))
  const out = resolve(arg('out', '.harnu/out/stall-attribution/profiles'))
  mkdirSync(out, { recursive: true })

  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools'))
  if (!page) throw new Error(`no page target on port ${port}`)
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => {
    ws.onopen = r
    ws.onerror = j
  })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolveSend) => {
      const id = ++seq
      pending.set(id, resolveSend)
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evalIn = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })
    return res.result?.result?.value
  }

  await send('Profiler.enable')
  await send('Profiler.setSamplingInterval', { interval: 1000 })
  // Long tasks are recorded in the page, on the page clock, so a chunk can be matched to them.
  await evalIn(`(() => {
    window.__t893 = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.__t893.push({ start: e.startTime, dur: e.duration });
    }).observe({ type: 'longtask', buffered: true });
    return true;
  })()`)

  const kept = []
  for (let k = 0; k < chunks; k++) {
    const t0 = await evalIn('performance.now()')
    await send('Profiler.start')
    // The trigger: a fleet refresh and a folder reload, the sidebar's own path.
    await evalIn('window.api.rescan().then(() => window.api.foldersLoad()).then(() => true)')
    await new Promise((r) => setTimeout(r, chunkMs))
    const stopped = await send('Profiler.stop')
    const t1 = await evalIn('performance.now()')
    const longest = await evalIn(
      `Math.max(0, ...window.__t893.filter((e) => e.start >= ${t0} && e.start <= ${t1}).map((e) => e.dur))`
    )
    if (longest < threshold) {
      console.log(`chunk ${k}: longest long task ${Math.round(longest)} ms, not kept`)
      continue
    }
    const profile = stopped.result.profile
    const file = join(out, `profile-${k}.cpuprofile`)
    writeFileSync(file, JSON.stringify(profile))
    const analysis = analyzeProfile(profile)
    kept.push({ chunk: k, file, longestTaskMs: Math.round(longest), ...analysis })
    console.log(`chunk ${k}: kept, longest long task ${Math.round(longest)} ms`)
  }

  writeFileSync(join(out, 'summary.json'), JSON.stringify(kept, null, 2))
  ws.close()
  console.log(JSON.stringify({ kept: kept.length, out }))
}

if (process.argv.includes('--self-test')) selfTest()
else
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
