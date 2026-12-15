#!/usr/bin/env node
/**
 * Keystroke-to-echo latency in the real app (spec 2026-12-09 typing path, S-1 AC-2, S-4b AC-22). Linux
 * only.
 *
 *   VITE_HARNU_ECHO_PROBE=1 npm run build:unpack
 *   node scripts/dev/echo-latency-live.mjs [--keys 200] [--streams 10] [--port 9447] [--binary <path>]
 *                                          [--max-load 10]
 *
 * It starts that build as a second instance with its own HOME and user data dir, and with
 * `--inspect` only: `--remote-debugging-port` would force dev mode and turn the GPU off, which is
 * not what the operator runs. It talks to the main process over the inspect protocol and reaches
 * the page through `webContents.debugger`.
 *
 * It opens `--streams` shells printing 4 KiB every 5 ms, plus one running
 * `tests/fixtures/echo-token.mjs`, and types into that one in three runs of `--keys` keys each, at
 * intervals drawn between 20 and 150 ms:
 *
 *   ac2     the baseline run: keys sent with `Input.dispatchKeyEvent` from main.
 *   quiet   keys dispatched by the page itself, from a renderer timer, with main idle.
 *   busy    the same, while main runs a 500 ms busy loop every second. Main only runs the loop and
 *           records each stall (`Date.now()` at its start and its end): a loop that also typed would
 *           delay the keys out of the stall it is meant to measure.
 *
 * The gap is between the probe's two marks: the n-th key handed to the PTY and the n-th echo token
 * parsed by xterm. It does not include the time a key waits in the page before xterm handles it, nor
 * the paint after the echo. Stalls and keys are put on the epoch before they are compared (main's
 * `Date.now()` against the page's `performance.timeOrigin + startTime`); a latency stays a difference
 * on the page's clock. The classification is `echo-latency-stalls.mjs`.
 *
 * With the data port on, a key never passes through main's `pty:write`, so the operator flag is read
 * from the host's notes, which a probe build keeps in main (`__harnuPtyLinkProbe`). The script fails
 * unless the link is active: before each run an unmeasured key must leave its key mark, a note with
 * the operator flag and its echo, with main relaying no `pty:data` for that PTY meanwhile. The run
 * then pairs exactly the `--keys` keys after it. The busy run needs at least 60 keys sent inside a
 * stall, and fails if the p95 of those keys is more than 20 ms over the quiet run's.
 *
 * The window appears on screen for the run; nothing is typed on the real keyboard.
 */
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, nodeTarget, sleep } from './liveness-bench/cdp.mjs'
import {
  MAX_DELTA_MS,
  MIN_STALLED_KEYS,
  busyRunDelta,
  percentile,
  placeKeys
} from './echo-latency-stalls.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const STREAM = path.join(ROOT, 'tests/fixtures/stream-output.mjs')
const ECHO = path.join(ROOT, 'tests/fixtures/echo-token.mjs')
const STORE = `document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('sessions')`

function option(name, fallback) {
  const at = process.argv.indexOf(name)
  return at === -1 ? fallback : process.argv[at + 1]
}

const KEYS = Number(option('--keys', 200))
const STREAMS = Number(option('--streams', 10))
const PORT = Number(option('--port', 9447))
const BINARY = path.resolve(option('--binary', path.join(ROOT, 'dist/linux-unpacked/harnu')))
/** A measured run waits until the one-minute load average is under this. */
const MAX_LOAD = Number(option('--max-load', 10))

/** The same 20-150 ms intervals on every run. */
function intervals(count) {
  let seed = 0x7696
  return Array.from({ length: count }, () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return 20 + Math.round((((t ^ (t >>> 14)) >>> 0) / 4294967296) * 130)
  })
}

/** The environment of an instance that shares nothing with the operator's own Harnu. */
function isolatedEnv(home) {
  const env = { ...process.env, HOME: home }
  for (const key of Object.keys(env)) {
    if (/^(CLAUDE|HARNU|CAPY|ELECTRON_|VITE_|npm_|XDG_(CONFIG|DATA|CACHE|STATE)_HOME)/.test(key)) {
      delete env[key]
    }
  }
  env.XAUTHORITY ??= path.join(os.homedir(), '.Xauthority')
  env.PATH = `${path.dirname(process.execPath)}:${env.PATH}`
  return env
}

async function until(what, read, ms = 30_000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try {
      const value = await read()
      if (value) return value
    } catch (error) {
      last = error
    }
    await sleep(200)
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ''}`)
}

/** Pids running `script` with `folder` as their directory: only the ones this run started. */
function processesIn(folder, script) {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return (
          readlinkSync(`/proc/${pid}/cwd`) === folder &&
          readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes(script)
        )
      } catch {
        return false
      }
    })
    .map(Number)
}

const bytesWritten = (pid) =>
  Number(/^wchar: (\d+)/m.exec(readFileSync(`/proc/${pid}/io`, 'utf8'))[1])

const loadAverage = () =>
  os
    .loadavg()
    .map((n) => n.toFixed(2))
    .join(' ')

async function main() {
  if (!existsSync(BINARY)) throw new Error(`no build at ${BINARY}`)
  if (await nodeTarget(PORT).catch(() => null)) {
    throw new Error(`port ${PORT} already answers: something else is being inspected there`)
  }
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'harnu-echo-')))
  const home = path.join(scratch, 'home')
  const folder = path.join(scratch, 'project')
  const userData = path.join(scratch, 'user-data')
  for (const dir of [home, folder, userData]) mkdirSync(dir)
  const log = openSync(path.join(scratch, 'app.log'), 'a')

  const app = spawn(
    BINARY,
    [`--user-data-dir=${userData}`, `--inspect=${PORT}`, '--no-sandbox', folder],
    { env: isolatedEnv(home), detached: true, stdio: ['ignore', log, log] }
  )
  let exited = false
  app.on('exit', () => (exited = true))
  let node
  try {
    const target = await until('the inspector', () => nodeTarget(PORT))
    node = await connect(target.webSocketDebuggerUrl)

    const mainEval = async (expression) => {
      const r = await node.send('Runtime.evaluate', {
        expression,
        includeCommandLineAPI: true,
        awaitPromise: true,
        returnByValue: true
      })
      if (r.error) throw new Error(r.error.message)
      const failure = r.result?.exceptionDetails
      if (failure) throw new Error(failure.exception?.description ?? failure.text)
      return r.result?.result?.value
    }
    // The inspector answers before the main script's context exists.
    const inspected = await until('the main process', () => mainEval('process.pid'))
    if (inspected !== app.pid) {
      throw new Error(`port ${PORT} is inspecting pid ${inspected}, not the app (pid ${app.pid})`)
    }
    /** `body` runs in main with `win` and `wc` (the window's webContents). */
    const inMain = (body) =>
      mainEval(
        `(() => { const { BrowserWindow } = require('electron'); const win = BrowserWindow.getAllWindows()[0]; const wc = win.webContents; return (async () => { ${body} })() })()`
      )
    const page = (expression) =>
      inMain(
        `const r = await wc.debugger.sendCommand('Runtime.evaluate', { expression: ${JSON.stringify(expression)}, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value`
      )

    await until('the window', () => inMain('return !wc.isLoading()'))
    await inMain(`if (!wc.debugger.isAttached()) wc.debugger.attach('1.3'); return true`)
    await until('the folder in the sidebar', () =>
      page(`${STORE}.folders.some((f) => f.path === ${JSON.stringify(folder)})`)
    )
    await inMain('win.show(); win.focus(); return true')

    const openShell = async (command) => {
      const id = await page(
        `${STORE}.createFolderTerminal(${JSON.stringify(folder)}, { cmd: 'bash', args: ['--norc'] })`
      )
      const ptyId = await until('a shell', () =>
        page(`window.api.ptyIdForSession(${JSON.stringify(id)})`)
      )
      await sleep(500)
      // Written past the page's key handling, so setting the run up counts as no keystroke.
      await page(
        `window.api.ptyWrite(${JSON.stringify(ptyId)}, ${JSON.stringify(`${command}\r`)}); true`
      )
      return ptyId
    }
    for (let i = 0; i < STREAMS; i++) await openShell(`'${process.execPath}' '${STREAM}'`)
    const echoPty = await openShell(`'${process.execPath}' '${ECHO}'`)
    await until('the echo program (is this build made with VITE_HARNU_ECHO_PROBE=1?)', () =>
      page(`performance.getEntriesByName('harnu-echo:${echoPty}:0').length > 0`)
    )
    const streamers = await until(`${STREAMS} streaming shells`, () => {
      const pids = processesIn(folder, STREAM)
      return pids.length === STREAMS && { pids }
    })
    await sleep(3000)

    const focused = await page(
      `(() => { const boxes = [...document.querySelectorAll('.xterm-helper-textarea')].filter((t) => t.closest('.xterm').getBoundingClientRect().width > 0); if (boxes.length !== 1) return boxes.length + ' terminals on screen'; boxes[0].focus(); return document.activeElement === boxes[0] ? 'ok' : 'focus refused' })()`
    )
    if (focused !== 'ok') throw new Error(`cannot type: ${focused}`)
    const state = () =>
      page(
        `({ visibility: document.visibilityState, webgl: [...document.querySelectorAll('.xterm canvas')].filter((c) => { const gl = c.getContext('webgl2'); return gl !== null && !gl.isContextLost() }).length })`
      )
    const before = await state()
    const build = await mainEval(
      `(() => { const { app } = require('electron'); return { version: app.getVersion(), packaged: app.isPackaged, debugPort: process.argv.some((a) => a.includes('--remote-debugging-port')) } })()`
    )

    const echoMark = (n) => `harnu-echo:${echoPty}:${n}`
    const keyMark = (n) => `harnu-key:${echoPty}:${n}`
    const probe = async () =>
      JSON.parse(
        (await mainEval(`JSON.stringify(globalThis.__harnuPtyLinkProbe ?? null)`)) ?? 'null'
      )
    if (!(await probe())) throw new Error('no probe in main: build with VITE_HARNU_ECHO_PROBE=1')
    /** The host's notes of the keys typed into the echo program: what main heard of the port. */
    const keyNotes = async () => {
      const state = await probe()
      return {
        notes: state.wrote.filter((w) => w.id === echoPty && w.data === 'a'),
        relayed: state.relayed[echoPty] ?? 0
      }
    }
    const keyMarkCount = () =>
      page(
        `performance.getEntriesByType('mark').filter((m) => m.name.startsWith('harnu-key:${echoPty}:')).length`
      )

    /**
     * The page's own typing, from a renderer timer: a `keydown` (xterm reads `keyCode`; a `keypress`
     * as well would write the key twice) and a `keyup`.
     */
    const startPageTyping = (delays) =>
      page(`(() => {
        const box = document.activeElement
        if (!box || !box.classList.contains('xterm-helper-textarea')) throw new Error('no terminal focused')
        const fire = (type, code) => {
          const ev = new KeyboardEvent(type, { key: 'a', code: 'KeyA', bubbles: true, cancelable: true })
          for (const name of ['keyCode', 'which']) Object.defineProperty(ev, name, { value: code })
          box.dispatchEvent(ev)
        }
        const send = () => { fire('keydown', 65); fire('keyup', 65) }
        window.__harnuTyping = { done: false, sent: 0 }
        ;(async () => {
          for (const ms of ${JSON.stringify(delays)}) {
            await new Promise((r) => setTimeout(r, ms))
            send()
            window.__harnuTyping.sent++
          }
          window.__harnuTyping.done = true
        })()
        return true
      })()`)
    const typeOneFromPage = () => startPageTyping([0])
    const typeFromMain = (delays) =>
      inMain(
        `for (const ms of ${JSON.stringify(delays)}) { await new Promise((r) => setTimeout(r, ms)); const key = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 }; await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', text: 'a', unmodifiedText: 'a', ...key }); await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...key }) } return true`
      )
    const typeOneFromMain = () => typeFromMain([0])

    /** Main loops 500 ms every second and writes down each stall; `stop()` returns them. */
    const startStalls = () =>
      mainEval(
        `(() => { const stalls = (globalThis.__harnuStalls = []); let stopped = false; const tick = () => { if (stopped) return; const start = Date.now(); while (Date.now() - start < 500); stalls.push({ start, end: Date.now() }); setTimeout(tick, 500) }; globalThis.__harnuStallStop = () => { stopped = true; return stalls }; setTimeout(tick, 100); return true })()`
      )
    const stopStalls = () => mainEval(`globalThis.__harnuStallStop()`)

    const waitForLoad = async () => {
      const end = Date.now() + 10 * 60_000
      while (os.loadavg()[0] >= MAX_LOAD) {
        if (Date.now() > end) throw new Error(`load average stayed at or above ${MAX_LOAD}`)
        await sleep(5000)
      }
    }

    /**
     * One run. An unmeasured key first: it must leave its key mark, its echo and a note with the operator
     * flag, with no `pty:data` relayed by main, or the link is not carrying the typing. Then exactly
     * `KEYS` keys, paired by number from the marks the first key left.
     */
    const measure = async (name, { drive, driveOne, busy, delays }) => {
      await waitForLoad()
      const noteBefore = await keyNotes()
      const first = (await keyMarkCount()) + 1
      await driveOne()
      await until(`the key mark and echo of an unmeasured key (${name})`, () =>
        page(
          `performance.getEntriesByName('${keyMark(first)}').length > 0 && performance.getEntriesByName('${echoMark(first)}').length > 0`
        )
      )
      const probed = await until(
        `the host's note of the unmeasured key (${name})`,
        async () => {
          const now = await keyNotes()
          return now.notes.length > noteBefore.notes.length && now
        },
        5000
      ).catch(() => {
        throw new Error(
          `${name}: no host note for the first key: the data link is not active, so the typing is on the IPC route`
        )
      })
      if (!probed.notes.at(-1).operator)
        throw new Error(`${name}: the first key had no operator flag`)
      if (probed.relayed !== noteBefore.relayed) {
        throw new Error(
          `${name}: main relayed pty:data while the first key echoed: the echo did not come over the port`
        )
      }
      await sleep(300)

      const base = await keyMarkCount()
      const notesAtStart = (await keyNotes()).notes.length
      const relayedAtStart = (await keyNotes()).relayed
      const loadBefore = loadAverage()
      if (busy) await startStalls()
      const started = Date.now()
      let stalls = []
      try {
        await drive(delays)
        await until(
          `the last echo (${name})`,
          () => page(`performance.getEntriesByName('${echoMark(base + KEYS)}').length > 0`),
          60_000
        )
      } finally {
        if (busy) stalls = await stopStalls()
      }
      const seconds = (Date.now() - started) / 1000
      const loadAfter = loadAverage()
      const end = await keyNotes()
      const notes = end.notes.slice(notesAtStart)
      const flagged = notes.filter((w) => w.operator).length
      if (notes.length !== KEYS || flagged !== KEYS) {
        throw new Error(
          `${name}: main's notes hold ${notes.length} of ${KEYS} keys, ${flagged} with the operator flag`
        )
      }
      if (end.relayed !== relayedAtStart) {
        throw new Error(
          `${name}: main relayed ${end.relayed - relayedAtStart} pty:data of the echo PTY during the run`
        )
      }
      const { origin, marks } = await page(
        `({ origin: performance.timeOrigin, marks: performance.getEntriesByType('mark').filter((m) => m.name.startsWith('harnu-')).map((m) => [m.name, m.startTime]) })`
      )
      const byName = new Map(marks)
      const gaps = []
      const keyTimes = []
      for (let n = base + 1; n <= base + KEYS; n++) {
        const key = byName.get(keyMark(n))
        const echo = byName.get(echoMark(n))
        if (key === undefined || echo === undefined) {
          throw new Error(`${name}: key ${n} has no ${key === undefined ? 'key' : 'echo'} mark`)
        }
        if (echo <= key)
          throw new Error(`${name}: the echo of key ${n} is not after the key: marks misaligned`)
        gaps.push(echo - key)
        keyTimes.push(key)
      }
      if (byName.has(keyMark(base + KEYS + 1))) throw new Error(`${name}: more key marks than keys`)
      const inStall = placeKeys({ timeOrigin: origin, marks: keyTimes, stalls }).map(
        (k) => k.inStall
      )
      return { name, gaps, inStall, stalls, seconds, loadBefore, loadAfter, flagged }
    }

    const written = streamers.pids.map(bytesWritten)
    const ac2 = await measure('ac2', {
      drive: typeFromMain,
      driveOne: typeOneFromMain,
      delays: intervals(KEYS)
    })
    const pageRun = (busy) => ({
      drive: async (delays) => {
        await startPageTyping(delays)
        await until('the page to finish typing', () => page(`window.__harnuTyping.done`), 120_000)
      },
      driveOne: typeOneFromPage,
      busy,
      delays: intervals(KEYS)
    })
    const quiet = await measure('quiet', pageRun(false))
    const busy = await measure('busy', pageRun(true))
    const after = await state()
    if (build.debugPort || !build.packaged) throw new Error('the instance runs in dev mode')
    if (!before.webgl || !after.webgl) throw new Error('no live WebGL context')
    if (before.visibility !== 'visible' || after.visibility !== 'visible') {
      throw new Error('the window was hidden, so its timers were throttled')
    }
    const seconds = ac2.seconds + quiet.seconds + busy.seconds
    const rates = streamers.pids.map((pid, i) => (bytesWritten(pid) - written[i]) / 1024 / seconds)
    rates.sort((a, b) => a - b)
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8'
    }).trim()
    const stats = (list) => {
      const sorted = [...list].sort((a, b) => a - b)
      return `p50 ${percentile(sorted, 50).toFixed(1)}, p95 ${percentile(sorted, 95).toFixed(1)}, min ${sorted[0].toFixed(1)}, max ${sorted[sorted.length - 1].toFixed(1)}`
    }
    console.log(`build: Harnu ${build.version} at ${sha}, packaged, is.dev=false`)
    console.log(
      `machine: ${os.cpus().length} x ${os.cpus()[0].model}, ${Math.round(os.totalmem() / 2 ** 30)} GiB, Linux ${os.release()}`
    )
    console.log(`live WebGL contexts: ${after.webgl}`)
    console.log(
      STREAMS
        ? `streaming shells: ${STREAMS}, each wrote ${rates[0].toFixed(0)} to ${rates[rates.length - 1].toFixed(0)} KiB/s while typing`
        : 'streaming shells: 0'
    )
    console.log(
      'data link: active (every run: a host note with the operator flag per key, no pty:data relayed by main)'
    )
    for (const run of [ac2, quiet, busy]) {
      console.log(
        `${run.name}: load average ${run.loadBefore} before, ${run.loadAfter} after, ${run.seconds.toFixed(1)} s`
      )
      console.log(
        `${run.name}: keys ${KEYS} typed, ${run.gaps.length} echoed, ${run.flagged}/${KEYS} reached main's notes with the operator flag`
      )
      console.log(`${run.name}: gap (ms): ${stats(run.gaps)}`)
    }
    const delta = busyRunDelta({ gaps: busy.gaps, inStall: busy.inStall, quiet: quiet.gaps })
    const stallMs = busy.stalls.map((s) => s.end - s.start)
    console.log(
      `busy: ${busy.stalls.length} stalls of main (${Math.min(...stallMs)} to ${Math.max(...stallMs)} ms), ${delta.stalled} of ${KEYS} keys sent inside one`
    )
    const outside = busy.gaps.filter((_, i) => !busy.inStall[i])
    if (outside.length)
      console.log(`busy: keys outside a stall (${outside.length}): ${stats(outside)}`)
    const inside = busy.gaps.filter((_, i) => busy.inStall[i])
    console.log(`busy: keys inside a stall (${inside.length}): ${stats(inside)}`)
    console.log(
      `rule: p95 of keys inside a stall ${delta.stalledP95.toFixed(1)} - quiet p95 ${delta.quietP95.toFixed(1)} = ${delta.delta.toFixed(1)} ms (at most ${MAX_DELTA_MS})`
    )
    if (!delta.enough) {
      throw new Error(
        `only ${delta.stalled} keys were sent inside a stall (at least ${MIN_STALLED_KEYS})`
      )
    }
    console.log(delta.delta <= MAX_DELTA_MS ? 'verdict: within the rule' : 'verdict: OVER the rule')
    if (delta.delta > MAX_DELTA_MS) process.exitCode = 1
  } catch (error) {
    const tail = readFileSync(path.join(scratch, 'app.log'), 'utf8').split('\n').slice(-15)
    console.error(tail.join('\n'))
    throw error
  } finally {
    if (node) {
      // Quitting kills the shells it spawned (`before-quit`).
      node.send('Runtime.evaluate', {
        expression: `require('electron').app.quit()`,
        includeCommandLineAPI: true
      })
      for (let i = 0; i < 50 && !exited; i++) await sleep(200)
      node.close()
    }
    // Whatever is left of this run only: the app's own process group, then its shells.
    if (!exited) {
      process.kill(-app.pid, 'SIGKILL')
      for (let i = 0; i < 25 && !exited; i++) await sleep(200)
    }
    for (const pid of [...processesIn(folder, STREAM), ...processesIn(folder, ECHO)]) {
      process.kill(pid, 'SIGKILL')
    }
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

await main()
process.exit(process.exitCode ?? 0)
