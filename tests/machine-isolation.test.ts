/** The guard of `tests/setup/isolate-machine.ts`: unit tests never see the developer's machine. */
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { captureLoginPath } from '../src/main/appimage-env'
import { mkRealTmp } from './helpers/tmp'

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
