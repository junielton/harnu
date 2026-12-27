/**
 * The trial's command in a real terminal, started from a real shell: nothing pasted may reach the shell,
 * its screen or its history, and closing the window must still end the sign-in at the server.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import * as pty from 'node-pty'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkRealTmp } from '../helpers/tmp'
import { standIn, type Behaviour, type StandIn } from './connector-signin-standin'

const WAIT = { timeout: 30_000, interval: 20 }
const PROMPT = 'SHELL-READY> '
const COMMAND = 'tests/scripts/connector-signin-command.mjs'
const TERMINAL = 'scripts/dev/connector-signin-trial-terminal.mjs'

const SHELLS = [
  { name: 'zsh', file: '/bin/zsh', args: ['-i'] },
  { name: 'bash', file: '/bin/bash', args: ['--noprofile', '--norc', '-i'] }
].map((shell) => ({
  ...shell,
  file: [shell.file, `/usr${shell.file}`].find((file) => existsSync(file))
}))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

interface Terminal {
  google: StandIn
  type: (text: string) => void
  /** Waits for a text that comes after what was already waited for. */
  until: (text: string) => Promise<void>
  screen: () => string
  /** Leaves the shell and reads what it remembers. */
  history: () => Promise<string>
  closeWindow: () => void
}

async function start(
  shell: { file?: string; args: string[] },
  does: Behaviour = {},
  { prefix = '', folder = process.cwd() } = {}
): Promise<Terminal> {
  const home = mkRealTmp('signin-terminal-')
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  const google = await standIn(does)
  cleanups.push(() => google.close())
  const historyFile = join(home, 'history')
  // Here too: macOS sets its own history file for every zsh.
  writeFileSync(
    join(home, '.zshrc'),
    `PS1='${PROMPT}'\nHISTFILE='${historyFile}'\nHISTSIZE=100\nSAVEHIST=100\nsetopt INC_APPEND_HISTORY\n`
  )
  const term = pty.spawn(shell.file!, shell.args, {
    cols: 200,
    rows: 50,
    cwd: process.cwd(),
    // Not this process's own: the command refuses to start with some of what a test runner sets.
    env: {
      PATH: process.env.PATH!,
      HOME: home,
      ZDOTDIR: home,
      HISTFILE: historyFile,
      PS1: PROMPT,
      TERM: 'xterm',
      STANDIN: google.origin
    }
  })
  let out = ''
  let from = 0
  let gone = false
  term.onData((data) => (out += data))
  term.onExit(() => (gone = true))
  cleanups.push(() => {
    if (!gone) term.kill('SIGKILL')
  })
  const until = async (text: string): Promise<void> => {
    const at = await vi.waitFor(() => {
      const found = out.indexOf(text, from)
      if (found < 0) throw new Error(`"${text}" did not appear`)
      return found
    }, WAIT)
    from = at + text.length
  }
  await until(PROMPT)
  term.write(`${prefix}'${process.execPath}' '${resolve(folder, COMMAND)}'\r`)
  return {
    google,
    type: (text) => term.write(text),
    until,
    screen: () => out,
    history: async () => {
      term.write('exit\r')
      await vi.waitFor(() => expect(gone).toBe(true), WAIT)
      return readFileSync(historyFile, 'utf8')
    },
    closeWindow: () => (term as unknown as { destroy: () => void }).destroy()
  }
}

async function nothingLeaked(t: Terminal): Promise<void> {
  const remembered = await t.history()
  // The shell does remember what reaches it, or this would prove nothing.
  expect(remembered).toContain('connector-signin-command.mjs')
  for (const word of [t.google.planted.secret, t.google.planted.clientId]) {
    expect(t.screen().includes(word), 'on the screen').toBe(false)
    expect(remembered.includes(word), 'in the history').toBe(false)
  }
}

describe.each(SHELLS)('started from $name', (shell) => {
  // Linux runners may have no zsh; bash is everywhere.
  const run = it.skipIf(!shell.file)

  run(
    'a mistyped ID, and then the secret: it is asked again, and the secret stays hidden',
    async () => {
      const t = await start(shell)
      await t.until('Client ID (hidden): ')
      t.type('123456\r')
      await t.until('Client ID (hidden): ')
      t.type(`${t.google.planted.secret}\r`)
      await t.until('Client ID (hidden): ')
      t.type('\x03')
      await t.until('===== END =====')
      await t.until(PROMPT)
      await nothingLeaked(t)
    },
    60_000
  )

  run(
    'the ID with its own newline and then Enter: the secret goes to its question',
    async () => {
      const t = await start(shell, { browser: 'silent' })
      await t.until('Client ID (hidden): ')
      t.type(`${t.google.planted.clientId}\n`)
      // The Enter of a person comes when the next question is already there, and is an empty answer to it.
      await t.until('Client secret (hidden): ')
      t.type('\r')
      await t.until('That is no secret')
      await t.until('Client secret (hidden): ')
      t.type(`${t.google.planted.secret}\r`)
      await t.until('your browser opens')
      t.type(`${t.google.planted.secret}\r`)
      t.type('\x03')
      await t.until('===== END =====')
      await t.until(PROMPT)
      await nothingLeaked(t)
    },
    60_000
  )

  run(
    'a paste that arrives while the command ends is swallowed',
    async () => {
      const t = await start(shell)
      await t.until('Client ID (hidden): ')
      t.type(`\x03${t.google.planted.secret}\r`)
      await t.until('===== END =====')
      await t.until('Paste nothing here any more')
      t.type(`${t.google.planted.secret}\r`)
      await t.until(PROMPT)
      await nothingLeaked(t)
    },
    60_000
  )

  run(
    'a paste is swallowed too when the command refuses to start',
    async () => {
      const t = await start(shell, {}, { prefix: 'NODE_EXTRA_CA_CERTS=/nowhere ' })
      await t.until('unset NODE_EXTRA_CA_CERTS')
      t.type(`${t.google.planted.secret}\r`)
      await t.until(PROMPT)
      await nothingLeaked(t)
    },
    60_000
  )

  run(
    'a paste is swallowed too when a library is missing',
    async () => {
      // The command without the part that needs the libraries, so that loading it fails.
      const folder = mkRealTmp('signin-no-library-')
      cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
      for (const file of [COMMAND, TERMINAL]) {
        mkdirSync(dirname(join(folder, file)), { recursive: true })
        copyFileSync(file, join(folder, file))
      }
      const t = await start(shell, {}, { folder })
      await t.until('A library is missing')
      t.type(`${t.google.planted.secret}\r`)
      await t.until(PROMPT)
      await nothingLeaked(t)
    },
    60_000
  )

  run(
    'closing the window while the token is held ends the sign-in at the server',
    async () => {
      const t = await start(shell)
      await t.until('Client ID (hidden): ')
      t.type(`${t.google.planted.clientId}\r`)
      await t.until('Client secret (hidden): ')
      t.type(`${t.google.planted.secret}\r`)
      await t.until('Type THROWAWAY to go on: ')
      expect(t.google.log).not.toContain('POST /revoke')
      t.closeWindow()
      await vi.waitFor(() => expect(t.google.log).toContain('POST /revoke'), WAIT)
      const ended = t.google.forms.find((form) => !form.has('grant_type'))
      expect(ended?.get('token')).toBe(t.google.planted.refresh)
      expect(t.google.log).not.toContain('tool:create_event')
    },
    60_000
  )
})
