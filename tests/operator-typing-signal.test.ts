/**
 * S-1 (spec 2026-12-01-fast-cold-boot, D-2 → AC-22) — the main-side "the operator is typing" signal
 * the head-only completion job paces itself with. Runs the real `registerPtyHandlers` with only
 * electron's `ipcMain` and `node-pty` stubbed, like `pty-terminal-registry.test.ts`.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({
  userDataDir: '',
  listeners: new Map<string, (...args: unknown[]) => void>(),
  procs: [] as unknown[]
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (): void => {},
    on: (channel: string, fn: (...args: unknown[]) => void): void => {
      h.listeners.set(channel, fn)
    }
  }
}))

vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    const proc = {
      pid: 4243,
      onData: (): void => {},
      onExit: (): void => {},
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      pause: (): void => {},
      resume: (): void => {}
    }
    h.procs.push(proc)
    return proc
  }
}))

import {
  OPERATOR_TYPING_WINDOW_MS,
  createTypingSignal,
  isOperatorKeystroke,
  operatorTyping
} from '../src/shared/operator-input'
import * as rendererInput from '../src/renderer/src/lib/operator-input'
import { realTmpdir } from './helpers/tmp'

let cwd: string
let pty: typeof import('../src/main/pty')
const deps = (): Parameters<typeof import('../src/main/pty').createPty>[1] => ({
  getWindow: () => ({ webContents: { send: vi.fn() } }) as never,
  flushNow: vi.fn(),
  runPolicy: vi.fn(() => [] as string[])
})

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-typing-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-typing-cwd-'))
  pty = await import('../src/main/pty')
  pty.registerPtyHandlers(() => null)
})

beforeEach(() => {
  h.procs.length = 0
  operatorTyping.reset()
})

describe('the main-side operator typing signal (AC-22)', () => {
  it('stamps keystrokes and ignores terminal replies', async () => {
    // A plain shell PTY: no terminal registry entry, no session key — "any PTY".
    const ptyId = await pty.createPty(
      { kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24 },
      deps()
    )
    expect(operatorTyping.lastAt()).toBeNull()

    // terminal query replies, focus reports and mouse reports are not the operator typing
    for (const reply of [
      '\x1b[3;7R', // cursor position report
      '\x1b[?1;2c', // device attributes
      '\x1b[I', // focus in
      '\x1b[O', // focus out
      '\x1b]11;rgb:0000/0000/0000\x07', // OSC reply
      '\x1b[<0;10;5M', // SGR mouse press
      '\x1b[<35;10;5m' // SGR mouse move
    ]) {
      h.listeners.get('pty:write')!({}, ptyId, reply)
      expect(operatorTyping.lastAt(), JSON.stringify(reply)).toBeNull()
    }

    const before = Date.now()
    h.listeners.get('pty:write')!({}, ptyId, 'ls\r')
    expect(operatorTyping.lastAt()).toBeGreaterThanOrEqual(before)
    expect(operatorTyping.isQuiet()).toBe(false)

    // a write to a PTY that does not exist stamps nothing
    operatorTyping.reset()
    h.listeners.get('pty:write')!({}, 'no-such-pty', 'x')
    expect(operatorTyping.lastAt()).toBeNull()
  })

  it('is quiet again once the window has passed', () => {
    let t = 10_000
    const sig = createTypingSignal(() => t)
    expect(sig.isQuiet()).toBe(true)
    sig.note('a')
    expect(sig.isQuiet()).toBe(false)
    t += OPERATOR_TYPING_WINDOW_MS - 1
    expect(sig.isQuiet()).toBe(false)
    t += 1
    expect(sig.isQuiet()).toBe(true)
    expect(sig.remainingMs()).toBe(0)
    sig.note('\x1b[I')
    expect(sig.remainingMs()).toBe(0)
  })

  it('has one copy of the predicate: the renderer re-exports the shared one', () => {
    expect(rendererInput.isOperatorKeystroke).toBe(isOperatorKeystroke)
    expect(rendererInput.OPERATOR_TYPING_WINDOW_MS).toBe(OPERATOR_TYPING_WINDOW_MS)
    expect(OPERATOR_TYPING_WINDOW_MS).toBe(1500)
  })
})
