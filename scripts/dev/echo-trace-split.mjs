#!/usr/bin/env node
/**
 * Splits each keystroke-to-echo gap of a traced `echo-latency-live.mjs` run.
 *
 *   node scripts/dev/echo-latency-live.mjs --layouts shown --runs ac2 --trace /tmp/t.json
 *   node scripts/dev/echo-trace-split.mjs /tmp/t.json [--host-log <file>] [--slow 50]
 *
 * From the trace alone it gives, for the renderer's main thread, where the time between each key mark
 * and its echo mark went (layout, style, paint, GC, xterm parse, xterm renderer, other, idle). Two
 * optional sources add more; neither is in the shipped code, so add them to a local build first:
 *
 *   - `harnu-recv:<pty>:<n>` marks (echo chunk reached the renderer), `harnu-paint:<pty>:<n>` marks
 *     (a frame after the parse) and `harnu-p:<pty>:<seq>` marks (a streamer chunk was parsed);
 *   - a host log with monotonic microseconds (`process.hrtime`, the trace's clock), one line each of
 *     `w <pty> <us>` (host got the key), `p <n> <us>` (the echo program read it) and
 *     `f <pty> <seq> <us> <fast> <token|-> <delivered>` (host sent a chunk).
 */
import { readFileSync } from 'node:fs'

function option(name, fallback) {
  const at = process.argv.indexOf(name)
  return at === -1 ? fallback : process.argv[at + 1]
}

const [, , traceFile] = process.argv
if (!traceFile)
  throw new Error('usage: echo-trace-split.mjs <trace.json> [--host-log f] [--slow ms]')
const hostLog = option('--host-log', '')
const SLOW = Number(option('--slow', 50))

const parsed = JSON.parse(readFileSync(traceFile, 'utf8'))
const events = Array.isArray(parsed) ? parsed : parsed.traceEvents

const marks = (kind) => {
  const out = new Map()
  for (const e of events) {
    if (!e.name?.startsWith(`harnu-${kind}:`)) continue
    const [, pty, n] = e.name.split(':')
    out.set(`${pty}:${n}`, { pty, n: Number(n), ts: e.ts })
  }
  return out
}
const keys = marks('key')
const echoes = marks('echo')
const recvs = marks('recv')
const paints = marks('paint')
const parsedChunks = marks('p')
if (!keys.size) throw new Error('no harnu-key marks: record with a VITE_HARNU_ECHO_PROBE=1 build')

const any = events.find((e) => e.name?.startsWith('harnu-key:'))
const onMain = (e) => e.pid === any.pid && e.tid === any.tid
const echoPty = keys.values().next().value.pty

/* ---- Main thread: self time of every trace event, as non-overlapping segments ---- */

const spans = []
const open = []
for (const e of events) {
  if (!onMain(e)) continue
  if (e.ph === 'X' && e.dur > 0) spans.push({ name: e.name, start: e.ts, end: e.ts + e.dur })
  else if (e.ph === 'B') open.push(e)
  else if (e.ph === 'E') {
    const at = open.findLastIndex((b) => b.name === e.name)
    if (at !== -1) {
      spans.push({ name: e.name, start: open[at].ts, end: e.ts })
      open.splice(at, 1)
    }
  }
}
spans.sort((a, b) => a.start - b.start || b.end - a.end)

const segments = []
const stack = []
let cursor = 0
const emit = (to) => {
  const top = stack[stack.length - 1]
  if (top && to > cursor) segments.push({ name: top.name, start: cursor, end: to })
  cursor = Math.max(cursor, to)
}
const closeUpTo = (ts) => {
  while (stack.length && stack[stack.length - 1].end <= ts) {
    emit(stack[stack.length - 1].end)
    stack.pop()
  }
}
for (const span of spans) {
  closeUpTo(span.start)
  emit(span.start)
  cursor = Math.max(cursor, span.start)
  stack.push({ ...span, end: Math.min(span.end, stack[stack.length - 1]?.end ?? span.end) })
}
closeUpTo(Infinity)

/* ---- CPU profile samples of the main thread, to split the script time ---- */

const profile = new Map(
  events
    .filter((e) => e.name === 'Profile' && onMain(e))
    .map((e) => [e.id, { at: e.args.data.startTime }])
)
const nodes = new Map()
const samples = []
for (const e of events) {
  if (e.name !== 'ProfileChunk' || e.pid !== any.pid || !profile.has(e.id)) continue
  const state = profile.get(e.id)
  const data = e.args.data
  for (const node of data.cpuProfile?.nodes ?? []) nodes.set(node.id, node)
  const ids = data.cpuProfile?.samples ?? []
  for (let i = 0; i < ids.length; i++) {
    state.at += data.timeDeltas[i]
    samples.push({ ts: state.at, id: ids[i] })
  }
}
samples.sort((a, b) => a.ts - b.ts)

const kinds = new Map()
function kindOfSample(id) {
  if (kinds.has(id)) return kinds.get(id)
  let kind = 'other script'
  const leaf = nodes.get(id)?.callFrame.functionName
  // The probe's own `performance.mark` calls run inside the parser's callbacks: not parsing.
  if (leaf === 'mark') kind = 'other script'
  else if (leaf === '(garbage collector)') kind = 'gc'
  else if (leaf === '(program)' || leaf === '(idle)') kind = 'other native'
  else {
    for (let node = nodes.get(id); node; node = nodes.get(node.parent)) {
      const fn = node.callFrame.functionName
      if (/^(renderRows|_renderRows|createRow|handleSelectionChanged|_updateModel)$/.test(fn)) {
        kind = 'xterm renderer (JS)'
        break
      }
      if (fn === '_innerWrite' || fn === 'parse') {
        kind = 'xterm parse'
        break
      }
    }
  }
  kinds.set(id, kind)
  return kind
}

function kindOfEvent(name) {
  if (name === 'Layout') return 'layout'
  if (/UpdateLayoutTree|StyleRecalc|RecalculateStyles/.test(name)) return 'style'
  if (/^(Paint|PrePaint|Layerize|Commit|UpdateLayer|BeginCommitCompositorFrame)/.test(name))
    return 'paint and composite'
  if (/GC|scavenge|Scavenge|Sweep|Marking/.test(name)) return 'gc'
  return null
}

/** Index of the first item whose `end(item)` is after `ts`. */
function after(list, ts, end) {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (end(list[mid]) <= ts) lo = mid + 1
    else hi = mid
  }
  return lo
}

const CATEGORIES = [
  'layout',
  'style',
  'paint and composite',
  'xterm renderer (JS)',
  'xterm parse',
  'gc',
  'other script',
  'other native',
  'idle'
]

/** Microseconds of `[from, to]` per category. */
function split(from, to) {
  const out = Object.fromEntries(CATEGORIES.map((c) => [c, 0]))
  let busy = 0
  for (let i = after(segments, from, (s) => s.end); i < segments.length; i++) {
    const s = segments[i]
    if (s.start >= to) break
    const a = Math.max(from, s.start)
    const b = Math.min(to, s.end)
    if (b <= a) continue
    busy += b - a
    const known = kindOfEvent(s.name)
    if (known) {
      out[known] += b - a
      continue
    }
    // Script, or an unnamed part of a task: each sample covers the time up to the next one.
    let at = a
    let j = after(samples, a, (x) => x.ts)
    let id = samples[Math.max(0, j - 1)]?.id
    for (; at < b; j++) {
      const next = Math.min(b, samples[j]?.ts ?? b)
      out[id === undefined ? 'other native' : kindOfSample(id)] += next - at
      at = next
      id = samples[j]?.id
    }
  }
  out.idle = to - from - busy
  return out
}

/* ---- Host log ---- */

const host = { wrote: [], read: new Map(), sent: new Map(), chunks: [] }
if (hostLog) {
  for (const line of readFileSync(hostLog, 'utf8').split('\n')) {
    const f = line.split(' ')
    if (f[0] === 'w' && f[1] === echoPty) host.wrote.push(Number(f[2]))
    else if (f[0] === 'p') host.read.set(Number(f[1]), Number(f[2]))
    else if (f[0] === 'f') {
      const [, pty, seq, us, , token, delivered] = f
      if (pty === echoPty) {
        if (token !== '-') host.sent.set(Number(token), Number(us))
      } else if (delivered === '1') host.chunks.push({ pty, seq: Number(seq), us: Number(us) })
    }
  }
}

/* ---- Report ---- */

const pct = (list, p) => {
  const s = [...list].sort((a, b) => a - b)
  return s.length ? s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)] : NaN
}
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : NaN)
const ms = (us) => (us / 1000).toFixed(1)

const all = [...keys.values()].sort((a, b) => a.n - b.n)
// The first key of a run is the unmeasured one the script sends to check the route.
const rows = all.slice(1).flatMap((key) => {
  const id = `${key.pty}:${key.n}`
  const echo = echoes.get(id)
  if (!echo) return []
  const stages = [
    ['key -> host got it', host.wrote[key.n - 1]],
    ['-> echo program read it', host.read.get(key.n)],
    ['-> host sent the echo', host.sent.get(key.n)],
    ['-> renderer got the chunk', recvs.get(id)?.ts],
    ['-> xterm parsed it (end of the gap)', echo.ts]
  ]
  let last = key.ts
  const parts = {}
  for (const [label, ts] of stages) {
    if (ts === undefined) continue
    parts[label] = ts - last
    last = ts
  }
  const paint = paints.get(id)
  return [
    {
      n: key.n,
      gap: echo.ts - key.ts,
      parts,
      main: split(key.ts, echo.ts),
      paint: paint ? paint.ts - echo.ts : undefined
    }
  ]
})

const slow = rows.filter((r) => r.gap > SLOW * 1000)
console.log(
  `keys: ${rows.length}, gap p50 ${ms(
    pct(
      rows.map((r) => r.gap),
      50
    )
  )} ms, p95 ${ms(
    pct(
      rows.map((r) => r.gap),
      95
    )
  )} ms, over ${SLOW} ms: ${slow.length}`
)

for (const [title, set] of [
  ['all keys', rows],
  [`keys over ${SLOW} ms`, slow]
]) {
  if (!set.length) continue
  console.log(`\n== ${title} (${set.length}), mean ms per key`)
  const gap = mean(set.map((r) => r.gap))
  console.log(`gap ${ms(gap)}`)
  for (const label of Object.keys(set[0].parts)) {
    const values = set.map((r) => r.parts[label] ?? 0)
    console.log(
      `  ${label.padEnd(38)} ${ms(mean(values)).padStart(7)}  (${((100 * mean(values)) / gap).toFixed(0)}%)  p95 ${ms(pct(values, 95))}  min ${ms(Math.min(...values))}`
    )
  }
  console.log('  renderer main thread during the gap:')
  for (const category of CATEGORIES) {
    const value = mean(set.map((r) => r.main[category]))
    console.log(
      `    ${category.padEnd(22)} ${ms(value).padStart(7)}  (${((100 * value) / gap).toFixed(0)}%)`
    )
  }
  const painted = set.map((r) => r.paint).filter((v) => v !== undefined)
  if (painted.length)
    console.log(
      `  parsed -> next frame (not in the gap): ${ms(mean(painted))} mean, p95 ${ms(pct(painted, 95))}`
    )
}

const from = rows[0] && keys.get(`${echoPty}:${rows[0].n}`).ts
const to = echoes.get(`${echoPty}:${rows[rows.length - 1].n}`).ts
const whole = split(from, to)
console.log(
  `\n== renderer main thread over the whole run (${((to - from) / 1e6).toFixed(1)} s), share`
)
for (const category of CATEGORIES)
  console.log(`  ${category.padEnd(22)} ${((100 * whole[category]) / (to - from)).toFixed(1)}%`)

const tasks = spans.filter((s) => /RunTask$/.test(s.name) && s.end > from && s.start < to)
const long = []
let end = 0
for (const t of tasks) {
  if (t.start >= end && t.end - t.start > 50_000) long.push(t)
  if (t.end - t.start > 50_000) end = Math.max(end, t.end)
}
console.log(`\n== main-thread tasks over 50 ms: ${long.length}`)
for (const t of long.sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, 5)) {
  const parts = Object.entries(split(t.start, t.end))
    .filter(([, v]) => v > 2000)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${ms(v)}`)
  console.log(`  ${ms(t.end - t.start)} ms: ${parts.join(', ')}`)
}

const styles = events.filter(
  (e) => e.name === 'UpdateLayoutTree' && onMain(e) && e.ts >= from && e.ts < to && e.dur > 0
)
if (styles.length) {
  const elements = styles.map((e) => e.args?.elementCount).filter((n) => n !== undefined)
  console.log(
    `\n== style recalculations: ${styles.length} (${(styles.length / ((to - from) / 1e6)).toFixed(0)}/s), ms p50 ${ms(
      pct(
        styles.map((e) => e.dur),
        50
      )
    )}, p95 ${ms(
      pct(
        styles.map((e) => e.dur),
        95
      )
    )}, elements p50 ${pct(elements, 50)}`
  )
}

/* ---- Bytes in flight: sent by the host, not yet parsed by xterm ---- */

if (host.chunks.length && parsedChunks.size) {
  const parsedAt = new Map([...parsedChunks.values()].map((m) => [`${m.pty}:${m.n}`, m.ts]))
  const timeline = []
  const delays = []
  const prev = new Map()
  for (const c of host.chunks) {
    const bytes = c.seq - (prev.get(c.pty) ?? c.seq)
    prev.set(c.pty, c.seq)
    const done = parsedAt.get(`${c.pty}:${c.seq}`)
    if (!bytes || done === undefined || c.us < from || c.us > to) continue
    timeline.push([c.us, c.pty, bytes], [done, c.pty, -bytes])
    delays.push(done - c.us)
  }
  timeline.sort((a, b) => a[0] - b[0])
  const own = new Map()
  let total = 0
  let peakOwn = 0
  let peakTotal = 0
  const atSend = []
  for (const [, pty, bytes] of timeline) {
    own.set(pty, (own.get(pty) ?? 0) + bytes)
    total += bytes
    peakOwn = Math.max(peakOwn, own.get(pty))
    peakTotal = Math.max(peakTotal, total)
    if (bytes > 0) atSend.push(total)
  }
  const kib = (b) => (b / 1024).toFixed(0)
  console.log(`\n== streamer output in flight (host send -> xterm parsed), ${delays.length} chunks`)
  console.log(
    `  delay ms: p50 ${ms(pct(delays, 50))}, p95 ${ms(pct(delays, 95))}, max ${ms(Math.max(...delays))}`
  )
  console.log(`  one PTY, peak: ${kib(peakOwn)} KiB (S-6 cap: 512 KiB)`)
  console.log(
    `  all PTYs, peak: ${kib(peakTotal)} KiB (S-6 cap: 8192 KiB); p50 ${kib(pct(atSend, 50))}, p95 ${kib(pct(atSend, 95))}`
  )
}
