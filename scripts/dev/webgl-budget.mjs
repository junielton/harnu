#!/usr/bin/env node
/**
 * The WebGL context budget of the tab-group layout (spec 2026-12-09 typing path, S-7, AC-35). Linux only.
 *
 *   VITE_HARNU_ECHO_PROBE=1 npm run build:unpack
 *   node scripts/dev/webgl-budget.mjs [--stages layout,vim] [--max-terminals 16] [--reveals 5]
 *                                     [--port 9448] [--binary <path>] [--max-load 10]
 *                                     [--width 2560] [--height 1440] [--cap 14] [--no-reveal]
 *                                     [--vim-reference same|other] [--shots <dir>]
 *
 * It must run on the contained virtual display of `docs/dev/perf-suite.md` (`kwin_wayland --virtual`,
 * socket `wayland-probe`, `DISPLAY` unset) and refuses to run anywhere else, so no window can appear on the
 * operator's screen. `docs/dev/terminal-webgl-budget.md` has the command that starts it there.
 *
 * Like `echo-latency-live.mjs` it starts the unpacked build as a second instance with its own HOME and user
 * data dir and with `--inspect` only (`--remote-debugging-port` would force dev mode and turn the GPU off). It
 * talks to main over the inspect protocol and reaches the page through `webContents.debugger`. Clicks are real
 * input events (`Input.dispatchMouseEvent`) on the controls the operator uses.
 *
 * Stage `layout` (one app instance):
 *   1. Opens terminals one tab group at a time until the layout refuses another or `--max-terminals` (16) are
 *      on screen. The first is a folder terminal (`sessions.createFolderTerminal`). Each next one is the
 *      tab strip's split button (`[data-tab-split]`, a real click: `splitGroupOnScreen` measures the group
 *      and refuses under 280x160 px per half; shift splits down) on the largest group, then the `+` menu's
 *      "New shell" action, `helpers.addShellHelper` (App.vue's `addShell`), which opens its tab in the new,
 *      active group. After every terminal it records the terminals on screen and the live WebGL contexts.
 *   2. At the maximum it records the live WebGL contexts two ways, how many terminals draw with WebGL and how
 *      many with DOM, and every context loss. `terminal-gpu-renderer.ts` keeps its count in a module variable
 *      with no way to read it from outside, so the page is asked instead: `getContext` is wrapped before any
 *      terminal exists and every `webgl2` context is remembered weakly. A context is live while it is not
 *      lost. That is what Chromium counts against its own limit, which includes a context the renderer
 *      dropped without handing it back. The canvases in the document are counted too.
 *   3. Unless `--no-reveal`, reveals a hidden terminal at the maximum layout. Two shells print behind each
 *      other in one tab group; a real click on the hidden one's tab shows it. The window runs from the click
 *      to the second animation frame after the probe's `harnu-reveal:<ptyId>:applied` mark; the busiest
 *      task is the longest Long Tasks API entry that overlaps it. A timer that asks to run every 4 ms
 *      is kept as a second reading, because the API reports nothing under 50 ms. Before each reveal main's
 *      copy of the PTY must show output hidden and none delivered.
 *
 * Stage `vim` (a fresh app instance): `vim` on one file in two same-size terminals, side by side. One is
 * hidden behind a tab, scrolled while hidden, and shown; the other is on screen throughout. An element
 * screenshot of each (`Page.captureScreenshot`, clipped to `.xterm-screen`) is taken at the first frame after
 * the applied mark and compared pixel by pixel in the page: more than 0.1 % of the pixels differing is a
 * difference. A second pair is taken after the terminal settles.
 *
 * `--profile` samples the renderer's main thread over the two 20 lines/s reveal series and prints the functions
 * with the most self time. Sampling slows the app: a profiled run's task lengths are not quoted.
 *
 * Planted failures, to prove the checks can fail: `--cap 5` bounds the context count at 5,
 * `--plant-loss` makes the browser take back one terminal's context at the maximum, and
 * `--vim-reference other` opens a different file in the reference terminal.
 *
 * Exit status: 0 when no threshold of AC-35 trips, 1 when one does (a card is then owed), 2 when the run
 * could not measure, 3 when the display is not the contained one.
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
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, nodeTarget, sleep } from './liveness-bench/cdp.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const STREAM = path.join(ROOT, 'tests/fixtures/stream-output.mjs')
const PINIA = `document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s`
const STORE = `${PINIA}.get('sessions')`
const HELPERS = `${PINIA}.get('helpers')`
const SOCKET = 'wayland-probe'

function option(name, fallback) {
  const at = process.argv.indexOf(name)
  return at === -1 ? fallback : process.argv[at + 1]
}

const STAGES = option('--stages', 'layout,vim').split(',')
const MAX_TERMINALS = Number(option('--max-terminals', 16))
const REVEALS = Number(option('--reveals', 5))
const PORT = Number(option('--port', 9448))
const BINARY = path.resolve(option('--binary', path.join(ROOT, 'dist/linux-unpacked/harnu')))
const MAX_LOAD = Number(option('--max-load', 10))
const WIDTH = Number(option('--width', 2560))
const HEIGHT = Number(option('--height', 1440))
/** The context count the budget must not pass (`MAX_GPU_CONTEXTS`); a smaller value plants a failure. */
const CAP = Number(option('--cap', 14))
const NO_REVEAL = process.argv.includes('--no-reveal')
const VIM_REFERENCE = option('--vim-reference', 'same')
const PLANT_LOSS = process.argv.includes('--plant-loss')
/** `--profile`: a CPU profile of the renderer over the two 20 lines/s series; its timings are not quoted. */
const PROFILE = process.argv.includes('--profile')
const SHOTS = option('--shots', '')
/** AC-35's thresholds. */
const BUSIEST_TASK_MS = 50
const VIM_DIFF_PCT = 0.1

const SHELL = `{ cmd: 'bash', args: ['--norc'] }`

/** Everything the run found that trips a threshold or makes it unreliable, in words. */
const trips = []
const invalid = []

const loadAverage = () =>
  os
    .loadavg()
    .map((n) => n.toFixed(2))
    .join(' ')

function isolatedEnv(home) {
  const env = { ...process.env, HOME: home }
  for (const key of Object.keys(env)) {
    if (/^(CLAUDE|HARNU|CAPY|ELECTRON_|VITE_|npm_|XDG_(CONFIG|DATA|CACHE|STATE)_HOME)/.test(key)) {
      delete env[key]
    }
  }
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

/** Pids whose working directory is `folder`: the shells this run started, and nothing else. */
function processesIn(folder) {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return readlinkSync(`/proc/${pid}/cwd`) === folder
      } catch {
        return false
      }
    })
    .map(Number)
}

async function waitForLoad() {
  const end = Date.now() + 10 * 60_000
  while (os.loadavg()[0] >= MAX_LOAD) {
    if (Date.now() > end) throw new Error(`load average stayed at or above ${MAX_LOAD}`)
    await sleep(5000)
  }
}

/** The page's side: remembers every WebGL context, context losses and the renderer's busy stretches. */
const INSTALL = `(() => {
  if (window.__wb) return true
  const wb = (window.__wb = { contexts: [], losses: [], tasks: [], late: [] })
  const original = HTMLCanvasElement.prototype.getContext
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const ctx = original.call(this, type, ...rest)
    if (ctx && (type === 'webgl2' || type === 'webgl')) {
      if (!wb.contexts.some((r) => r.ctx.deref() === ctx)) {
        wb.contexts.push({ ctx: new WeakRef(ctx), canvas: new WeakRef(this), at: performance.now() })
      }
    }
    return ctx
  }
  // A loss of a canvas that is still in the document: a handed-back context is lost after its canvas is gone.
  window.addEventListener('webglcontextlost', (e) => wb.losses.push({ at: performance.now(), connected: e.target.isConnected }), true)
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) wb.tasks.push({ start: e.startTime, duration: e.duration })
  }).observe({ type: 'longtask', buffered: true })
  let last = performance.now()
  const tick = () => {
    const now = performance.now()
    const busy = now - last - 4
    if (busy > 10) wb.late.push({ start: last, duration: busy })
    last = now
    setTimeout(tick, 4)
  }
  setTimeout(tick, 4)
  window.__wbState = () => {
    const live = wb.contexts.map((r) => r.ctx.deref()).filter((c) => c && !c.isContextLost()).length
    const lostInDocument = wb.contexts.filter((r) => {
      const c = r.ctx.deref()
      const canvas = r.canvas.deref()
      return c && c.isContextLost() && canvas && canvas.isConnected
    }).length
    const terminals = [...document.querySelectorAll('.xterm')]
      .map((x) => {
        const b = x.getBoundingClientRect()
        const on = b.width > 0 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1
        const gl = [...x.querySelectorAll('canvas')].some((c) => {
          const g = c.getContext('webgl2')
          return !!g && !g.isContextLost()
        })
        return { on, gl, w: Math.round(b.width), h: Math.round(b.height) }
      })
      .filter((t) => t.on)
    return {
      onScreen: terminals.length,
      webgl: terminals.filter((t) => t.gl).length,
      dom: terminals.filter((t) => !t.gl).length,
      live,
      created: wb.contexts.length,
      lostInDocument,
      losses: wb.losses.filter((l) => l.connected).length,
      lossEvents: wb.losses.length,
      visibility: document.visibilityState,
      window: innerWidth + 'x' + innerHeight,
      sizes: terminals.map((t) => t.w + 'x' + t.h + (t.gl ? 'g' : 'd'))
    }
  }
  window.__wbGroups = (folder) =>
    [...document.querySelectorAll('[data-tab-layout] [data-group-id]')]
      .filter((el) => el.closest('[data-tab-layout]')?.dataset.folder === folder && el.querySelector('[data-tab-split]'))
      .map((el) => {
        const b = el.getBoundingClientRect()
        const split = el.querySelector('[data-tab-split]').getBoundingClientRect()
        const shown = [...el.querySelectorAll('.xterm')].find((x) => x.getBoundingClientRect().width > 0)
        const gl = !!shown && [...shown.querySelectorAll('canvas')].some((c) => { const g = c.getContext('webgl2'); return !!g && !g.isContextLost() })
        return {
          id: el.dataset.groupId,
          w: b.width, h: b.height,
          split: { x: split.x + split.width / 2, y: split.y + split.height / 2 },
          tabs: [...el.querySelectorAll('[data-tab-id]')].map((t) => t.dataset.tabId),
          shown: !!shown, gl
        }
      })
  window.__wbTab = (tabId) => {
    const el = document.querySelector('[data-tab-id="' + CSS.escape(tabId) + '"]')
    if (!el) return null
    const b = el.getBoundingClientRect()
    return { x: b.x + b.width / 2, y: b.y + b.height / 2, selected: el.getAttribute('aria-selected') === 'true' }
  }
  return true
})()`

/** Starts the build as a second instance and returns what the stages need; `cleanup` ends it. */
async function launch(label) {
  if (!existsSync(BINARY)) throw new Error(`no build at ${BINARY}`)
  if (await nodeTarget(PORT).catch(() => null)) {
    throw new Error(`port ${PORT} already answers: something else is being inspected there`)
  }
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'harnu-webgl-')))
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
  const cleanup = async () => {
    if (node) {
      node.send('Runtime.evaluate', {
        expression: `require('electron').app.quit()`,
        includeCommandLineAPI: true
      })
      for (let i = 0; i < 50 && !exited; i++) await sleep(200)
      node.close()
    }
    if (!exited) {
      process.kill(-app.pid, 'SIGKILL')
      for (let i = 0; i < 25 && !exited; i++) await sleep(200)
    }
    for (const pid of processesIn(folder)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* gone already */
      }
    }
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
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
    const inspected = await until('the main process', () => mainEval('process.pid'))
    if (inspected !== app.pid) {
      throw new Error(`port ${PORT} is inspecting pid ${inspected}, not the app (pid ${app.pid})`)
    }
    const inMain = (body) =>
      mainEval(
        `(() => { const { BrowserWindow } = require('electron'); const win = BrowserWindow.getAllWindows()[0]; const wc = win.webContents; return (async () => { ${body} })() })()`
      )
    const page = (expression) =>
      inMain(
        `const r = await wc.debugger.sendCommand('Runtime.evaluate', { expression: ${JSON.stringify(expression)}, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value`
      )
    // The app's own environment (its /proc entry is rewritten by Chromium): the display it was given.
    const given = await mainEval(
      `JSON.stringify({ display: process.env.DISPLAY ?? null, wayland: process.env.WAYLAND_DISPLAY ?? null })`
    ).then(JSON.parse)
    if (given.display || given.wayland !== SOCKET) {
      throw new Error(
        `the app was not given the contained display: DISPLAY=${given.display ?? ''}, WAYLAND_DISPLAY=${given.wayland ?? ''}`
      )
    }

    await until('the window', () => inMain('return !wc.isLoading()'))
    await inMain(`if (!wc.debugger.isAttached()) wc.debugger.attach('1.3'); return true`)
    await until('the folder in the sidebar', () =>
      page(`${STORE}.folders.some((f) => f.path === ${JSON.stringify(folder)})`)
    )
    await inMain(`win.show(); win.setSize(${WIDTH}, ${HEIGHT}); win.focus(); return true`)
    await sleep(500)

    const build = await mainEval(
      `(() => { const { app } = require('electron'); return { version: app.getVersion(), packaged: app.isPackaged, debugPort: process.argv.some((a) => a.includes('--remote-debugging-port')) } })()`
    )
    if (build.debugPort || !build.packaged) throw new Error('the instance runs in dev mode')
    // Asked before the wrapper below exists, so this canvas is not counted.
    const renderer = await page(
      `(() => { const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return 'no webgl2'; const info = gl.getExtension('WEBGL_debug_renderer_info'); const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER); gl.getExtension('WEBGL_lose_context')?.loseContext(); return name })()`
    )
    await page(INSTALL)
    // Console messages that speak of contexts, kept in main.
    await inMain(
      `globalThis.__wbLogs = []; wc.on('console-message', (...args) => { const e = args[0] && typeof args[0] === 'object' && 'message' in args[0] ? args[0] : { message: args[2], level: args[1] }; if (/webgl|context/i.test(String(e.message))) globalThis.__wbLogs.push(String(e.message).slice(0, 200)) }); return true`
    )
    const logs = () => mainEval(`globalThis.__wbLogs.slice()`)
    const probe = async () =>
      JSON.parse(
        (await mainEval(`JSON.stringify(globalThis.__harnuPtyLinkProbe ?? null)`)) ?? 'null'
      )
    if (!(await probe())) throw new Error('no probe in main: build with VITE_HARNU_ECHO_PROBE=1')
    const click = (x, y, modifiers = 0) =>
      inMain(
        `const at = { x: ${x}, y: ${y}, button: 'left', clickCount: 1, modifiers: ${modifiers} }; await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y }); await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', ...at }); await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at }); return true`
      )
    return {
      app,
      folder,
      scratch,
      mainEval,
      inMain,
      page,
      probe,
      logs,
      click,
      build,
      renderer,
      cleanup,
      label
    }
  } catch (error) {
    let tail = ''
    try {
      tail = readFileSync(path.join(scratch, 'app.log'), 'utf8').split('\n').slice(-15).join('\n')
    } catch {
      /* no log */
    }
    if (tail) console.error(tail)
    await cleanup()
    throw error
  }
}

/** Adds one shell to the active group the way the strip's `+` menu does, and returns its pane and PTY ids. */
async function addShell(ctx) {
  const ptyIds = () => ctx.page(`window.api.ptyIds()`)
  const before = new Set(await ptyIds())
  const paneId = await ctx.page(
    `${HELPERS}.addShellHelper(${JSON.stringify(ctx.folder)}, ${JSON.stringify(ctx.folder)}, { command: ${SHELL} })`
  )
  const ptyId = await until('a helper shell', async () =>
    (await ptyIds()).find((id) => !before.has(id))
  )
  return { paneId, ptyId }
}

const run = async (ctx, ptyId, command) => {
  await sleep(500)
  await ctx.page(
    `window.api.ptyWrite(${JSON.stringify(ptyId)}, ${JSON.stringify(`${command}\r`)}); true`
  )
}

const state = (ctx) => ctx.page(`window.__wbState()`)
/** A toast is drawn over the terminals (a screenshot would include it): the app's own dismissal, for all. */
const dismissToasts = (ctx) =>
  ctx.page(
    `(() => { const ui = ${PINIA}.get('ui'); for (const t of [...ui.toasts]) ui.dismissToast(t.id); return ui.toasts.length })()`
  )
const groups = (ctx) => ctx.page(`window.__wbGroups(${JSON.stringify(ctx.folder)})`)

/** A real click on a tab; the tab is selected afterwards or this throws. */
async function clickTab(ctx, tabId) {
  const at = await ctx.page(`window.__wbTab(${JSON.stringify(tabId)})`)
  if (!at) throw new Error(`no tab ${tabId} in the strip`)
  await ctx.click(at.x, at.y)
  await until(
    `tab ${tabId} selected`,
    async () => (await ctx.page(`window.__wbTab(${JSON.stringify(tabId)})`))?.selected
  )
}

/** Main's copy of one PTY's output: chunks the window was sent, and chunks kept from it (hidden). */
const copyOf = async (ctx, ptyId) => (await ctx.probe()).copy[ptyId] ?? { delivered: 0, hidden: 0 }

/** Waits until the PTY's output has stopped arriving at the window for 700 ms. */
async function quiet(ctx, ptyId) {
  let last = -1
  let since = Date.now()
  await until(
    `the output of ${ptyId} to settle`,
    async () => {
      const c = await copyOf(ctx, ptyId)
      const total = c.delivered + c.hidden
      if (total !== last) {
        last = total
        since = Date.now()
        return false
      }
      return Date.now() - since > 700
    },
    30_000
  )
}

/**
 * A real click on `tabId` and what the renderer did until the first frame after the reveal's answer:
 * `t0` (just before the click) to the second animation frame after the probe's `applied` mark.
 */
async function reveal(ctx, tabId, ptyId, groupId) {
  const t0 = await ctx.page(`performance.now()`)
  await clickTab(ctx, tabId)
  const frames = await ctx.page(`(async () => {
    const pty = ${JSON.stringify(ptyId)}, t0 = ${t0}
    const mark = (step) => performance.getEntriesByName('harnu-reveal:' + pty + ':' + step).filter((m) => m.startTime >= t0).at(-1)
    const deadline = performance.now() + 8000
    while (!mark('applied') && performance.now() < deadline) await new Promise((r) => requestAnimationFrame(r))
    const applied = mark('applied')
    if (!applied) return { error: 'no applied mark' }
    const first = await new Promise((r) => requestAnimationFrame(r))
    const second = await new Promise((r) => requestAnimationFrame(r))
    const shown = [...document.querySelectorAll('[data-group-id="' + ${JSON.stringify(groupId ?? '')} + '"] .xterm')].find((x) => x.getBoundingClientRect().width > 0)
    const gpuAtFrame = !!shown && [...shown.querySelectorAll('canvas')].some((c) => { const g = c.getContext('webgl2'); return !!g && !g.isContextLost() })
    return { request: mark('request')?.startTime ?? null, applied: applied.startTime, first, second, gpuAtFrame }
  })()`)
  if (frames.error) {
    const marks = await ctx.page(
      `performance.getEntriesByType('mark').filter((m) => m.name.startsWith('harnu-reveal:')).map((m) => m.name.slice(13, 21) + m.name.slice(-8) + '@' + Math.round(m.startTime))`
    )
    const tab = await ctx.page(`window.__wbTab(${JSON.stringify(tabId)})`)
    return {
      t0,
      error: `${frames.error}; tab selected ${tab?.selected}; copy ${JSON.stringify(await copyOf(ctx, ptyId))}; reveal marks so far ${marks.join(' ')}`
    }
  }
  return { t0, ...frames }
}

/** The renderer's long tasks and 4 ms timer gaps that overlap `[t0, t1]`, read after the observer delivered. */
async function busyDuring(ctx, t0, t1) {
  await sleep(500)
  return ctx.page(`((t0, t1) => {
    const overlap = (e) => e.start + e.duration >= t0 && e.start <= t1
    return { tasks: __wb.tasks.filter(overlap), late: __wb.late.filter(overlap) }
  })(${t0}, ${t1})`)
}

const max = (list) => (list.length ? Math.max(...list) : 0)

async function stageLayout() {
  const ctx = await launch('layout')
  const out = { steps: [], reveals: [], shells: [] }
  try {
    const t0 = Date.now()
    const firstSession = await ctx.page(
      `${STORE}.createFolderTerminal(${JSON.stringify(ctx.folder)}, ${SHELL})`
    )
    await until('the first terminal on screen', async () => (await state(ctx)).onScreen === 1)
    await dismissToasts(ctx)
    out.loadBefore = loadAverage()
    out.build = ctx.build
    out.renderer = ctx.renderer
    out.firstSession = firstSession
    out.steps.push({ n: 1, ...(await state(ctx)) })

    let on = 1
    while (on < MAX_TERMINALS && !out.refusal) {
      const before = await groups(ctx)
      // The largest group first, split along its longer side; the other side when that one refuses.
      const order = [...before]
        .sort((a, b) => b.w * b.h - a.w * a.h)
        .filter((g) => g.tabs.length > 0)
      let done = false
      for (const g of order) {
        for (const mods of g.w >= g.h ? [0, 8] : [8, 0]) {
          await ctx.click(g.split.x, g.split.y, mods)
          const grew = await until(
            'a new group',
            async () => (await groups(ctx)).length === before.length + 1,
            1500
          ).catch(() => false)
          if (grew) {
            done = true
            break
          }
        }
        if (done) break
      }
      if (!done) {
        out.refusal = {
          at: on,
          sizes: before.map((g) => `${Math.round(g.w)}x${Math.round(g.h)}`)
        }
        break
      }
      out.shells.push(await addShell(ctx))
      on++
      await until(
        `${on} terminals on screen`,
        async () => (await state(ctx)).onScreen === on,
        20_000
      )
      await sleep(250)
      out.steps.push({ n: on, ...(await state(ctx)) })
    }
    await sleep(2500)
    if (PLANT_LOSS) {
      // A planted failure: the browser takes back the context of the last terminal that holds one.
      await ctx.page(
        `(() => { const c = [...document.querySelectorAll('.xterm canvas')].filter((x) => { const g = x.getContext('webgl2'); return !!g && !g.isContextLost() }).at(-1); c.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext(); return true })()`
      )
      await sleep(1500)
    }
    out.atMax = await state(ctx)
    out.groupsAtMax = await groups(ctx)
    out.logsAtMax = await ctx.logs()
    out.fillSeconds = (Date.now() - t0) / 1000
    out.loadAfterFill = loadAverage()

    if (!NO_REVEAL) await reveals(ctx, out)
    out.final = await state(ctx)
    out.logs = await ctx.logs()
    return out
  } finally {
    await ctx.cleanup()
  }
}

/**
 * Two shells in one group print behind each other (the second was opened last, so it is in front); a real
 * click on the hidden one's tab shows it and hides the other. The group holds a WebGL terminal (`gpu`) or one
 * past the cap (`dom`). The tab id of a helper shell is its pane id.
 */
async function reveals(ctx, out) {
  const all = await groups(ctx)
  const owner = new Map(out.shells.map((s) => [s.paneId, s]))
  const pick = (gl) =>
    all.find((g) => g.shown && g.gl === gl && g.tabs.length === 1 && owner.has(g.tabs[0]))
  const series = [
    { label: 'gpu group, 20 lines/s', group: pick(true), printer: 'ticker' },
    { label: 'dom group, 20 lines/s', group: pick(false), printer: 'ticker' },
    { label: 'gpu group, 800 KiB/s', group: pick(true), printer: 'stream' }
  ]
  const ticker = `i=0; while :; do i=$((i+1)); echo "tick $i"; sleep 0.05; done`
  const stream = `'${process.execPath}' '${STREAM}'`
  const pairs = new Map()
  for (const [index, s] of series.entries()) {
    if (PROFILE && index === 0) {
      await ctx.inMain(
        `await wc.debugger.sendCommand('Profiler.enable'); await wc.debugger.sendCommand('Profiler.setSamplingInterval', { interval: 500 }); await wc.debugger.sendCommand('Profiler.start'); return true`
      )
    }
    if (PROFILE && index === 2) out.profile = await stopProfile(ctx)
    const result = { label: s.label, flips: [] }
    out.reveals.push(result)
    if (!s.group) {
      result.skipped = `no ${s.label.startsWith('gpu') ? 'WebGL' : 'DOM'} group with a single helper shell at the maximum layout`
      continue
    }
    result.group = s.group.id
    let pair = pairs.get(s.group.id)
    if (!pair) {
      const a = owner.get(s.group.tabs[0])
      await clickTab(ctx, a.paneId) // the group becomes the active one, so the next shell opens in it
      const b = await addShell(ctx)
      await until('the second tab in the group', async () =>
        (await groups(ctx)).find((g) => g.id === s.group.id)?.tabs.includes(b.paneId)
      )
      pair = { a, b }
      pairs.set(s.group.id, pair)
    }
    if (pair.printing !== s.printer) {
      // A new program replaces the one that printed before: it is stopped first.
      if (pair.printing) {
        for (const sh of [pair.a, pair.b])
          await ctx.page(`window.api.ptyWrite(${JSON.stringify(sh.ptyId)}, '\\x03'); true`)
        await sleep(800)
      }
      for (const sh of [pair.a, pair.b])
        await run(ctx, sh.ptyId, s.printer === 'ticker' ? ticker : stream)
      pair.printing = s.printer
      await sleep(1500)
    }
    for (let i = 0; i < REVEALS; i++) {
      // b is in front at first, so a is hidden; each reveal swaps them.
      pair.hiddenIs ??= pair.a
      const target = pair.hiddenIs
      pair.hiddenIs = target === pair.a ? pair.b : pair.a
      await waitForLoad()
      const load = loadAverage()
      const c0 = await copyOf(ctx, target.ptyId)
      await sleep(1500)
      const c1 = await copyOf(ctx, target.ptyId)
      const hidden = { hidden: c1.hidden - c0.hidden, delivered: c1.delivered - c0.delivered }
      await dismissToasts(ctx)
      await ctx.page(`document.activeElement?.blur?.(); true`)
      const r = await reveal(ctx, target.paneId, target.ptyId, s.group.id)
      if (r.error) {
        result.flips.push({ target: target.ptyId, load, hidden, hiddenOk: false, error: r.error })
        continue
      }
      const busy = await busyDuring(ctx, r.t0, r.second)
      const now = (await groups(ctx)).find((g) => g.id === s.group.id)
      result.flips.push({
        target: target.ptyId,
        load,
        hidden,
        hiddenOk: hidden.hidden > 0 && hidden.delivered === 0,
        toRequest: r.request === null ? null : r.request - r.t0,
        toApplied: r.applied - r.t0,
        toFrame: r.second - r.t0,
        longest: max(busy.tasks.map((t) => t.duration)),
        longTasks: busy.tasks.length,
        timerGap: max(busy.late.map((t) => t.duration)),
        revealedOnGpu: now?.gl ?? null,
        gpuAtFrame: r.gpuAtFrame
      })
    }
  }
}

/** Stops the renderer's CPU profile and returns the functions with the most self time (main does the sums). */
async function stopProfile(ctx) {
  return ctx.inMain(`
    const { profile } = await wc.debugger.sendCommand('Profiler.stop')
    const byId = new Map(profile.nodes.map((n) => [n.id, n]))
    const self = new Map()
    profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + profile.timeDeltas[i]))
    const agg = new Map()
    let idle = 0
    for (const [id, t] of self) {
      const cf = byId.get(id).callFrame
      if (/^\\((idle|program)\\)$/.test(cf.functionName)) { idle += t; continue }
      const key = (cf.functionName || '(anonymous)') + ' ' + cf.url.split('/').pop() + ':' + (cf.lineNumber + 1)
      agg.set(key, (agg.get(key) ?? 0) + t)
    }
    const busy = [...agg.values()].reduce((a, b) => a + b, 0)
    return { busyMs: Math.round(busy / 1000), idleMs: Math.round(idle / 1000), top: [...agg].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, t]) => [k, Math.round(t / 1000)]) }
  `)
}

/** The vim stage: the same file in two terminals of one size, one hidden and shown, one never hidden. */
async function stageVim() {
  const ctx = await launch('vim')
  const out = {}
  try {
    const lines = (word) =>
      Array.from(
        { length: 160 },
        (_, i) =>
          `${word} ${String(i + 1).padStart(3, '0')} | the quick brown fox jumps over the lazy dog ${'0123456789'.repeat(i % 7)}`
      ).join('\n') + '\n'
    writeFileSync(path.join(ctx.folder, 'reveal.txt'), lines('reveal'))
    writeFileSync(path.join(ctx.folder, 'other.txt'), lines('other'))
    await ctx.page(`${STORE}.createFolderTerminal(${JSON.stringify(ctx.folder)}, ${SHELL})`)
    await until('the first terminal on screen', async () => (await state(ctx)).onScreen === 1)
    out.loadBefore = loadAverage()
    out.build = ctx.build
    out.renderer = ctx.renderer
    // g-1 holds the folder terminal. A real split gives g-2, which takes the reference shell.
    const g1 = (await groups(ctx))[0]
    await ctx.click(g1.split.x, g1.split.y, 0)
    await until('two groups', async () => (await groups(ctx)).length === 2)
    const reference = await addShell(ctx)
    const g2 = (await groups(ctx)).find((g) => g.tabs.includes(reference.paneId))
    // Back to g-1: its next shell opens in front of the folder terminal and is hidden by clicking that tab again.
    await clickTab(ctx, g1.tabs[0])
    const hiddenOne = await addShell(ctx)
    const vim = (file) => `vim -u NONE -N -n -i NONE -c 'set number ruler laststatus=2' ${file}`
    await run(ctx, hiddenOne.ptyId, vim('reveal.txt'))
    await run(ctx, reference.ptyId, vim(VIM_REFERENCE === 'other' ? 'other.txt' : 'reveal.txt'))
    await sleep(2000)
    await quiet(ctx, hiddenOne.ptyId)
    await quiet(ctx, reference.ptyId)
    await clickTab(ctx, g1.tabs[0]) // the folder terminal in front: the vim shell is hidden
    await until('the vim shell to be hidden', async () => {
      const g = (await groups(ctx)).find((x) => x.id === g1.id)
      return (
        g.tabs.length === 2 &&
        (await ctx.page(`window.__wbTab(${JSON.stringify(hiddenOne.paneId)})`))?.selected === false
      )
    })
    await sleep(500)
    const keys = JSON.stringify('\x06\x06\x1b5j') // two pages down, then five lines down
    const c0 = await copyOf(ctx, hiddenOne.ptyId)
    await ctx.page(
      `window.api.ptyWrite(${JSON.stringify(hiddenOne.ptyId)}, ${keys}); window.api.ptyWrite(${JSON.stringify(reference.ptyId)}, ${keys}); true`
    )
    await sleep(1500)
    const c1 = await copyOf(ctx, hiddenOne.ptyId)
    out.hidden = { hidden: c1.hidden - c0.hidden, delivered: c1.delivered - c0.delivered }
    out.hiddenOk = out.hidden.hidden > 0 && out.hidden.delivered === 0
    await quiet(ctx, reference.ptyId)

    await waitForLoad()
    out.load = loadAverage()
    await dismissToasts(ctx)
    await ctx.page(`document.activeElement?.blur?.(); true`)
    const r = await reveal(ctx, hiddenOne.paneId, hiddenOne.ptyId)
    if (r.error) throw new Error(`the vim reveal failed: ${r.error}`)
    out.marks = {
      request: r.request === null ? null : r.request - r.t0,
      applied: r.applied - r.t0,
      frame: r.second - r.t0
    }
    const rectOf = (groupId) =>
      ctx.page(`(() => {
        const el = [...document.querySelectorAll('[data-group-id="${groupId}"] .xterm-screen')].find((x) => x.getBoundingClientRect().width > 0)
        if (!el) return null
        const b = el.getBoundingClientRect()
        return { x: b.x, y: b.y, width: b.width, height: b.height, focusedIn: document.activeElement?.closest('[data-group-id]')?.dataset.groupId ?? null }
      })()`)
    const shot = async (rect) =>
      ctx.inMain(
        `const r = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', clip: { x: ${rect.x}, y: ${rect.y}, width: ${rect.width}, height: ${rect.height}, scale: 1 } }); return r.data`
      )
    await dismissToasts(ctx)
    const rect1 = await rectOf(g1.id)
    const first = await shot(rect1)
    const rect2 = await rectOf(g2.id)
    const reference1 = await shot(rect2)
    await sleep(1000)
    await dismissToasts(ctx)
    const settled = await shot(await rectOf(g1.id))
    const reference2 = await shot(await rectOf(g2.id))
    const stateNow = await state(ctx)
    out.state = stateNow
    out.rects = { hidden: rect1, reference: rect2 }
    out.compare = {
      first: await compare(ctx, first, reference1),
      settled: await compare(ctx, settled, reference2)
    }
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      for (const [name, data] of Object.entries({ first, reference1, settled, reference2 })) {
        writeFileSync(path.join(SHOTS, `vim-${name}.png`), Buffer.from(data, 'base64'))
      }
    }
    return out
  } finally {
    await ctx.cleanup()
  }
}

/** Pixel by pixel, in the page: exact RGBA equality. */
function compare(ctx, a, b) {
  return ctx.page(`(async () => {
    const decode = async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const cv = new OffscreenCanvas(bmp.width, bmp.height)
      const g = cv.getContext('2d')
      g.drawImage(bmp, 0, 0)
      return g.getImageData(0, 0, bmp.width, bmp.height)
    }
    const [x, y] = [await decode(${JSON.stringify(a)}), await decode(${JSON.stringify(b)})]
    if (x.width !== y.width || x.height !== y.height) return { sizes: [x.width + 'x' + x.height, y.width + 'x' + y.height] }
    let differing = 0, box = null
    for (let i = 0; i < x.data.length; i += 4) {
      if (x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2] || x.data[i + 3] !== y.data[i + 3]) {
        differing++
        const px = (i / 4) % x.width, py = Math.floor(i / 4 / x.width)
        box = box ? [Math.min(box[0], px), Math.min(box[1], py), Math.max(box[2], px), Math.max(box[3], py)] : [px, py, px, py]
      }
    }
    const total = x.width * x.height
    return { width: x.width, height: x.height, total, differing, pct: (differing / total) * 100, box }
  })()`)
}

const ms = (n) => (n === null || n === undefined ? '-' : `${n.toFixed(1)}`)

function reportLayout(out) {
  const mx = out.atMax
  console.log(
    `\n== layout: ${mx.window} window, load ${out.loadBefore} before, ${out.loadAfterFill} after the fill`
  )
  console.log(
    `opened ${out.steps.at(-1).n} terminals in ${out.fillSeconds.toFixed(1)} s (first: a folder terminal; then split + new shell each)`
  )
  console.log(
    'terminals on screen -> contexts held by live terminals (page canvases) / live in the browser (wrapped getContext) / created:'
  )
  console.log(out.steps.map((s) => `${s.n}: ${s.webgl}/${s.live}/${s.created}`).join('  '))
  console.log(
    out.refusal
      ? `the layout refused another split at ${out.refusal.at} terminals (groups ${out.refusal.sizes.join(', ')})`
      : `the layout did not refuse: it stopped at the ${MAX_TERMINALS}-terminal limit of the run`
  )
  console.log(
    `at the maximum: ${mx.onScreen} terminals on screen, ${mx.webgl} drawing with WebGL, ${mx.dom} with DOM; live WebGL contexts ${mx.live} (browser count) and ${mx.webgl} (canvases in the page); created over the run ${mx.created}`
  )
  console.log(`terminal sizes (g = WebGL, d = DOM): ${mx.sizes.join(' ')}`)
  console.log(
    `context losses: ${mx.losses} events on canvases in the document, ${mx.lostInDocument} lost contexts in the document, ${mx.lossEvents} lost events in all; console messages about contexts: ${out.logsAtMax.length ? out.logsAtMax.join(' | ') : 'none'}`
  )
  for (const r of out.reveals) {
    if (r.skipped) {
      console.log(`reveal [${r.label}]: skipped, ${r.skipped}`)
      continue
    }
    const done = r.flips.filter((f) => !f.error)
    console.log(
      `reveal [${r.label}] in ${r.group}: ${r.flips.length} reveals, busiest long task ${ms(max(done.map((f) => f.longest)))} ms, ${done.filter((f) => f.longest >= BUSIEST_TASK_MS).length} of ${done.length} at ${BUSIEST_TASK_MS} ms or more, busiest 4 ms-timer gap ${ms(max(done.map((f) => f.timerGap)))} ms, click to frame ${ms(Math.min(...done.map((f) => f.toFrame)))} to ${ms(max(done.map((f) => f.toFrame)))} ms`
    )
    for (const f of r.flips) {
      if (f.error) {
        console.log(`  load ${f.load} | FAILED: ${f.error}`)
        continue
      }
      console.log(
        `  load ${f.load} | hidden stretch +${f.hidden.hidden} chunks kept, +${f.hidden.delivered} delivered${f.hiddenOk ? '' : ' (NOT HIDDEN)'} | click to request ${ms(f.toRequest)}, applied ${ms(f.toApplied)}, frame ${ms(f.toFrame)} ms | longest long task ${f.longest ? ms(f.longest) : 'none'} ms (${f.longTasks} reported), longest 4 ms-timer gap ${ms(f.timerGap)} ms | drawn with ${f.gpuAtFrame ? 'WebGL' : 'DOM'} at the frame, ${f.revealedOnGpu ? 'WebGL' : 'DOM'} 0.5 s later`
      )
    }
  }
  if (out.profile) {
    console.log(
      `CPU profile of the two 20 lines/s series (renderer main thread, not quoted for timing): ${out.profile.busyMs} ms busy, ${out.profile.idleMs} ms idle; self time by function:`
    )
    for (const [name, t] of out.profile.top) console.log(`  ${String(t).padStart(6)} ms  ${name}`)
  }
  console.log(
    `at the end of the stage: ${out.final.onScreen} on screen, ${out.final.webgl} WebGL, ${out.final.dom} DOM, ${out.final.live} live in the browser, ${out.final.losses} losses; console: ${out.logs.length ? out.logs.join(' | ') : 'none'}`
  )
}

function reportVim(out) {
  console.log(`\n== vim: load ${out.loadBefore} before, ${out.load} at the reveal`)
  console.log(
    `hidden stretch: +${out.hidden.hidden} chunks kept from the window, +${out.hidden.delivered} delivered${out.hiddenOk ? '' : ' (NOT HIDDEN)'}`
  )
  console.log(
    `reveal: click to request ${ms(out.marks.request)}, applied ${ms(out.marks.applied)}, second frame ${ms(out.marks.frame)} ms`
  )
  console.log(
    `terminals: hidden one ${JSON.stringify(out.rects.hidden)}, reference ${JSON.stringify(out.rects.reference)}; ${out.state.webgl} of ${out.state.onScreen} on screen draw with WebGL`
  )
  for (const [name, c] of Object.entries(out.compare)) {
    console.log(
      c.sizes
        ? `${name}: screenshots differ in size ${c.sizes.join(' vs ')}`
        : `${name}: ${c.differing} of ${c.total} pixels differ (${c.pct.toFixed(4)} %)${c.box ? `, within [${c.box.join(', ')}]` : ''}`
    )
  }
}

async function main() {
  const wayland = process.env.WAYLAND_DISPLAY
  if (process.env.DISPLAY || wayland !== SOCKET) {
    console.error(
      `blocked: this run is not on the contained display (DISPLAY=${process.env.DISPLAY ?? ''}, WAYLAND_DISPLAY=${wayland ?? ''}); start it with the command in docs/dev/terminal-webgl-budget.md`
    )
    process.exit(3)
  }
  const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8'
  }).trim()
  console.log(`commit: ${sha}`)
  console.log(
    `machine: ${os.cpus().length} x ${os.cpus()[0].model}, ${Math.round(os.totalmem() / 2 ** 30)} GiB, Linux ${os.release()}`
  )
  const results = {}
  if (STAGES.includes('layout')) {
    results.layout = await stageLayout()
    const { build, renderer } = results.layout
    console.log(`build: Harnu ${build.version}, packaged, is.dev=false; GL renderer: ${renderer}`)
    reportLayout(results.layout)
    const mx = results.layout.atMax
    if (!mx.webgl) invalid.push('no live WebGL context at the maximum layout')
    if (mx.visibility !== 'visible')
      invalid.push('the window was hidden, so its timers were throttled')
    if (mx.live > CAP)
      trips.push(`${mx.live} live WebGL contexts at the maximum layout, over the bound of ${CAP}`)
    if (mx.webgl > CAP)
      trips.push(`${mx.webgl} terminals hold a WebGL context, over the bound of ${CAP}`)
    const worstLive = Math.max(...results.layout.steps.map((s) => s.live))
    if (worstLive > CAP)
      trips.push(`the live WebGL context count reached ${worstLive}, over the bound of ${CAP}`)
    const lost = results.layout.final.losses + results.layout.final.lostInDocument
    if (lost || results.layout.logs.some((l) => /lost|too many/i.test(l))) {
      trips.push(
        `a context-loss fallback at the maximum layout (${lost} losses on canvases in the document; console: ${results.layout.logs.join(' | ') || 'none'})`
      )
    }
    for (const r of results.layout.reveals) {
      for (const f of r.flips) {
        if (!f.hiddenOk)
          invalid.push(`a reveal in "${r.label}" was not preceded by a hidden stretch with output`)
        if (f.error) invalid.push(`a reveal in "${r.label}" failed: ${f.error}`)
        else if (f.longest >= BUSIEST_TASK_MS)
          trips.push(
            `a reveal in "${r.label}" had a ${f.longest.toFixed(1)} ms task (${BUSIEST_TASK_MS} ms or more)`
          )
      }
    }
    const reveals = results.layout.reveals.filter((r) => r.flips.length)
    if (!NO_REVEAL && !reveals.length) invalid.push('no reveal was measured')
  }
  if (STAGES.includes('vim')) {
    results.vim = await stageVim()
    reportVim(results.vim)
    if (!results.vim.hiddenOk) invalid.push('the vim terminal was not hidden while it printed')
    for (const [name, c] of Object.entries(results.vim.compare)) {
      if (c.sizes) invalid.push(`vim ${name}: the screenshots are of different sizes`)
      else if (c.pct > VIM_DIFF_PCT)
        trips.push(
          `vim ${name}: ${c.pct.toFixed(4)} % of the pixels differ (more than ${VIM_DIFF_PCT} %)`
        )
    }
    if (results.vim.state.webgl !== results.vim.state.onScreen) {
      invalid.push(
        `vim: ${results.vim.state.dom} of ${results.vim.state.onScreen} terminals draw with DOM, so the two are not on one renderer`
      )
    }
  }
  console.log('')
  for (const line of invalid) console.log(`INVALID: ${line}`)
  for (const line of trips) console.log(`TRIPPED: ${line}`)
  if (!invalid.length && !trips.length) console.log('verdict: no threshold of AC-35 tripped')
  process.exitCode = invalid.length ? 2 : trips.length ? 1 : 0
}

// A run that throws could not measure: status 2, never the 1 that means a threshold tripped.
await main().catch((error) => {
  console.error(`INVALID: the run could not measure: ${error?.stack ?? error}`)
  process.exitCode = 2
})
process.exit(process.exitCode ?? 0)
