/** The guard of `tests/setup/isolate-machine.ts`: unit tests never see the developer's machine. */
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { captureLoginPath } from '../src/main/appimage-env'

const usesRealCli = Boolean(process.env.HARNU_WITH_CLI || process.env.HARNU_WITH_CLI_LIVE)

describe.skipIf(usesRealCli)('the unit suite is isolated from the machine', () => {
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
})
