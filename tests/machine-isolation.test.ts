/** The guard of `tests/setup/isolate-machine.ts`: unit tests never see the developer's machine. */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { captureLoginPath } from '../src/main/appimage-env'
import { mkRealTmp } from './helpers/tmp'
import { findGitBehindLauncher, withDirectGit } from './setup/direct-git'

// No skip on a real-CLI run: only `tests/cli/` gets the real machine then, not this file.
describe('the unit suite is isolated from the machine', () => {
  it('has no login shell to start', async () => {
    expect(process.env.SHELL).toBeUndefined()
    await expect(captureLoginPath()).resolves.toBeNull()
  })

  it('has an empty temp home folder', () => {
    expect(homedir().startsWith(process.env.HARNU_TEST_TMP_ROOT!)).toBe(true)
    expect(readdirSync(homedir())).toEqual([])
    expect(process.env.CLAUDE_CONFIG_DIR).toBeUndefined()
  })

  it('reads no global or system git config', () => {
    const scopes = execFileSync('git', ['config', '--list', '--show-scope'], { encoding: 'utf8' })
    expect(scopes).not.toMatch(/^(global|system)\t/m)
  })
  it('runs git in the folder it is given, not in a repo the environment names', () => {
    const dir = mkRealTmp('isolation-git-')
    execFileSync('git', ['init', '-q', dir])
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
    expect(git('rev-parse', '--show-toplevel')).toBe(dir)
    expect(process.env.GIT_INDEX_FILE).toBeUndefined()
  })
})

describe('git without the macOS launcher', () => {
  it.skipIf(!process.env.HARNU_TEST_GIT_DIR)('is the same git the launcher starts', () => {
    const dir = process.env.HARNU_TEST_GIT_DIR!
    const direct = join(dir, 'git')
    expect(existsSync(direct)).toBe(true)
    // The setup already put the folder in the PATH, so there is nothing left to add.
    expect(withDirectGit(process.env.PATH!, dir)).toBe(process.env.PATH)
    const ask = (bin: string, ...args: string[]): string =>
      execFileSync(bin, args, { encoding: 'utf8' }).trim()
    for (const question of ['--version', '--exec-path', '--html-path'])
      expect(ask(direct, question)).toBe(ask('/usr/bin/git', question))
  })

  it('goes just before the launcher, so a git earlier in the PATH still wins', () => {
    const path = ['/opt/homebrew/bin', '/usr/bin', '/bin'].join(delimiter)
    const direct = ['/opt/homebrew/bin', '/dev-tools', '/usr/bin', '/bin'].join(delimiter)
    expect(withDirectGit(path, '/dev-tools')).toBe(direct)
    expect(withDirectGit(direct, '/dev-tools')).toBe(direct)
    expect(withDirectGit('/opt/homebrew/bin', '/dev-tools')).toBe('/opt/homebrew/bin')
  })

  it('is not looked for off macOS', () => {
    expect(findGitBehindLauncher('linux')).toBeNull()
  })
})
