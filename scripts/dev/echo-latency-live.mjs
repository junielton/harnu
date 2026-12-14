#!/usr/bin/env node
/**
 * Keystroke-to-echo latency in the real app (spec 2026-12-09 typing path, S-1, AC-2). Linux only.
 *
 *   VITE_HARNU_ECHO_PROBE=1 npm run build:unpack
 *   node scripts/dev/echo-latency-live.mjs [--keys 200] [--streams 10] [--port 9447] [--binary <path>]
 *
 * It starts that build as a second instance with its own HOME and user data dir, and with
 * `--inspect` only: `--remote-debugging-port` would force dev mode and turn the GPU off, which is
 * not what the operator runs. It talks to the main process over the inspect protocol and reaches
 * the page through `webContents.debugger`.
 *
 * It opens `--streams` shells printing 4 KiB every 5 ms, plus one running
 * `tests/fixtures/echo-token.mjs`, and types into that one with `Input.dispatchKeyEvent`, at
 * intervals drawn between 20 and 150 ms. The gap is between the probe's two marks: the n-th key
 * handed to the PTY and the n-th echo token parsed by xterm. It does not include the time a key
 * waits in the page before xterm handles it, nor the paint after the echo.
 *
 * It also listens to `pty:write` in main and fails unless every typed key arrived there with the
 * `operator` flag, which is what sends its echo without the output coalesce (S-2).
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

/** Nearest-rank percentile. */
const percentile = (sorted, p) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]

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

    // A second listener beside the app's own: what main received for each write to the echo PTY.
    await inMain(
      `const writes = (globalThis.__harnuEchoWrites = []); require('electron').ipcMain.on('pty:write', (_e, id, data, operator) => { if (id === ${JSON.stringify(echoPty)}) writes.push({ data, operator: operator === true }) }); return true`
    )
    const loadBefore = loadAverage()
    const written = streamers.pids.map(bytesWritten)
    const started = Date.now()
    await inMain(
      `for (const ms of ${JSON.stringify(intervals(KEYS))}) { await new Promise((r) => setTimeout(r, ms)); const key = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 }; await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', text: 'a', unmodifiedText: 'a', ...key }); await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...key }) } return true`
    )
    const seconds = (Date.now() - started) / 1000
    const rates = streamers.pids.map((pid, i) => (bytesWritten(pid) - written[i]) / 1024 / seconds)
    await until('the last echo', () =>
      page(`performance.getEntriesByName('harnu-echo:${echoPty}:${KEYS}').length > 0`)
    )
    const after = await state()
    const typed = (await inMain('return globalThis.__harnuEchoWrites')).filter(
      (w) => w.data === 'a'
    )
    const flagged = typed.filter((w) => w.operator).length
    if (typed.length !== KEYS || flagged !== KEYS) {
      throw new Error(
        `main received ${typed.length} of ${KEYS} keys, ${flagged} with the operator flag`
      )
    }
    const marks = new Map(
      await page(
        `performance.getEntriesByType('mark').filter((m) => m.name.startsWith('harnu-')).map((m) => [m.name, m.startTime])`
      )
    )
    const gaps = []
    for (let n = 1; n <= KEYS; n++) {
      const key = marks.get(`harnu-key:${echoPty}:${n}`)
      const echo = marks.get(`harnu-echo:${echoPty}:${n}`)
      if (key === undefined || echo === undefined) {
        throw new Error(`key ${n} has no ${key === undefined ? 'key' : 'echo'} mark`)
      }
      gaps.push(echo - key)
    }
    if (marks.has(`harnu-key:${echoPty}:${KEYS + 1}`)) throw new Error('more key marks than keys')
    if (build.debugPort || !build.packaged) throw new Error('the instance runs in dev mode')
    if (!before.webgl || !after.webgl) throw new Error('no live WebGL context')
    if (before.visibility !== 'visible' || after.visibility !== 'visible') {
      throw new Error('the window was hidden, so its timers were throttled')
    }
    gaps.sort((a, b) => a - b)
    rates.sort((a, b) => a - b)
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8'
    }).trim()
    console.log(`build: Harnu ${build.version} at ${sha}, packaged, is.dev=false`)
    console.log(
      `machine: ${os.cpus().length} x ${os.cpus()[0].model}, ${Math.round(os.totalmem() / 2 ** 30)} GiB, Linux ${os.release()}`
    )
    console.log(`load average: ${loadBefore} before, ${loadAverage()} after`)
    console.log(`live WebGL contexts: ${after.webgl}`)
    console.log(
      STREAMS
        ? `streaming shells: ${STREAMS}, each wrote ${rates[0].toFixed(0)} to ${rates[rates.length - 1].toFixed(0)} KiB/s while typing`
        : 'streaming shells: 0'
    )
    console.log(`keys: ${KEYS} typed, ${gaps.length} echoed, over ${seconds.toFixed(1)} s`)
    console.log(`keys that reached main with the operator flag: ${flagged}/${KEYS}`)
    console.log(
      `gap (ms): p50 ${percentile(gaps, 50).toFixed(1)}, p95 ${percentile(gaps, 95).toFixed(1)}, min ${gaps[0].toFixed(1)}, max ${gaps[gaps.length - 1].toFixed(1)}`
    )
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
process.exit(0)
