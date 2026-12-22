#!/usr/bin/env node
/**
 * Which terminal queries Claude Code, Codex and Antigravity (`agy`) send at startup, and whether
 * they draw their UI when nobody answers (spec 2026-12-09 typing path, Problem; AC-3).
 *
 * Each CLI runs twice in an empty folder under node-pty at 120 x 40, fed to a headless xterm:
 *   answered    the replies go back to the program: the headless xterm's own (cursor position,
 *               device attributes, DECRQM) plus colour, keyboard-protocol and version replies, which
 *               it does not give;
 *   unanswered  nothing is written back.
 *
 * Nothing is typed, so no prompt is sent to any model. It needs the CLIs installed and signed in,
 * so it runs on a developer machine only.
 *
 *   node scripts/dev/bench/cli-queries.mjs [--seconds 15] [--runs 3] [claude codex agy]
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import os from 'node:os'
import path from 'node:path'
import pty from 'node-pty'
import headless from '@xterm/headless'

const { Terminal } = headless
export const CLIS = ['claude', 'codex', 'agy']
const COLS = 120
const ROWS = 40
/**
 * Overrides that last for this run only. Codex otherwise opens on an "update available" menu when a
 * newer release exists, and its own UI is what is measured. Claude Code connects remote control when
 * the account has it on at startup, which would open a session on claude.ai for every run.
 */
const ARGS = {
  claude: ['--settings', '{"remoteControlAtStartup":false}'],
  codex: ['-c', 'check_for_update_on_startup=false']
}
/** Non-blank rows that count as "the program drew its UI". */
const UI_ROWS = 5
const ESC = '\x1b'

/** Every query kind looked for, by the bytes a program writes to ask it. */
/* eslint-disable no-control-regex */
const QUERIES = [
  ['primary device attributes (CSI c)', /\x1b\[0?c/g],
  ['secondary device attributes (CSI > c)', /\x1b\[>0?c/g],
  ['cursor position (CSI 6 n)', /\x1b\[\??6n/g],
  ['status report (CSI 5 n)', /\x1b\[5n/g],
  ['mode query (DECRQM)', /\x1b\[\??\d+\$p/g],
  ['foreground colour (OSC 10)', /\x1b\]10;\?(?:\x07|\x1b\\)/g],
  ['background colour (OSC 11)', /\x1b\]11;\?(?:\x07|\x1b\\)/g],
  ['palette colour (OSC 4)', /\x1b\]4;\d+;\?/g],
  ['OSC 7501 query', /\x1b\]7501;\?(?:\x07|\x1b\\)/g],
  ['keyboard protocol (CSI ? u)', /\x1b\[\?u/g],
  ['version (CSI > q)', /\x1b\[>0?q/g],
  ['window size (CSI t)', /\x1b\[1[468]t/g],
  ['terminfo string (DCS + q)', /\x1bP\+q/g],
  ['setting report (DCS $ q)', /\x1bP\$q/g],
  ['graphics protocol (APC G a=q)', /\x1b_G[^\x1b]*a=q/g]
]
/* eslint-enable no-control-regex */

/** The environment a fresh terminal gives a program: nothing of the session this script runs in. */
function cleanEnv() {
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
  for (const key of Object.keys(env)) {
    if (
      /^(CLAUDE|HARNU|CAPY|CODEX|ANTIGRAVITY|AGY|ANTHROPIC|TERM_PROGRAM|VTE_|KITTY|WT_|TERM_SESSION|NO_COLOR|FORCE_COLOR|CI$)/.test(
        key
      )
    ) {
      delete env[key]
    }
  }
  return env
}

/** The replies a full terminal gives and the headless xterm does not. */
function addMissingAnswers(term, send) {
  const colours = { 10: 'd8d8/d8d8/dede', 11: '1a1a/1a1a/1f1f' }
  for (const [code, rgb] of Object.entries(colours)) {
    term.parser.registerOscHandler(Number(code), (data) => {
      if (data !== '?') return false
      send(`${ESC}]${code};rgb:${rgb}${ESC}\\`)
      return true
    })
  }
  term.parser.registerCsiHandler({ prefix: '?', final: 'u' }, () => {
    send(`${ESC}[?0u`)
    return true
  })
  term.parser.registerCsiHandler({ prefix: '>', final: 'q' }, () => {
    send(`${ESC}P>|bench 1.0${ESC}\\`)
    return true
  })
}

const rowsOf = (term) =>
  Array.from(
    { length: term.rows },
    (_, i) =>
      term.buffer.active.getLine(term.buffer.active.baseY + i)?.translateToString(true) ?? ''
  )

/**
 * Run `cli` in an empty folder for `seconds` and return what it printed. `answer` sends the terminal's
 * replies back to it. The process is killed at the end, and the folder removed.
 */
export async function captureStartup(cli, { answer, seconds }) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'harnu-cli-startup-'))
  const term = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true })
  const env = cleanEnv()
  const started = performance.now()
  const proc = pty.spawn(cli, ARGS[cli] ?? [], {
    name: 'xterm-256color',
    cols: COLS,
    rows: ROWS,
    cwd: folder,
    env
  })
  let exited = false
  const send = (data) => {
    if (answer && !exited) proc.write(data)
  }
  if (answer) {
    term.onData(send)
    addMissingAnswers(term, send)
  }
  let output = ''
  const arrivals = []
  let uiAtMs = null
  proc.onData((data) => {
    arrivals.push({ at: performance.now() - started, end: output.length + data.length })
    output += data
    term.write(data, () => {
      if (uiAtMs === null && rowsOf(term).filter((row) => row.trim()).length >= UI_ROWS) {
        uiAtMs = performance.now() - started
      }
    })
  })
  proc.onExit(() => {
    exited = true
  })
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
  const exitedEarly = exited
  if (!exited) proc.kill('SIGKILL')
  await new Promise((resolve) => term.write('', resolve))
  rmSync(folder, { recursive: true, force: true })
  return { output, arrivals, uiAtMs, screen: rowsOf(term), folder, exitedEarly }
}

/** When the byte at `index` arrived, in ms after the spawn. */
function timeOf(arrivals, index) {
  return arrivals.find((a) => index < a.end)?.at ?? null
}

export function queriesIn({ output, arrivals }) {
  const found = []
  for (const [name, pattern] of QUERIES) {
    const times = [...output.matchAll(pattern)].map((m) => timeOf(arrivals, m.index))
    if (times.length) {
      found.push({ name, count: times.length, firstMs: times[0], lastMs: times[times.length - 1] })
    }
  }
  return found.sort((a, b) => a.firstMs - b.firstMs)
}

export function versionOf(cli) {
  return execFileSync(cli, ['--version'], { encoding: 'utf8', env: cleanEnv() })
    .trim()
    .split('\n')[0]
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

async function main() {
  const args = process.argv.slice(2)
  const option = (name, fallback) => {
    const at = args.indexOf(name)
    if (at === -1) return fallback
    const [, value] = args.splice(at, 2)
    return Number(value)
  }
  const seconds = option('--seconds', 15)
  const runs = option('--runs', 3)
  const clis = args.length ? args : CLIS
  console.log(
    `load average: ${os
      .loadavg()
      .map((n) => n.toFixed(2))
      .join(' ')}`
  )
  for (const cli of clis) {
    console.log(`\n### ${cli} (${versionOf(cli)})`)
    for (const answer of [true, false]) {
      const uiTimes = []
      for (let run = 1; run <= runs; run++) {
        const result = await captureStartup(cli, { answer, seconds })
        const label = `${answer ? 'answered' : 'unanswered'}, run ${run}`
        if (result.uiAtMs !== null) uiTimes.push(result.uiAtMs)
        console.log(
          `${label}: UI drawn ${result.uiAtMs === null ? 'never' : `after ${Math.round(result.uiAtMs)} ms`}, ${result.output.length} characters${result.exitedEarly ? ', exited before the end' : ''}`
        )
        for (const q of queriesIn(result)) {
          console.log(
            `  ${q.name}: ${q.count} time(s), first ${Math.round(q.firstMs)} ms, last ${Math.round(q.lastMs)} ms`
          )
        }
      }
      if (uiTimes.length) {
        console.log(
          `${answer ? 'answered' : 'unanswered'}: median UI time ${Math.round(median(uiTimes))} ms over ${uiTimes.length} run(s)`
        )
      }
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main()
  // node-pty can keep a handle open after the child is gone.
  process.exit(0)
}
