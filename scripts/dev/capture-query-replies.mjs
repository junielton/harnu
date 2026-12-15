#!/usr/bin/env node
/**
 * Records what a consumer terminal of the real app (xterm with its addons) answers to every
 * terminal query (spec 2026-12-09 typing path, S-5a, AC-24). Linux only.
 *
 *   npm run build:unpack     # on the commit whose replies are being recorded: no silencer yet
 *   node scripts/dev/capture-query-replies.mjs [--port 9448] [--binary <path>] [--out <path>]
 *
 * It starts that build as a second instance with its own HOME and user data dir, sizes the window
 * until a shell pane is 120 x 40, and runs this same file inside one new pane per case. The program
 * writes the case's output one escape sequence at a time and reads from its stdin what the terminal
 * answered to it, so each reply is the one xterm sent in that state. After every sequence it asks for
 * the report of a mode no terminal has (`CSI ? 7777 $ p`); that answer marks the end of the replies.
 *
 * Focus and mouse reports are dropped: they are input, not replies. Rerunning this against a build
 * that already has the silencer records the host's replies instead, which proves nothing.
 */
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, nodeTarget, sleep } from './liveness-bench/cdp.mjs'

const SELF = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(SELF), '../..')
const STARTUPS = path.join(ROOT, 'tests/fixtures/cli-startup')
const STORE = `document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('sessions')`
const COLS = 120
const ROWS = 40
const ESC = '\x1b'
const BEL = '\x07'
const ST = `${ESC}\\`
const RESET = `${ESC}c`
const SENTINEL = `${ESC}[?7777$p`
const SENTINEL_REPLY = `${ESC}[?7777;0$y`

/* eslint-disable no-control-regex */
/** One whole escape sequence: CSI, a string sequence with its terminator, or a short ESC form. */
const SEQUENCE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]P_^X][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])/g
/** Input the terminal sends on its own: focus and mouse reports. */
const INPUT = /\x1b\[[IO]|\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3}/g
/** A sequence that asks for something, so its silence is recorded too. */
const QUERY =
  /^\x1b(?:\[[0-?]*c|\[\??\d*n|\[\??\d*\$p|\[[\d;]*t$|\[\?[\d;]*S|\[\?u|\[>0?q|P[$+]q|\]\d+;[^\x07\x1b]*\?|_G[^\x1b]*a=q|Z)/
/* eslint-enable no-control-regex */

const osc = (body, end = ST) => `${ESC}]${body}${end}`
const csi = (body) => `${ESC}[${body}`
const rqss = (body) => `${ESC}P$q${body}${ST}`
const rqm = (mode, prefix = '?') => csi(`${prefix}${mode}$p`)

const DEC_MODES = [
  1, 3, 6, 7, 8, 9, 12, 25, 45, 47, 66, 67, 80, 1000, 1002, 1003, 1004, 1005, 1006, 1007, 1015,
  1016, 1047, 1048, 1049, 2004, 2026, 2027, 2031
]
const ANSI_MODES = [2, 4, 12, 20, 99]
const allModes = () => [...ANSI_MODES.map((m) => rqm(m, '')), ...DEC_MODES.map((m) => rqm(m))]

/** Report forms the three recordings do not all send, each in the states that change the answer. */
const PROBES = {
  identity: [
    csi('c'),
    csi('0c'),
    csi('1c'),
    csi('>c'),
    csi('>0c'),
    csi('>1c'),
    csi('=c'),
    csi('>q'),
    csi('?u'),
    `${ESC}P+q544e${ST}`,
    osc('7501;?', BEL),
    osc('7501;?'),
    `${ESC}Z`,
    `\x05${csi('0m')}`,
    `${ESC}_Gi=1,a=q,s=1,v=1;AAAA${ST}`
  ],
  cursor: [
    csi('5n'),
    csi('6n'),
    csi('?6n'),
    csi('?15n'),
    csi('?25n'),
    csi('?26n'),
    csi('?53n'),
    csi('10;20H'),
    csi('6n'),
    csi('?6n'),
    csi('5;30r'),
    csi('?6h'),
    csi('3;4H'),
    csi('6n'),
    csi('?6l'),
    `${csi('1;1H')}${'x'.repeat(COLS)}${csi('6n')}`,
    csi('6n'),
    `${csi('2;1H')}wide 漢字 ${csi('6n')}`,
    csi('6n')
  ],
  modes: [
    ...allModes(),
    csi('4h'),
    csi('?1h'),
    csi('?6h'),
    csi('?7l'),
    csi('?25l'),
    csi('?45h'),
    csi('?66h'),
    csi('?1000h'),
    csi('?1006h'),
    csi('?2004h'),
    csi('?2026h'),
    ...allModes(),
    csi('?2026l'),
    csi('?1002h'),
    rqm(1000),
    rqm(1002),
    csi('?1003h'),
    rqm(1002),
    rqm(1003),
    csi('?1016h'),
    rqm(1006),
    rqm(1016),
    csi('?1049h'),
    rqm(1049),
    rqm(47),
    csi('?1049l'),
    rqm(1049)
  ],
  settings: [
    rqss('"q'),
    rqss('"p'),
    rqss('r'),
    rqss('m'),
    rqss(' q'),
    rqss('zz'),
    csi('5;30r'),
    rqss('r'),
    csi('1"q'),
    rqss('"q'),
    csi('4 q'),
    rqss(' q'),
    csi('5 q'),
    rqss(' q'),
    csi('31m'),
    rqss('m')
  ],
  window: [
    csi('14t'),
    csi('14;2t'),
    csi('16t'),
    csi('18t'),
    csi('11t'),
    csi('13t'),
    csi('19t'),
    csi('20t'),
    csi('21t')
  ],
  graphics: [
    csi('?1;1;0S'),
    csi('?1;4;0S'),
    csi('?1;3;64S'),
    csi('?1;1;0S'),
    csi('?1;2;0S'),
    csi('?1;1;0S'),
    csi('?1;3;9999S'),
    csi('?1;9;0S'),
    csi('?2;1;0S'),
    csi('?2;4;0S'),
    csi('?2;9;0S'),
    csi('?3;1;0S'),
    csi('?1;3;64S'),
    csi('!p'),
    csi('?1;1;0S'),
    csi('?1;3;64S'),
    RESET,
    csi('?1;1;0S'),
    csi('c')
  ],
  colours: [
    osc('10;?'),
    osc('11;?'),
    osc('12;?'),
    osc('10;?', BEL),
    osc('11;?', BEL),
    osc('10;?;?;?'),
    ...[0, 1, 7, 8, 15, 16, 231, 232, 255].map((i) => osc(`4;${i};?`)),
    osc('4;1;?;2;?'),
    osc('104'),
    osc('11;#102030'),
    osc('11;?'),
    osc('10;rgb:ff/80/00;?'),
    osc('10;?'),
    osc('12;#0f0;?'),
    osc('4;1;rgb:ff/00/00'),
    osc('4;1;?'),
    osc('4;2;#123456;3;?'),
    osc('4;2;?'),
    RESET,
    osc('11;?'),
    osc('4;1;?'),
    osc('111'),
    osc('11;?'),
    osc('104;1'),
    osc('4;1;?'),
    osc('4;2;?'),
    osc('104'),
    osc('4;2;?'),
    osc('110'),
    osc('10;?'),
    osc('112'),
    osc('12;?')
  ]
}

function option(name, fallback) {
  const at = process.argv.indexOf(name)
  return at === -1 ? fallback : process.argv[at + 1]
}

/** `output` cut after each escape sequence: the chunk to write and the sequence it ends with. */
function tokens(output) {
  const found = []
  let from = 0
  for (const match of output.matchAll(SEQUENCE)) {
    const end = match.index + match[0].length
    found.push({ chunk: output.slice(from, end), sequence: match[0], end })
    from = end
  }
  if (from < output.length) {
    found.push({ chunk: output.slice(from), sequence: '', end: output.length })
  }
  return found
}

// ---- inside a shell pane -----------------------------------------------------------------------

/** `--size <file>`: keeps the pane's grid in `file` for as long as the pane lives. */
async function reportSize(file) {
  const write = () => writeFileSync(file, `${process.stdout.columns} ${process.stdout.rows}`)
  process.stdout.on('resize', write)
  write()
  for (;;) await sleep(1000)
}

/** `--program <case.json> <result.json>`: writes the case to the terminal and records its answers. */
async function runCase(caseFile, resultFile) {
  const { output } = JSON.parse(readFileSync(caseFile, 'utf8'))
  const done = (result) => {
    writeFileSync(`${resultFile}.tmp`, JSON.stringify(result))
    renameSync(`${resultFile}.tmp`, resultFile)
  }
  const { columns, rows } = process.stdout
  if (columns !== COLS || rows !== ROWS) return done({ error: `pane is ${columns} x ${rows}` })
  process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')
  let input = ''
  process.stdin.on('data', (data) => (input += data))
  const exchange = async (chunk) => {
    input = ''
    await new Promise((resolve) => process.stdout.write(chunk + SENTINEL, resolve))
    const end = Date.now() + 10_000
    while (!input.includes(SENTINEL_REPLY)) {
      if (Date.now() > end) throw new Error(`no end mark after ${JSON.stringify(chunk)}`)
      await sleep(2)
    }
    return input.slice(0, input.indexOf(SENTINEL_REPLY)).replace(INPUT, '')
  }
  try {
    await exchange(RESET)
    const replies = []
    for (const { chunk, sequence, end } of tokens(output)) {
      const reply = await exchange(chunk)
      if (reply || QUERY.test(sequence)) replies.push({ end, query: sequence, reply })
    }
    done({ replies })
  } catch (error) {
    done({ error: error.message })
  }
  process.stdin.setRawMode(false)
  process.stdin.pause()
}

// ---- the driver --------------------------------------------------------------------------------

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

/** The theme a consumer xterm is built with, read the way `terminalTheme.ts` reads it. */
const THEME = `(() => {
  const css = getComputedStyle(document.documentElement)
  const v = (name) => css.getPropertyValue(name).trim() || '#000'
  const ansi = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
  const theme = { background: v('--color-bg'), foreground: v('--color-text'), cursor: v('--color-accent') }
  for (const name of ansi) {
    theme[name] = v('--term-ansi-' + name)
    theme['bright' + name[0].toUpperCase() + name.slice(1)] = v('--term-ansi-bright-' + name)
  }
  return { id: document.documentElement.getAttribute('data-theme'), colors: theme }
})()`

async function drive() {
  const port = Number(option('--port', 9448))
  const binary = path.resolve(option('--binary', path.join(ROOT, 'dist/linux-unpacked/harnu')))
  const out = path.resolve(
    option('--out', path.join(ROOT, 'tests/fixtures/terminal-query-replies.json'))
  )
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
  if (git('status', '--porcelain', '--', 'src', 'package.json', 'package-lock.json')) {
    throw new Error('src or package.json differ from HEAD: build and record a committed base')
  }
  if (!existsSync(binary)) throw new Error(`no build at ${binary}`)
  if (await nodeTarget(port).catch(() => null)) {
    throw new Error(`port ${port} already answers: something else is being inspected there`)
  }
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'harnu-queries-')))
  const home = path.join(scratch, 'home')
  const folder = path.join(scratch, 'project')
  const userData = path.join(scratch, 'user-data')
  for (const dir of [home, folder, userData]) mkdirSync(dir)
  const log = openSync(path.join(scratch, 'app.log'), 'a')

  const app = spawn(
    binary,
    [`--user-data-dir=${userData}`, `--inspect=${port}`, '--no-sandbox', folder],
    { env: isolatedEnv(home), detached: true, stdio: ['ignore', log, log] }
  )
  let exited = false
  app.on('exit', () => (exited = true))
  let node
  try {
    const target = await until('the inspector', () => nodeTarget(port))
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
      throw new Error(`port ${port} is inspecting pid ${inspected}, not the app (pid ${app.pid})`)
    }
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
    await inMain('win.show(); win.focus(); if (win.isMaximized()) win.unmaximize(); return true')

    const openShell = async (command) => {
      const id = await page(
        `${STORE}.createFolderTerminal(${JSON.stringify(folder)}, { cmd: 'bash', args: ['--norc'] })`
      )
      const ptyId = await until('a shell', () =>
        page(`window.api.ptyIdForSession(${JSON.stringify(id)})`)
      )
      await sleep(1000)
      await page(
        `window.api.ptyWrite(${JSON.stringify(ptyId)}, ${JSON.stringify(`${command}\r`)}); true`
      )
    }
    const run = (...args) => [process.execPath, SELF, ...args].map((a) => `'${a}'`).join(' ')

    const sizeFile = path.join(scratch, 'size')
    await openShell(run('--size', sizeFile))
    await until('the pane size', () => existsSync(sizeFile))
    let [width, height] = [1400, 900]
    await until(
      `a ${COLS} x ${ROWS} pane`,
      async () => {
        await inMain(`win.setContentSize(${width}, ${height}); return true`)
        await sleep(900)
        const [cols, rows] = readFileSync(sizeFile, 'utf8').split(' ').map(Number)
        if (cols === COLS && rows === ROWS) return true
        width += Math.sign(COLS - cols) * Math.max(3, Math.abs(COLS - cols) * 8)
        height += Math.sign(ROWS - rows) * Math.max(5, Math.abs(ROWS - rows) * 17)
        return false
      },
      60_000
    )
    const theme = await page(THEME)

    const record = async (name, output) => {
      const caseFile = path.join(scratch, `${name}.json`)
      const resultFile = path.join(scratch, `${name}.result.json`)
      writeFileSync(caseFile, JSON.stringify({ output }))
      await openShell(run('--program', caseFile, resultFile))
      await until(`the replies of ${name}`, () => existsSync(resultFile), 300_000)
      const result = JSON.parse(readFileSync(resultFile, 'utf8'))
      if (result.error) throw new Error(`${name}: ${result.error}`)
      console.log(`${name}: ${result.replies.filter((r) => r.reply).length} replies`)
      return result.replies
    }

    const cases = []
    for (const cli of ['claude', 'codex', 'agy']) {
      const file = `cli-startup/${cli}.txt`
      const output = readFileSync(path.join(STARTUPS, `${cli}.txt`), 'utf8')
      cases.push({ name: cli, file, replies: await record(cli, output) })
    }
    for (const [name, probes] of Object.entries(PROBES)) {
      const output = probes.join('')
      cases.push({ name, output, replies: await record(name, output) })
    }

    // What the pane itself said its cell measures (CSI 16 t): the input a model needs for it.
    const sized = cases.find((c) => c.name === 'window').replies.find((r) => r.query === csi('16t'))
    const [, height16, width16] = sized.reply.match(/6;(\d+);(\d+)t/)
    const version = await mainEval(`require('electron').app.getVersion()`)
    const fixture = {
      recordedBy: 'scripts/dev/capture-query-replies.mjs',
      recordedFrom: { commit: git('rev-parse', 'HEAD'), harnu: version },
      grid: { cols: COLS, rows: ROWS },
      theme,
      cell: { width: Number(width16), height: Number(height16) },
      note: 'Each case starts from a reset terminal. `end` is the offset in the case output just after the sequence that was answered. Focus and mouse reports are input and are left out.',
      cases
    }
    writeFileSync(out, `${JSON.stringify(fixture, null, 2)}\n`)
    console.log(`written: ${path.relative(ROOT, out)}`)
  } catch (error) {
    console.error(
      readFileSync(path.join(scratch, 'app.log'), 'utf8').split('\n').slice(-15).join('\n')
    )
    throw error
  } finally {
    if (node) {
      // Quitting kills the shells it spawned (`before-quit`), and with them the programs in them.
      node.send('Runtime.evaluate', {
        expression: `require('electron').app.quit()`,
        includeCommandLineAPI: true
      })
      for (let i = 0; i < 50 && !exited; i++) await sleep(200)
      node.close()
    }
    // Whatever is left of this run only: the app's own process group.
    if (!exited) process.kill(-app.pid, 'SIGKILL')
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

if (process.argv[2] === '--size') await reportSize(process.argv[3])
else if (process.argv[2] === '--program') await runCase(process.argv[3], process.argv[4])
else await drive()
process.exit(process.exitCode ?? 0)
