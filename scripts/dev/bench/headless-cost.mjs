#!/usr/bin/env node
/**
 * What one screen model per PTY costs (spec 2026-12-09 typing path, Problem; AC-3).
 *
 * For 1,000, 2,000 and 10,000 lines of scrollback, with `@xterm/headless` at 120 x 40:
 *   - memory per model once its scrollback is full, for plain and SGR-heavy output;
 *   - parser throughput, for the same two outputs;
 *   - 30 models in one process, 10 of them fed 200 KiB/s each: CPU (one core = 100 %) and the
 *     event-loop delay.
 *
 * Every measurement runs in its own child process, so one does not inherit another's heap.
 * Single-threaded; run it under `nice -n 19`.
 *
 *   node scripts/dev/bench/headless-cost.mjs [--seconds 30]
 */
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import os from 'node:os'
import headless from '@xterm/headless'

const { Terminal } = headless
const COLS = 120
const ROWS = 40
const SCROLLBACKS = [1000, 2000, 10000]
const KINDS = ['plain', 'sgr']
const MEMORY_MODELS = 10
const LOAD_MODELS = 30
const LOAD_FED = 10
const LOAD_BYTES_PER_SECOND = 200 * 1024
const LOAD_TICK_MS = 20
const THROUGHPUT_BYTES = 20 * 1024 * 1024
const MIB = 1024 * 1024

const WORDS = 'the quick brown fox jumps over the lazy dog and keeps running past it'.split(' ')

/** One output line: plain words, or the same words each in its own 256-colour attribute. */
function line(kind, n) {
  const words = []
  let width = 0
  for (let i = 0; width < 100; i++) {
    const word = WORDS[(n + i) % WORDS.length]
    width += word.length + 1
    words.push(kind === 'sgr' ? `\x1b[1;38;5;${(n + i * 7) % 256}m${word}\x1b[0m` : word)
  }
  return words.join(' ') + '\r\n'
}

/** At least `bytes` of output. */
function block(kind, bytes) {
  const lines = []
  for (let n = 0, size = 0; size < bytes; n++) {
    lines.push(line(kind, n))
    size += lines[n].length
  }
  return lines.join('')
}

const write = (term, data) => new Promise((resolve) => term.write(data, resolve))

function newModel(scrollback) {
  return new Terminal({ cols: COLS, rows: ROWS, scrollback, allowProposedApi: true })
}

/** Heap plus the typed arrays xterm keeps its cells in. */
function memoryNow() {
  globalThis.gc()
  globalThis.gc()
  const m = process.memoryUsage()
  return { held: m.heapUsed + m.arrayBuffers, rss: m.rss }
}

async function memoryRun(scrollback, kind) {
  // Half again more lines than the model keeps, so every line of its scrollback is in use.
  const lines = Math.ceil((scrollback + ROWS) * 1.5)
  const output = Array.from({ length: lines }, (_, n) => line(kind, n)).join('')
  const before = memoryNow()
  const models = []
  for (let i = 0; i < MEMORY_MODELS; i++) {
    const model = newModel(scrollback)
    await write(model, output)
    models.push(model)
  }
  const after = memoryNow()
  return {
    heldPerModelMiB: (after.held - before.held) / MEMORY_MODELS / MIB,
    rssPerModelMiB: (after.rss - before.rss) / MEMORY_MODELS / MIB,
    linesKept: models[0].buffer.active.length
  }
}

async function throughputRun(scrollback, kind) {
  const chunk = block(kind, 64 * 1024)
  const model = newModel(scrollback)
  const rounds = Math.ceil(THROUGHPUT_BYTES / chunk.length)
  const start = performance.now()
  for (let i = 0; i < rounds; i++) await write(model, chunk)
  const seconds = (performance.now() - start) / 1000
  return { mibPerSecond: (rounds * chunk.length) / MIB / seconds }
}

async function loadRun(scrollback, kind, seconds) {
  const models = Array.from({ length: LOAD_MODELS }, () => newModel(scrollback))
  const perTick = Math.round((LOAD_BYTES_PER_SECOND * LOAD_TICK_MS) / 1000)
  const chunk = block(kind, perTick).slice(0, perTick)
  const delay = monitorEventLoopDelay({ resolution: 1 })
  delay.enable()
  const cpu = process.cpuUsage()
  const start = performance.now()
  let sent = 0
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const elapsed = performance.now() - start
      if (elapsed >= seconds * 1000) {
        clearInterval(timer)
        resolve()
        return
      }
      // Catch up on late ticks, so the fed rate holds when the machine is busy.
      while (sent * LOAD_TICK_MS <= elapsed) {
        for (let i = 0; i < LOAD_FED; i++) models[i].write(chunk)
        sent++
      }
    }, LOAD_TICK_MS)
  })
  delay.disable()
  const used = process.cpuUsage(cpu)
  const wall = performance.now() - start
  return {
    cpuPercentOfOneCore: (used.user + used.system) / 1000 / wall / 0.01,
    // The histogram reports the gap between samples; the 1 ms resolution is not delay.
    loopDelayP99Ms: Math.max(0, delay.percentile(99) / 1e6 - 1),
    loopDelayMaxMs: Math.max(0, delay.max / 1e6 - 1),
    fedKiBPerSecondEach: (sent * chunk.length) / 1024 / (wall / 1000)
  }
}

function child(mode, scrollback, kind, seconds) {
  const self = fileURLToPath(import.meta.url)
  const out = execFileSync(
    process.execPath,
    ['--expose-gc', self, '--child', mode, String(scrollback), kind, String(seconds)],
    { encoding: 'utf8' }
  )
  return JSON.parse(out)
}

async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--child') {
    const [, mode, scrollback, kind, seconds] = args
    const run = { memory: memoryRun, throughput: throughputRun, load: loadRun }[mode]
    process.stdout.write(JSON.stringify(await run(Number(scrollback), kind, Number(seconds))))
    return
  }
  const at = args.indexOf('--seconds')
  const seconds = at === -1 ? 30 : Number(args[at + 1])
  const load = () =>
    os
      .loadavg()
      .map((n) => n.toFixed(2))
      .join(' ')
  console.log(`machine: ${os.cpus().length} x ${os.cpus()[0].model}, node ${process.version}`)
  console.log(`load average at start: ${load()}`)
  console.log('\n| scrollback | output | MiB held per model | MiB RSS per model | parse MiB/s |')
  console.log('| --- | --- | --- | --- | --- |')
  for (const scrollback of SCROLLBACKS) {
    for (const kind of KINDS) {
      const m = child('memory', scrollback, kind, 0)
      const t = child('throughput', scrollback, kind, 0)
      console.log(
        `| ${scrollback} | ${kind} | ${m.heldPerModelMiB.toFixed(1)} | ${m.rssPerModelMiB.toFixed(1)} | ${t.mibPerSecond.toFixed(0)} |`
      )
    }
  }
  console.log(
    `\n${LOAD_MODELS} models, ${LOAD_FED} fed ${LOAD_BYTES_PER_SECOND / 1024} KiB/s each, ${seconds} s per row`
  )
  console.log(
    '| scrollback | output | CPU (% of one core) | loop delay p99 (ms) | loop delay max (ms) | KiB/s each |'
  )
  console.log('| --- | --- | --- | --- | --- | --- |')
  for (const scrollback of SCROLLBACKS) {
    for (const kind of KINDS) {
      const l = child('load', scrollback, kind, seconds)
      console.log(
        `| ${scrollback} | ${kind} | ${l.cpuPercentOfOneCore.toFixed(1)} | ${l.loopDelayP99Ms.toFixed(1)} | ${l.loopDelayMaxMs.toFixed(1)} | ${l.fedKiBPerSecondEach.toFixed(0)} |`
      )
    }
  }
  console.log(`\nload average at end: ${load()}`)
}

await main()
