/** T545 F5: the server a Codex session runs on, and the terminal that attaches to it. */
import { describe, expect, it } from 'vitest'
import {
  codexServerKey,
  codexServerSpec,
  codexSocketPath,
  codexTerminalArgs
} from '../src/main/providers/codex/server-spec'

describe('the Codex server spec', () => {
  it('listens on the socket and gets no setting from Harnu', () => {
    const spec = codexServerSpec({
      bin: '/opt/homebrew/bin/codex',
      key: codexServerKey('row-1'),
      cwd: '/work/example-web',
      socketPath: '/ud/codex/0a1b2c3d.sock'
    })
    expect(spec).toEqual({
      key: 'codex:row-1',
      process: {
        command: '/opt/homebrew/bin/codex',
        args: ['app-server', '--listen', 'unix:///ud/codex/0a1b2c3d.sock'],
        cwd: '/work/example-web',
        env: {},
        secretEnv: []
      },
      socketPath: '/ud/codex/0a1b2c3d.sock'
    })
  })

  it('the socket is a short file in the data folder, one per token', () => {
    const a = codexSocketPath('/ud', 'token-a')
    expect(a).toMatch(/^\/ud\/codex\/[0-9a-f]{8}\.sock$/)
    expect(codexSocketPath('/ud', 'token-a')).toBe(a)
    expect(codexSocketPath('/ud', 'token-b')).not.toBe(a)
  })

  it('a socket path a Unix socket cannot hold is refused, and the message names the folder', () => {
    // "/codex/<8 hex>.sock" is 20 bytes: an 80-byte folder is the last that fits.
    const fits = '/' + 'd'.repeat(79)
    expect(Buffer.byteLength(codexSocketPath(fits, 't'))).toBe(100)
    const long = fits + 'd'
    expect(() => codexSocketPath(long, 't')).toThrow(long)
    // Bytes, not characters: "é" is two.
    const accents = '/' + 'é'.repeat(45)
    expect(() => codexSocketPath(accents, 't')).toThrow(accents)
  })
})

describe('the terminal of a Codex session', () => {
  const base = { socketPath: '/ud/codex/0a1b2c3d.sock', nativeId: 'thr-1' }

  it('attaches to the server and opens the thread', () => {
    expect(codexTerminalArgs(base)).toEqual([
      '--remote',
      'unix:///ud/codex/0a1b2c3d.sock',
      'resume',
      'thr-1'
    ])
  })

  it('extra arguments come after Harnu’s own, and the prompt last, behind `--`', () => {
    expect(
      codexTerminalArgs({ ...base, extraArgs: ['--no-alt-screen'], prompt: '--help me' })
    ).toEqual([
      '--remote',
      'unix:///ud/codex/0a1b2c3d.sock',
      'resume',
      'thr-1',
      '--no-alt-screen',
      '--',
      '--help me'
    ])
  })

  it('an empty prompt is no prompt', () => {
    expect(codexTerminalArgs({ ...base, prompt: '' })).not.toContain('--')
  })
})
