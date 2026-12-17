#!/usr/bin/env node
/**
 * Keystroke-to-echo latency in the real app (spec 2026-12-09 typing path, S-1 AC-2, S-4b AC-22, S-5c AC-30).
 * Linux only.
 *
 *   VITE_HARNU_ECHO_PROBE=1 npm run build:unpack
 *   node scripts/dev/echo-latency-live.mjs [--keys 200] [--streams 10] [--port 9447] [--binary <path>]
 *                                          [--max-load 10] [--width 2560] [--height 1440]
 *                                          [--layouts hidden,shown] [--runs ac2,quiet,busy] [--trace <file>]
 *
 * `--layouts` and `--runs` narrow what is measured (`ac2` always runs). `--trace` records a renderer trace
 * with CPU samples over the ac2 run, for `echo-trace-split.mjs`; tracing slows the app, so never quote the
 * latencies of a traced run. With several layouts the file holds the last one.
 *
 * It starts that build as a second instance with its own HOME and user data dir, and with
 * `--inspect` only: `--remote-debugging-port` would force dev mode and turn the GPU off, which is
 * not what the operator runs. It talks to the main process over the inspect protocol and reaches
 * the page through `webContents.debugger`.
 *
 * It opens `--streams` helper-shell tabs printing 4 KiB every 5 ms, plus one folder terminal running
 * `tests/fixtures/echo-token.mjs`, and measures twice in the same window:
 *
 *   hidden  one tab group: the echo terminal in front, every streamer behind it.
 *   shown   one tab group each, so all of them are on screen.
 *
 * It fails unless main's copy of the output shows that only the echo PTY was delivered to the window in the
 * hidden layout and every one of them in the shown layout, and that each streamer kept writing. A helper
 * shell, not a folder terminal, streams because a folder terminal is screen mode, which is never hidden.
 * `--hide-off` runs with `HARNU_PTY_HIDE=0` and expects every PTY delivered in both layouts;
 * `--layout hidden|shown` measures one of them.
 *
 * In each layout it types into the echo terminal in three runs of `--keys` keys each, at intervals drawn
 * between 20 and 150 ms:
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
 * The window appears on the display the script is run on (a virtual one will do, if it is large enough for
 * one terminal per tab group); nothing is typed on the real keyboard. The GL renderer is printed: a software
 * one makes the shown layout's numbers much worse than a real GPU would.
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
const PINIA = `document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s`
const STORE = `${PINIA}.get('sessions')`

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
const WIDTH = Number(option('--width', 2560))
const HEIGHT = Number(option('--height', 1440))
/** `--layouts hidden,shown` narrows what is measured; `--layout hidden|shown` measures one of the two. */
const LAYOUTS = option('--layouts', STREAMS ? 'hidden,shown' : 'shown')
  .split(',')
  .filter((kind) => kind === option('--layout', kind))
/** `--hide-off` runs the app with `HARNU_PTY_HIDE=0`, for a comparison: every PTY is then delivered. */
const HIDE_OFF = process.argv.includes('--hide-off')
const RUNS = option('--runs', 'ac2,quiet,busy').split(',')
const TRACE = option('--trace', '')
const TRACE_CATEGORIES = [
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'blink.user_timing',
  'toplevel',
  'v8.execute',
  'disabled-by-default-v8.cpu_profiler'
]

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
  if (HIDE_OFF) env.HARNU_PTY_HIDE = '0'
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

/** Equal shares for `nodes` side by side (`row`) or one above the other (`column`). */
function chain(nodes, direction, id) {
  if (nodes.length === 1) return nodes[0]
  return {
    type: 'split',
    id,
    direction,
    ratio: 1 / nodes.length,
    first: nodes[0],
    second: chain(nodes.slice(1), direction, `${id}+`)
  }
}

/**
 * The folder's tab layout with `front` and `behind`: `hidden` puts them all in one group with `front` in
 * front, `shown` gives each its own group, in a grid of four columns.
 */
function arrange(kind, tabs, front, behind) {
  const ids = [front, ...behind]
  const group = (id, tabOrder) => ({ id, tabOrder, activeTabId: tabOrder[0], recentTabIds: [] })
  const lists = kind === 'hidden' ? [ids] : ids.map((id) => [id])
  const groups = Object.fromEntries(
    lists.map((list, i) => [`g-${i + 1}`, group(`g-${i + 1}`, list)])
  )
  const leaves = lists.map((_, i) => ({ type: 'group', groupId: `g-${i + 1}` }))
  const rows = []
  for (let i = 0; i < leaves.length; i += 4) {
    rows.push(chain(leaves.slice(i, i + 4), 'row', `s-row-${i}`))
  }
  return {
    version: 1,
    root: chain(rows, 'column', 's-col'),
    groups,
    tabs: Object.fromEntries(ids.map((id) => [id, tabs[id]])),
    activeGroupId: 'g-1'
  }
}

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
    await inMain(`win.show(); win.setSize(${WIDTH}, ${HEIGHT}); win.focus(); return true`)
    await sleep(500)

    const shellCommand = `{ cmd: 'bash', args: ['--norc'] }`
    const ptyIds = () => page(`window.api.ptyIds()`)
    // Written past the page's key handling, so setting the run up counts as no keystroke.
    const run = async (ptyId, command) => {
      await sleep(500)
      await page(
        `window.api.ptyWrite(${JSON.stringify(ptyId)}, ${JSON.stringify(`${command}\r`)}); true`
      )
    }
    const openStreamer = async () => {
      const before = new Set(await ptyIds())
      const paneId = await page(
        `${PINIA}.get('helpers').addShellHelper(${JSON.stringify(folder)}, ${JSON.stringify(folder)}, { command: ${shellCommand} })`
      )
      const ptyId = await until('a helper shell', async () =>
        (await ptyIds()).find((id) => !before.has(id))
      )
      await run(ptyId, `'${process.execPath}' '${STREAM}'`)
      return { paneId, ptyId }
    }
    // The echo terminal first: helper tabs need a folder that is on screen.
    const echoSession = await page(
      `${STORE}.createFolderTerminal(${JSON.stringify(folder)}, ${shellCommand})`
    )
    const echoPty = await until('the echo shell', () =>
      page(`window.api.ptyIdForSession(${JSON.stringify(echoSession)})`)
    )
    await run(echoPty, `'${process.execPath}' '${ECHO}'`)
    const shells = []
    for (let i = 0; i < STREAMS; i++) shells.push(await openStreamer())
    await until('the echo program (is this build made with VITE_HARNU_ECHO_PROBE=1?)', () =>
      page(`performance.getEntriesByName('harnu-echo:${echoPty}:0').length > 0`)
    )
    const streamers = await until(`${STREAMS} streaming shells`, () => {
      const pids = processesIn(folder, STREAM)
      return pids.length === STREAMS && { pids }
    })
    const state = () =>
      page(
        `({ visibility: document.visibilityState, window: innerWidth + 'x' + innerHeight, webgl: [...document.querySelectorAll('.xterm canvas')].filter((c) => { const gl = c.getContext('webgl2'); return gl !== null && !gl.isContextLost() }).length })`
      )
    const painting = () =>
      page(
        `new Promise((r) => { requestAnimationFrame(() => r(true)); setTimeout(() => r(false), 2000) })`
      )
    const terminalsOnScreen = () =>
      page(
        `[...document.querySelectorAll('.xterm')].filter((x) => { const b = x.getBoundingClientRect(); return b.width > 0 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1 }).length`
      )
    /**
     * Focuses the echo terminal by its PTY id: the session tab whose PTY that is names the group, and the
     * group holds its terminal, the one outside a helper pane.
     */
    const focusEcho = () =>
      page(
        `(async () => {
          const layout = ${PINIA}.get('tabs').layoutOf(${JSON.stringify(folder)})
          let tab
          for (const [id, t] of Object.entries(layout.tabs)) {
            if (t.kind === 'session' && (await window.api.ptyIdForSession(t.target)) === ${JSON.stringify(echoPty)}) tab = id
          }
          const group = Object.values(layout.groups).find((g) => g.activeTabId === tab)
          if (!group) return 'the echo PTY is in front of no group'
          const boxes = [...document.querySelectorAll('[data-group-id="' + CSS.escape(group.id) + '"] .xterm-helper-textarea')]
            .filter((t) => !t.closest('[data-tab-pane]') && t.closest('.xterm').getBoundingClientRect().width > 0)
          if (boxes.length !== 1) return boxes.length + ' terminals of the echo PTY on screen'
          boxes[0].focus()
          const b = boxes[0].closest('.xterm').getBoundingClientRect()
          return document.activeElement === boxes[0] ? 'ok ' + Math.round(b.width) + 'x' + Math.round(b.height) : 'focus refused'
        })()`
      )
    const setLayout = async (kind) => {
      const tabs = `${PINIA}.get('tabs')`
      const now = await page(
        `JSON.parse(JSON.stringify(${tabs}.layoutOf(${JSON.stringify(folder)}).tabs))`
      )
      const front = Object.keys(now).find(
        (id) => now[id].kind === 'session' && now[id].target === echoSession
      )
      const behind = shells.map((shell) => shell.paneId)
      const missing = [front, ...behind].filter((id) => !id || !now[id])
      if (missing.length) throw new Error(`no tab for ${missing.join(', ')}`)
      const layout = arrange(kind, now, front, behind)
      await page(
        `${tabs}.update(${JSON.stringify(folder)}, () => (${JSON.stringify(layout)})); true`
      )
      const expected = kind === 'hidden' ? 1 : STREAMS + 1
      await until(`${expected} terminals on screen (${kind})`, async () => {
        return (await terminalsOnScreen()) === expected
      })
    }

    const build = await mainEval(
      `(() => { const { app } = require('electron'); return { version: app.getVersion(), packaged: app.isPackaged, debugPort: process.argv.some((a) => a.includes('--remote-debugging-port')) } })()`
    )
    const renderer = await page(
      `(() => { const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return 'no webgl2'; const info = gl.getExtension('WEBGL_debug_renderer_info'); const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER); gl.getExtension('WEBGL_lose_context')?.loseContext(); return name })()`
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

    /**
     * Main's copy of each PTY's output over a layout's runs: the window was sent the chunks of exactly
     * `expected`, and every streamer's output kept arriving.
     */
    const checkDelivery = (kind, before, after) => {
      const delta = (id) => ({
        delivered: (after[id]?.delivered ?? 0) - (before[id]?.delivered ?? 0),
        hidden: (after[id]?.hidden ?? 0) - (before[id]?.hidden ?? 0)
      })
      const expected = new Set([
        echoPty,
        ...(kind === 'shown' || HIDE_OFF ? shells.map((shell) => shell.ptyId) : [])
      ])
      for (const id of Object.keys(after)) {
        const { delivered, hidden } = delta(id)
        if (!expected.has(id) && delivered) {
          throw new Error(`${kind}: ${delivered} chunks of ${id}, out of sight, reached the window`)
        }
        if (expected.has(id) && hidden) {
          throw new Error(
            `${kind}: ${hidden} chunks of ${id}, on screen, were kept from the window`
          )
        }
      }
      for (const id of expected) {
        if (!delta(id).delivered) throw new Error(`${kind}: no chunk of ${id} reached the window`)
      }
      const total = (list) => list.reduce((sum, n) => sum + n, 0)
      for (const { ptyId } of shells) {
        const { delivered, hidden } = delta(ptyId)
        if (!delivered && !hidden) throw new Error(`${kind}: the streamer ${ptyId} wrote nothing`)
      }
      const chunks = shells.map((shell) => delta(shell.ptyId))
      return `delivery: echo ${delta(echoPty).delivered} chunks delivered, 0 kept; streamers ${total(chunks.map((c) => c.delivered))} delivered, ${total(chunks.map((c) => c.hidden))} kept`
    }

    const pageRun = (busy) => ({
      drive: async (delays) => {
        await startPageTyping(delays)
        await until('the page to finish typing', () => page(`window.__harnuTyping.done`), 120_000)
      },
      driveOne: typeOneFromPage,
      busy,
      delays: intervals(KEYS)
    })
    /**
     * Over the page's debugger session, which answers with JSON events: `contentTracing` writes the
     * Perfetto protobuf format. `require` is only in scope before the first `await`.
     */
    const startTrace = () =>
      inMain(
        `const events = (globalThis.__harnuTrace = []); globalThis.__harnuTraceDone = false; wc.debugger.on('message', (_e, method, params) => { if (method === 'Tracing.dataCollected') for (const e of params.value) events.push(e); if (method === 'Tracing.tracingComplete') globalThis.__harnuTraceDone = true }); await wc.debugger.sendCommand('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { recordMode: 'recordAsMuchAsPossible', includedCategories: ${JSON.stringify(TRACE_CATEGORIES)} } }); return true`
      )
    const stopTrace = (file) =>
      inMain(
        `const fs = require('fs'); await wc.debugger.sendCommand('Tracing.end'); while (!globalThis.__harnuTraceDone) await new Promise((r) => setTimeout(r, 200)); const events = globalThis.__harnuTrace; const fd = fs.openSync(${JSON.stringify(file)}, 'w'); fs.writeSync(fd, '['); for (let i = 0; i < events.length; i += 5000) fs.writeSync(fd, (i ? ',' : '') + events.slice(i, i + 5000).map((e) => JSON.stringify(e)).join(',')); fs.writeSync(fd, ']'); fs.closeSync(fd); globalThis.__harnuTrace = null; return true`
      )

    const results = []
    for (const kind of LAYOUTS) {
      await setLayout(kind)
      await sleep(3000)
      const focused = await focusEcho()
      if (!focused.startsWith('ok')) throw new Error(`cannot type: ${focused}`)
      if (!(await painting())) throw new Error('the window is not painting frames')
      const before = await state()
      const counts = (await probe()).copy
      const written = streamers.pids.map(bytesWritten)
      const began = Date.now()
      if (TRACE) await startTrace()
      const ac2 = await measure('ac2', {
        drive: typeFromMain,
        driveOne: typeOneFromMain,
        delays: intervals(KEYS)
      })
      if (TRACE) await stopTrace(path.resolve(TRACE))
      const quiet = RUNS.includes('quiet') ? await measure('quiet', pageRun(false)) : null
      const busy = RUNS.includes('busy') ? await measure('busy', pageRun(true)) : null
      const after = await state()
      const delivery = checkDelivery(kind, counts, (await probe()).copy)
      if (!before.webgl || !after.webgl) throw new Error('no live WebGL context')
      if (before.visibility !== 'visible' || after.visibility !== 'visible') {
        throw new Error('the window was hidden, so its timers were throttled')
      }
      const seconds = (Date.now() - began) / 1000
      const rates = streamers.pids.map(
        (pid, i) => (bytesWritten(pid) - written[i]) / 1024 / seconds
      )
      rates.sort((a, b) => a - b)
      if (STREAMS && !rates[0]) throw new Error(`${kind}: a streamer process wrote nothing`)
      results.push({ kind, ac2, quiet, busy, after, rates, delivery, echo: focused.slice(3) })
    }
    if (build.debugPort || !build.packaged) throw new Error('the instance runs in dev mode')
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
    console.log(`GL renderer: ${renderer}`)
    console.log(`hiding: ${HIDE_OFF ? 'off (HARNU_PTY_HIDE=0)' : 'on (HARNU_PTY_HIDE unset)'}`)
    console.log(
      'data link: active (every run: a host note with the operator flag per key, no pty:data relayed by main)'
    )
    let over = false
    const short = []
    for (const { kind, ac2, quiet, busy, after, rates, delivery, echo } of results) {
      console.log(
        `\n== ${kind}: window ${after.window}, echo terminal ${echo} px, ${after.webgl} live WebGL contexts`
      )
      console.log(delivery)
      console.log(
        STREAMS
          ? `streaming shells: ${STREAMS}, each wrote ${rates[0].toFixed(0)} to ${rates[rates.length - 1].toFixed(0)} KiB/s`
          : 'streaming shells: 0'
      )
      for (const run of [ac2, quiet, busy].filter(Boolean)) {
        console.log(
          `${run.name}: load average ${run.loadBefore} before, ${run.loadAfter} after, ${run.seconds.toFixed(1)} s`
        )
        console.log(
          `${run.name}: keys ${KEYS} typed, ${run.gaps.length} echoed, ${run.flagged}/${KEYS} reached main's notes with the operator flag`
        )
        console.log(`${run.name}: gap (ms): ${stats(run.gaps)}`)
      }
      if (!busy || !quiet) continue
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
      if (!delta.enough) short.push(`${kind}: ${delta.stalled}`)
      over ||= delta.delta > MAX_DELTA_MS
    }
    if (short.length) {
      throw new Error(
        `too few keys sent inside a stall (at least ${MIN_STALLED_KEYS}): ${short.join(', ')}`
      )
    }
    if (RUNS.includes('busy') && RUNS.includes('quiet'))
      console.log(over ? '\nverdict: OVER the rule' : '\nverdict: within the rule')
    if (over) process.exitCode = 1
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
