#!/usr/bin/env node
/**
 * Packaged smoke of the PTY host process (spec 2026-12-09 typing path, S-3b-2, AC-10). Linux only.
 *
 *   npm run build:unpack
 *   node scripts/dev/pty-host-smoke.mjs [--port 9448] [--binary <path>]
 *
 * It starts the build as a second instance with its own HOME and user data dir (and `--inspect` only:
 * `--remote-debugging-port` would force dev mode), in two runs.
 *
 *   quit    Opens a shell (an agent terminal, through the control server) and a Claude session (a stub
 *           `claude` program, so nothing is signed in or sent anywhere). Checks that the PTY host process
 *           holds both. Types into the shell and reads the echo, starts a background job there that ignores
 *           SIGHUP, reloads the window and types again, expecting the same shell pid (an agent terminal
 *           survives a reload). Then quits Harnu and checks, within 3 s, that no PTY host process, no shell
 *           and no process of the shell's session is left.
 *   sigkill The same set-up, then SIGKILL on main. Within 3 s no PTY host process, no shell and no Claude
 *           process is left. The background job may survive (it ignores the hangup); it is ended by pid.
 *
 *   The data link is the default (S-4b), so `quit` and `sigkill` end with it live. `--no-port` runs them with
 *   `HARNU_PTY_PORT=0`, on the IPC route.
 *
 *   port    (S-4a, AC-39) Only with `--port-run`, on a build made with `VITE_HARNU_ECHO_PROBE=1`, with the data
 *           port left at its default (the variable is unset, so the link is on). Writes through the page, as the xterm does, to a Claude
 *           session's PTY, on screen since a terminal nobody sees is sent nothing, three times: after the attach, after a window reload, and after the PTY host
 *           process is killed and a new PTY is opened. Each write must leave a host `wrote` note in main
 *           and its echo in the page, with main relaying no `pty:data` for that PTY meanwhile.
 *   hide    (S-5b, AC-44) Only with `--hide-run`, on a probe build, with `HARNU_PTY_HIDE` unset, so hiding is
 *           on (S-5c): once with the port on and once with `--no-port`. A Claude session (the stub, printing numbered lines) is hidden by
 *           selecting another one: main's copy keeps growing and nothing of it is stamped for the window.
 *           Shown again, its terminal holds the latest line with no gap or repeat, and the page has the
 *           reveal marks. The same across a window reload, after which a write must take the route the run
 *           names. Then the session ends while hidden and is shown: its last line and the exit line.
 *
 * The window appears on screen for the run; nothing is typed on the real keyboard. Every run, passed or
 * failed, ends every process it started, found by a HOME in this run's scratch directory or by the app's
 * process session (see `ofThisRun`); no other process is touched. macOS and Windows are the operator's, by hand (docs/dev/pty-host.md).
 */
import { spawn } from 'node:child_process'
import {
  chmodSync,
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
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, nodeTarget, sleep } from './liveness-bench/cdp.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const STORE = `document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('sessions')`
const DEADLINE_MS = 3000

function option(name, fallback) {
  const at = process.argv.indexOf(name)
  return at === -1 ? fallback : process.argv[at + 1]
}
const PORT = Number(option('--port', 9448))
const BINARY = path.resolve(option('--binary', path.join(ROOT, 'dist/linux-unpacked/harnu')))

/** The environment of an instance that shares nothing with the operator's own Harnu. */
function isolatedEnv(home, stubDir, extra = {}) {
  const env = { ...process.env, HOME: home }
  for (const key of Object.keys(env)) {
    if (/^(CLAUDE|HARNU|CAPY|ELECTRON_|VITE_|npm_|XDG_(CONFIG|DATA|CACHE|STATE)_HOME)/.test(key)) {
      delete env[key]
    }
  }
  env.XAUTHORITY ??= path.join(os.homedir(), '.Xauthority')
  env.PATH = `${stubDir}:${path.dirname(process.execPath)}:${env.PATH}`
  return Object.assign(env, extra)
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

/** What `/proc/<pid>/stat` says: ppid, session, state. `undefined` when there is no such process. */
function stat(pid) {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const rest = text.slice(text.lastIndexOf(')') + 2).split(' ')
    return { state: rest[0], ppid: Number(rest[1]), session: Number(rest[3]) }
  } catch {
    return undefined
  }
}
/** A zombie is dead: it only waits for its parent to read the exit. */
const alive = (pid) => {
  const s = stat(pid)
  return s !== undefined && s.state !== 'Z'
}
const allPids = () =>
  readdirSync('/proc')
    .filter((n) => /^\d+$/.test(n))
    .map(Number)
const cmdline = (pid) => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ')
  } catch {
    return ''
  }
}
const sessionMembers = (sid) => allPids().filter((pid) => stat(pid)?.session === sid && alive(pid))

/**
 * The live processes a run started, wherever they were re-parented to: each one inherited a HOME inside
 * `scratch`, or is still in the process session the app leads (`appPid`, spawned detached; a helper of the
 * app may have overwritten its environment). A process that only names `scratch` on its command line, or
 * sits in it, is someone else's: a `tail` on a run's log.
 */
function ofThisRun(scratch, appPid) {
  const home = `HOME=${scratch}${path.sep}`
  const environ = (pid) => {
    try {
      return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0')
    } catch {
      return []
    }
  }
  return allPids().filter(
    (pid) =>
      pid !== process.pid &&
      alive(pid) &&
      (stat(pid)?.session === appPid || environ(pid).some((entry) => entry.startsWith(home)))
  )
}

/**
 * Ends what `ofThisRun` finds. Returns the command lines it ended, and throws if one is still there: the
 * app's own child processes (its usage probe runs the stub `claude`) outlive a SIGKILL on main.
 */
async function endThisRun(scratch, appPid) {
  const ended = new Map()
  let left = ofThisRun(scratch, appPid)
  for (let i = 0; i < 25 && left.length; i++) {
    for (const pid of left) {
      const line = cmdline(pid).trim().replaceAll(scratch, '<scratch>')
      if (!ended.has(pid)) ended.set(pid, line)
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // already gone
      }
    }
    await sleep(200)
    left = ofThisRun(scratch, appPid)
  }
  if (left.length) throw new Error(`still running after the clean-up: ${left.join(', ')}`)
  return [...ended.values()]
}

/** The utility processes of this app (the PTY host is one; the network service is another). */
const utilityPids = (appPid) =>
  allPids().filter(
    (pid) => alive(pid) && cmdline(pid).includes('--type=utility') && descends(pid, appPid)
  )
function descends(pid, ancestor) {
  for (let at = pid, hops = 0; at > 1 && hops < 20; hops++) {
    if (at === ancestor) return true
    const s = stat(at)
    if (!s) return false
    at = s.ppid
  }
  return false
}

/** A JSON-RPC call to the control server of the instance (its URL and token are in its user data dir). */
function mcpClient(userData) {
  const config = JSON.parse(readFileSync(path.join(userData, 'harnu.mcp.json'), 'utf8'))
  const { url, headers } = config.mcpServers.harnu
  let session
  let n = 0
  const post = (body) =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body)
      const req = http.request(
        url,
        {
          method: 'POST',
          headers: {
            ...headers,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            ...(session ? { 'mcp-session-id': session } : {})
          }
        },
        (res) => {
          let text = ''
          res.on('data', (c) => (text += c))
          res.on('end', () => {
            if (res.headers['mcp-session-id']) session = res.headers['mcp-session-id']
            const line = text.split('\n').find((l) => l.startsWith('data:'))
            const json = line ? line.slice(5).trim() : text.trim()
            try {
              resolve(json ? JSON.parse(json) : {})
            } catch {
              reject(new Error(`bad reply (${res.statusCode}): ${text.slice(0, 200)}`))
            }
          })
        }
      )
      req.on('error', reject)
      req.end(data)
    })
  let ready
  const init = async () => {
    await post({
      jsonrpc: '2.0',
      id: ++n,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'pty-host-smoke', version: '1' }
      }
    })
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
  }
  return async (name, args) => {
    ready ??= init()
    await ready
    const reply = await post({
      jsonrpc: '2.0',
      id: ++n,
      method: 'tools/call',
      params: { name, arguments: args }
    })
    if (reply.error) throw new Error(`${name}: ${reply.error.message}`)
    const text = reply.result?.content?.find((c) => c.type === 'text')?.text
    const value = text ? JSON.parse(text) : {}
    if (reply.result?.isError || value.ok === false) {
      throw new Error(`${name} refused: ${text}`)
    }
    return value.result ?? value
  }
}

/** One run of the app: set-up, the end under test, the checks. Returns the lines to report. */
async function run(mode, scratch) {
  const home = path.join(scratch, `home-${mode}`)
  const folder = path.join(scratch, `project-${mode}`)
  const userData = path.join(scratch, `user-data-${mode}`)
  const stubDir = path.join(scratch, 'stub')
  for (const dir of [home, folder, userData]) mkdirSync(dir, { recursive: true })
  // The control server knows a folder by its Claude transcripts, so the project has one earlier session.
  const slugDir = path.join(home, '.claude', 'projects', folder.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(slugDir, { recursive: true })
  const stamp = new Date(Date.now() - 86_400_000).toISOString()
  writeFileSync(
    path.join(slugDir, '00000000-0000-4000-8000-000000000001.jsonl'),
    JSON.stringify({
      type: 'user',
      cwd: folder,
      sessionId: '00000000-0000-4000-8000-000000000001',
      timestamp: stamp,
      message: { role: 'user', content: 'an earlier session' }
    }) + '\n'
  )
  const log = openSync(path.join(scratch, `app-${mode}.log`), 'a')
  const app = spawn(
    BINARY,
    [`--user-data-dir=${userData}`, `--inspect=${PORT}`, '--no-sandbox', folder],
    {
      env: isolatedEnv(
        home,
        stubDir,
        process.argv.includes('--no-port') ? { HARNU_PTY_PORT: '0' } : {}
      ),
      detached: true,
      stdio: ['ignore', log, log]
    }
  )
  let exited = false
  app.on('exit', () => (exited = true))
  const lines = []
  /** What a passed run returns: the clean-up adds its line to it. A failed run prints its own. */
  let report = lines
  let failed = false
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
    const inspected = await until('the main process', () => mainEval('process.pid'))
    if (inspected !== app.pid)
      throw new Error(`port ${PORT} inspects pid ${inspected}, not the app`)
    const inMain = (body) =>
      mainEval(
        `(() => { const { BrowserWindow } = require('electron'); const win = BrowserWindow.getAllWindows()[0]; const wc = win.webContents; return (async () => { ${body} })() })()`
      )
    const page = (expression) =>
      inMain(
        `if (!wc.debugger.isAttached()) wc.debugger.attach('1.3'); const r = await wc.debugger.sendCommand('Runtime.evaluate', { expression: ${JSON.stringify(expression)}, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value`
      )

    const probe = async () =>
      JSON.parse(
        (await mainEval(`JSON.stringify(globalThis.__harnuPtyLinkProbe ?? null)`)) ?? 'null'
      )
    const needProbe = async () => {
      if (!(await probe())) {
        throw new Error('no probe in main: build with VITE_HARNU_ECHO_PROBE=1')
      }
    }
    const viaPort = !process.argv.includes('--no-port')
    /** One write through the page, and what the three witnesses say. */
    const writeAndWatch = async (label, sessionId, n) => {
      const ptyId = await until('the session PTY', () =>
        page(`window.api.ptyIdForSession(${JSON.stringify(sessionId)})`)
      )
      const marker = `port-${label}-${n}`
      // Retried until the link is active: a write before the switch goes by IPC and leaves no note.
      const deadline = Date.now() + 25_000
      let attempt = 0
      for (;;) {
        attempt++
        await page(
          `window.__echo = ''; window.__off?.(); window.__off = window.api.onPtyData(${JSON.stringify(ptyId)}, (d) => { window.__echo += d }); true`
        )
        const before = await probe()
        const relayedBefore = before.relayed[ptyId] ?? 0
        const wroteBefore = before.wrote.length
        const text = `${marker}-${attempt}`
        await page(
          `window.api.ptyWrite(${JSON.stringify(ptyId)}, ${JSON.stringify(text + '\r')}, true); true`
        )
        const echoed = await until('the echo in the page', () =>
          page(`window.__echo.includes(${JSON.stringify(text)})`)
        )
        await sleep(300)
        const after = await probe()
        const note = after.wrote.slice(wroteBefore).find((w) => w.data.includes(text))
        const relayed = (after.relayed[ptyId] ?? 0) - relayedBefore
        // With the port off the witness is the other way round: main relayed the echo itself.
        if (echoed && (viaPort ? note && relayed === 0 : !note && relayed > 0)) {
          return { ptyId, text, relayed, note, attempts: attempt }
        }
        if (Date.now() > deadline) {
          throw new Error(
            `${label}: echo=${echoed}, wrote note=${Boolean(note)}, ${relayed} pty:data relayed by main for ${ptyId} (after ${attempt} writes)`
          )
        }
        await sleep(500)
      }
    }
    const shot = async (name) => {
      const dir = path.join(ROOT, '.harnu/out')
      mkdirSync(dir, { recursive: true })
      const png = await inMain(`return (await wc.capturePage()).toPNG().toString('base64')`)
      writeFileSync(path.join(dir, name), Buffer.from(png, 'base64'))
    }

    const reloadWindow = async () => {
      await inMain('wc.reload(); return true')
      await sleep(500)
      await until('the window after the reload', () => inMain('return !wc.isLoading()'))
      await until('the sessions after the reload', () =>
        page(`${STORE}.folders.some((f) => f.path === ${JSON.stringify(folder)})`)
      )
    }

    /** The data-port checks (AC-39): see the header. Runs once the set-up above has a Claude session. */
    async function portChecks() {
      const out = []
      await needProbe()
      const describe = (r) =>
        `wrote note in main (${JSON.stringify(r.note.data)}), echo in the page, ${r.relayed} pty:data relayed by main for ${r.ptyId} (write ${r.attempts})`
      // The project's earlier session: it has a transcript, so its row outlives a reload.
      const sessionA = '00000000-0000-4000-8000-000000000001'
      const selectA = () => page(`${STORE}.select(${JSON.stringify(sessionA)}); true`)
      await selectA()
      const a = await writeAndWatch('attach', sessionA, 1)
      out.push(`✓ after attach: ${describe(a)}`)
      await shot('port-smoke-attach.png')

      await reloadWindow()
      // A new document shows nothing until something is selected, and hides what it does not show.
      await selectA()
      const b = await writeAndWatch('reload', sessionA, 2)
      if (b.ptyId !== a.ptyId)
        throw new Error(`the reload changed the PTY: ${a.ptyId} then ${b.ptyId}`)
      out.push(`✓ after a window reload: ${describe(b)}`)
      await shot('port-smoke-reload.png')

      const hostPid = stat(shell)?.ppid
      process.kill(hostPid, 'SIGKILL')
      await until('a new PTY host', () => {
        const hosts = utilityPids(app.pid).filter((pid) => pid !== hostPid)
        return hosts.length > 0
      })
      const sessionC = await until('a new session after the host was lost', () =>
        page(`${STORE}.createNewSession(${JSON.stringify(folder)})`)
      )
      const c = await writeAndWatch('host', sessionC, 3)
      out.push(
        `✓ after the PTY host (pid ${hostPid}) was killed and a new PTY opened: ${describe(c)}`
      )
      if (c.ptyId === a.ptyId) throw new Error('the new PTY has the old id')
      await shot('port-smoke-host.png')
      return out
    }

    /** The hidden-terminal checks (AC-44). `idB` is a Claude session to hide behind. */
    async function hideChecks(idB) {
      const out = []
      await needProbe()
      // A is the project's earlier session: it has a transcript, so its row outlives a reload.
      const idA = '00000000-0000-4000-8000-000000000001'
      const select = (id) => page(`${STORE}.select(${JSON.stringify(id)}); true`)
      await select(idA)
      const ptyId = await until('the session PTY', () =>
        page(`window.api.ptyIdForSession(${JSON.stringify(idA)})`)
      )
      const marks = (step) =>
        page(`performance.getEntriesByName('harnu-reveal:${ptyId}:${step}').length`)
      /** The terminal's text, and the numbers of the printed lines it holds. */
      const ticks = async () => {
        const text = (await page(`window.__harnuScreen?.(${JSON.stringify(idA)}) ?? ''`)) ?? ''
        return { text, n: [...text.matchAll(/^tick (\d+)$/gm)].map((m) => Number(m[1])) }
      }
      const consecutive = (n) => n.every((value, i) => i === 0 || value === n[i - 1] + 1)
      const counts = async () => (await probe()).copy[ptyId] ?? { delivered: 0, hidden: 0 }

      /** Main's copy keeps growing and nothing of it is stamped for the window. */
      const stillHidden = async (label) => {
        await sleep(1000)
        const before = await counts()
        await sleep(2000)
        const after = await counts()
        const hidden = after.hidden - before.hidden
        const delivered = after.delivered - before.delivered
        if (!(hidden > 0 && delivered === 0)) {
          throw new Error(
            `${label}: while hidden, ${hidden} chunks hidden and ${delivered} delivered`
          )
        }
        return `hidden count +${hidden}, delivered count +0`
      }
      const hide = async (other, label) => {
        await select(other)
        return stillHidden(label)
      }
      const show = async (label) => {
        const asked = await marks('request')
        const applied = await marks('applied')
        await select(idA)
        await until(
          `${label}: the reveal marks`,
          async () => (await marks('request')) > asked && (await marks('applied')) > applied
        )
        await sleep(500)
        const first = await ticks()
        await sleep(700)
        const second = await ticks()
        if (!consecutive(second.n) || !(second.n.at(-1) > first.n.at(-1))) {
          throw new Error(
            `${label}: lines not consecutive or not advancing: ${first.n.slice(-5)} then ${second.n.slice(-8)}`
          )
        }
        return `shown with ${second.n.length} consecutive lines up to tick ${second.n.at(-1)}, reveal marks present`
      }

      await until('the first printed lines', async () => (await ticks()).n.length > 5)
      out.push(`✓ hidden while printing: ${await hide(idB, 'hide')}`)
      out.push(`✓ ${await show('show')}`)

      await hide(idB, 'hide before the reload')
      await reloadWindow()
      const samePty = await page(`window.api.ptyIdForSession(${JSON.stringify(idA)})`)
      if (samePty !== ptyId) throw new Error(`the reload changed the PTY: ${ptyId} then ${samePty}`)
      out.push(
        `✓ window reloaded, same PTY ${ptyId}, not shown: ${await stillHidden('after the reload')}`
      )
      out.push(`✓ after the reload, ${await show('show after the reload')}`)
      // `idB` had no transcript, so its row is gone: hide behind a new session.
      const idC = await page(`${STORE}.createNewSession(${JSON.stringify(folder)})`)
      out.push(`✓ hidden again in the new document: ${await hide(idC, 'hide after the reload')}`)
      out.push(`✓ ${await show('second show after the reload')}`)
      const wrote = await writeAndWatch('hide', idA, 1)
      out.push(
        viaPort
          ? `✓ after the reload, a write left a wrote note in main and no pty:data was relayed for it`
          : `✓ after the reload, main relayed pty:data for it (${wrote.relayed} after one write)`
      )

      await select(idC)
      await sleep(500)
      await page(
        `window.api.ptyWrite(${JSON.stringify(ptyId)}, ${JSON.stringify('die\r')}, true); true`
      )
      // The PTY exits, main releases it and the last screen crosses to the preload.
      await sleep(2500)
      await select(idA)
      const ended = await until('the last screen of the ended session', async () => {
        const { text } = await ticks()
        return /last words[\s\S]*\[session ended\]/.test(text) && text
      })
      const last = [...ended.matchAll(/^tick (\d+)$/gm)].map((m) => Number(m[1]))
      if (!consecutive(last)) throw new Error(`gap before the last words: ${last.slice(-8)}`)
      out.push(
        `✓ ended while hidden, then shown: tick ${last.at(-1)}, the last line, then the exit line`
      )
      return out
    }

    await until('the window', () => inMain('return !wc.isLoading()'))
    await until('the folder in the sidebar', () =>
      page(`${STORE}.folders.some((f) => f.path === ${JSON.stringify(folder)})`)
    )
    await until('the control server', () => existsSync(path.join(userData, 'harnu.mcp.json')))
    const tool = mcpClient(userData)

    // A shell, as an agent terminal.
    // Pinned like "Add folder": a folder given on the command line is only in the page's list.
    await page(
      `window.api.userProjectsAdd({ path: ${JSON.stringify(folder)}, alias: 'smoke', addedAt: new Date().toISOString(), worktrees: [] })`
    )
    const adopted = await tool('adopt_folder', { folder })
    // The folder reaches the control server's list a moment after the renderer's store has it.
    const opened = await until('the folder to be known to the control server', () =>
      tool('spawn_terminal', { folder }).catch((error) => {
        if (!/PANE_FOLDER_UNKNOWN/.test(error.message)) throw error
        return null
      })
    ).catch((error) => {
      throw new Error(`${error.message} (adopt_folder said ${JSON.stringify(adopted)})`)
    })
    const terminalId = opened.terminalId ?? opened.paneId ?? opened.result?.terminalId
    if (!terminalId) throw new Error(`spawn_terminal gave no terminal: ${JSON.stringify(opened)}`)
    const type = (input, waitFor) =>
      tool('send_terminal', { terminalId, input, keys: ['Enter'], waitFor })
    const shellPid = async () => {
      const r = await type('echo "PID=$$="', { pattern: 'PID=\\d+=', timeoutMs: 15000 })
      const m = /PID=(\d+)=/.exec(
        r.output
          .split('\n')
          .filter((l) => !l.includes('echo'))
          .join('\n')
      )
      if (!m) throw new Error(`no pid in the echo: ${JSON.stringify(r.output)}`)
      return Number(m[1])
    }
    const shell = await until('the shell echo', () => shellPid())
    const typed = await type('echo smoke_$((20+22))', { pattern: 'smoke_42', timeoutMs: 10000 })
    if (!typed.output.includes('smoke_42')) throw new Error('the shell did not echo what was typed')
    lines.push(`✓ typed into the shell (pid ${shell}) and read the echo`)

    // AC-50: the shell asks where the cursor is, and the model worker of the packaged build answers.
    // Read while the shell is the only PTY, so an `answered` line can only be its own.
    const asked = await type(
      `bash -c 'printf "\\033[6n"; IFS= read -rs -t 10 -d R p; echo "CPR=\${p#*\\[}="'`,
      { pattern: 'CPR=\\d+;\\d+=', timeoutMs: 15000 }
    )
    const at = /CPR=(\d+;\d+)=/.exec(asked.output)?.[1]
    if (!at) throw new Error(`no cursor position came back: ${JSON.stringify(asked.output)}`)
    const screens = () =>
      readFileSync(path.join(scratch, `app-${mode}.log`), 'utf8')
        .split('\n')
        .filter((line) => line.startsWith('[pty-host] screen models '))
    await until('the answered line', () => screens().some((line) => line.includes(' answered ')))
    const up = screens().find((line) => line.includes(' up '))
    if (!up?.includes('app.asar')) {
      throw new Error(
        `the model worker did not start from the packaged app: ${screens().join(' | ')}`
      )
    }
    const lost = screens().filter((line) => / (restarted|stopped|inThread) /.test(line))
    if (lost.length) throw new Error(`the model worker was lost: ${lost.join(' | ')}`)
    lines.push(
      `✓ the shell was told its cursor is at ${at}; main's log: ${screens()
        .map((line) => line.replace('[pty-host] screen models ', ''))
        .join(' | ')
        .replaceAll(ROOT, '<repo>')}`
    )

    // A background job in the shell's session that ignores the hangup.
    const bg = await type("(trap '' HUP; exec sleep 3000) & echo BG=$!=", {
      pattern: 'BG=\\d+=',
      timeoutMs: 10000
    })
    const bgPid = Number(/BG=(\d+)=/.exec(bg.output.replace(/echo BG=\$!=/, ''))?.[1])
    if (!bgPid) throw new Error('no background job pid')
    await until('the job to ignore the hangup', () => {
      const s = readFileSync(`/proc/${bgPid}/status`, 'utf8')
      const mask = /^SigIgn:\s+([0-9a-f]+)/m.exec(s)?.[1]
      return mask && (BigInt('0x' + mask) & 1n) === 1n
    })

    // Opened after the shell, as the spec orders it. node-pty on Linux leaves a PTY's master open in the
    // shells started after it (no FD_CLOEXEC), so a job that ignores SIGHUP in a LATER shell would keep an
    // EARLIER session's PTY open when main is killed. Shell first, then Claude, keeps that out of this check;
    // docs/dev/pty-host.md records the limit.
    // A Claude session: the stub `claude` on PATH stands in for the CLI.
    const sessionId = await page(`${STORE}.createNewSession(${JSON.stringify(folder)})`)
    if (!sessionId) throw new Error('no Claude session was created')
    await until('the Claude session PTY', () =>
      page(`window.api.ptyIdForSession(${JSON.stringify(sessionId)})`)
    )
    // The stub runs under `node`; a wrapper shell that merely names it on its command line is not it.
    const stubLine = `${process.execPath} ${path.join(stubDir, 'claude')}`
    const claudePid = await until('the stub claude', () =>
      allPids().find(
        (p) =>
          alive(p) &&
          cmdline(p).trim().startsWith(stubLine) &&
          !cmdline(p).includes('--version') &&
          // In a PTY: its own session, not the one of the app that started it.
          stat(p)?.session !== app.pid
      )
    )

    // The host is the process that holds the shell: a utility process of the app, never main itself.
    const host = stat(shell)?.ppid
    if (!host || host === app.pid || !utilityPids(app.pid).includes(host)) {
      throw new Error(
        `the shell's parent (pid ${host}) is not a utility process of the app; utility processes: ${utilityPids(
          app.pid
        )
          .map((pid) => `${pid} ${cmdline(pid).slice(0, 160)}`)
          .join(' | ')}`
      )
    }
    for (const [what, pid] of [
      ['shell', shell],
      ['Claude session', claudePid]
    ]) {
      if (!descends(pid, host)) {
        const chain = []
        for (let at = pid; at > 1 && chain.length < 8; at = stat(at)?.ppid ?? 0) {
          chain.push(`${at} ${cmdline(at).slice(0, 70)}`)
        }
        throw new Error(
          `the ${what} (pid ${pid}) is not under the PTY host (pid ${host}): ${chain.join(' <- ')}`
        )
      }
    }
    lines.push(
      `✓ the PTY host (pid ${host}) holds the shell (${shell}) and the Claude session (${claudePid})`
    )

    if (mode === 'port') {
      report = await portChecks()
      return report
    }
    if (mode === 'hide') {
      report = await hideChecks(sessionId)
      return report
    }

    // A reload keeps an agent terminal.
    await inMain('wc.reload(); return true')
    await sleep(500)
    await until('the window after the reload', () => inMain('return !wc.isLoading()'))
    const after = await until('the shell after the reload', () => shellPid())
    if (after !== shell) throw new Error(`the reload changed the shell: ${shell} then ${after}`)
    lines.push(`✓ reloaded the window; the same shell (pid ${after}) answered`)

    // The end under test.
    const clock = Date.now()
    if (mode === 'quit') {
      node.send('Runtime.evaluate', {
        expression: `require('electron').app.quit()`,
        includeCommandLineAPI: true
      })
    } else {
      process.kill(app.pid, 'SIGKILL')
    }
    const gone = (pid) => !alive(pid)
    const leftovers = () => {
      const left = []
      if (!gone(host)) left.push(`PTY host ${host}`)
      if (!gone(shell)) left.push(`shell ${shell}`)
      if (!gone(claudePid)) left.push(`Claude ${claudePid}`)
      if (mode === 'quit')
        for (const pid of sessionMembers(shell)) left.push(`session member ${pid}`)
      return left
    }
    let left = leftovers()
    while (left.length && Date.now() - clock < DEADLINE_MS) {
      await sleep(50)
      left = leftovers()
    }
    const took = Date.now() - clock
    if (left.length) {
      const detail = [shell, claudePid, host]
        .map((pid) => `${pid}: ${JSON.stringify(stat(pid))} ${cmdline(pid).slice(0, 60)}`)
        .join(' | ')
      const holders = allPids().filter((pid) => {
        try {
          return readdirSync(`/proc/${pid}/fd`).some((fd) => {
            try {
              return readlinkSync(`/proc/${pid}/fd/${fd}`) === '/dev/ptmx'
            } catch {
              return false
            }
          })
        } catch {
          return false
        }
      })
      const masters = (pid) => {
        try {
          return readdirSync(`/proc/${pid}/fd`)
            .filter((fd) => {
              try {
                return readlinkSync(`/proc/${pid}/fd/${fd}`) === '/dev/ptmx'
              } catch {
                return false
              }
            })
            .map(
              (fd) =>
                `fd${fd}:${/tty-index:\s*(\d+)/.exec(readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8'))?.[1]}`
            )
        } catch {
          return []
        }
      }
      const own = holders.filter((pid) => cmdline(pid).includes('sleep 3000') || pid === claudePid)
      throw new Error(
        `after ${took} ms still there: ${left.join(', ')} (${detail}) holders: ${own.map((pid) => pid + ' ' + masters(pid).join(',')).join(' | ')}; claude fd0 -> ${(() => {
          try {
            return readlinkSync(`/proc/${claudePid}/fd/0`)
          } catch {
            return '?'
          }
        })()}`
      )
    }
    lines.push(
      mode === 'quit'
        ? `✓ quit: no PTY host, shell, Claude or session member left after ${took} ms (limit ${DEADLINE_MS})`
        : `✓ SIGKILL on main: no PTY host, shell or Claude left after ${took} ms (limit ${DEADLINE_MS})`
    )
    if (mode === 'sigkill') {
      const survived = alive(bgPid)
      lines.push(
        survived
          ? `- the background job (pid ${bgPid}) ignored the hangup and survived; ended by pid`
          : `- the background job (pid ${bgPid}) did not survive`
      )
    } else if (alive(bgPid)) {
      throw new Error(`the background job ${bgPid} outlived the quit`)
    } else {
      lines.push(`✓ the job that ignores SIGHUP (pid ${bgPid}) was ended by the quit`)
    }
    return lines
  } catch (error) {
    failed = true
    try {
      console.error(
        readFileSync(path.join(scratch, `app-${mode}.log`), 'utf8')
          .split('\n')
          .slice(-15)
          .join('\n')
      )
    } catch {
      // no log to show
    }
    throw error
  } finally {
    node?.close()
    // Only what this run started: the app's process group, then everything that run left behind.
    if (!exited) {
      try {
        process.kill(-app.pid, 'SIGKILL')
      } catch {
        // already gone
      }
      for (let i = 0; i < 25 && !exited; i++) await sleep(200)
    }
    const ended = await endThisRun(scratch, app.pid)
    const cleanedUp = ended.length
      ? `✓ nothing this run started is left (${ended.length} ended here: ${ended.map((line) => line.slice(0, 120)).join(' | ')})`
      : '✓ nothing this run started is left (none had to be ended here)'
    // A run that threw returns no lines for `main` to print.
    if (failed) console.log(`${mode}: ${cleanedUp}`)
    else report.push(cleanedUp)
  }
}

async function main() {
  if (process.platform !== 'linux')
    throw new Error('this smoke runs on Linux; macOS and Windows are by hand')
  if (!existsSync(BINARY)) throw new Error(`no build at ${BINARY} (run npm run build:unpack)`)
  if (await nodeTarget(PORT).catch(() => null)) throw new Error(`port ${PORT} already answers`)
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'harnu-ptyhost-')))
  const stub = path.join(scratch, 'stub')
  mkdirSync(stub)
  // The stand-in for the `claude` CLI: it lives until it is ended, and leaves on the hangup like the CLI does
  // (a program that inherited SIGHUP as ignored would not, whatever Harnu does).
  // For the hidden run it also prints numbered lines, and ends with a last one when told `die`.
  const body = process.argv.includes('--hide-run')
    ? `let n = 0\nsetInterval(() => console.log('tick ' + ++n), 100)\nprocess.stdin.on('data', (d) => { if (String(d).includes('die')) { console.log('last words'); process.exit(0) } })\n`
    : 'setInterval(() => {}, 1 << 30)\n'
  writeFileSync(
    path.join(stub, 'claude'),
    `#!${process.execPath}\nif (process.argv.includes('--version')) { console.log('2.1.240 (Claude Code)'); process.exit(0) }\nprocess.on('SIGHUP', () => process.exit(0))\n${body}`
  )
  chmodSync(path.join(stub, 'claude'), 0o755)
  const report = []
  let failure
  try {
    const modes = process.argv.includes('--port-run')
      ? ['port']
      : process.argv.includes('--hide-run')
        ? ['hide']
        : ['quit', 'sigkill']
    for (const mode of modes) {
      report.push(`${mode}:`)
      for (const line of await run(mode, scratch)) report.push(`  ${line}`)
    }
  } catch (error) {
    failure = error
  } finally {
    console.log(report.join('\n'))
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
  if (failure) {
    console.error(`✗ ${failure.message}`)
    process.exit(1)
  }
  console.log(`✓ every run passed (Linux ${os.release()}, ${os.cpus().length} cores)`)
}

await main()
process.exit(0)
