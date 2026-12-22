/**
 * T545 E10 (plan E10-2): where `.gemini` is on Windows. `agy` is a Go program, and Go's home folder
 * there is `%USERPROFILE%`: `HOME`, which a Git Bash sets, is not read. Unverified on a Windows
 * machine (checklist W-4). Pure path arithmetic, so the win32 rules run on every platform.
 */
import { describe, expect, it } from 'vitest'
import {
  antigravityBrainDir,
  antigravityCliDir,
  antigravityConfigDir,
  antigravityHome,
  antigravityHooksFile
} from '../src/main/providers/antigravity/paths'

const PROFILE = 'C:\\Users\\dev'
const env = { HOME: '/c/msys/home/dev', USERPROFILE: PROFILE }

describe("Antigravity's folders on Windows", () => {
  it('are under %USERPROFILE%, never HOME', () => {
    expect(antigravityHome(env, 'C:\\other', 'win32')).toBe(`${PROFILE}\\.gemini`)
    expect(antigravityConfigDir(env, 'C:\\other', 'win32')).toBe(`${PROFILE}\\.gemini\\config`)
    expect(antigravityHooksFile(env, 'C:\\other', 'win32')).toBe(
      `${PROFILE}\\.gemini\\config\\hooks.json`
    )
    expect(antigravityCliDir(env, 'C:\\other', 'win32')).toBe(
      `${PROFILE}\\.gemini\\antigravity-cli`
    )
    expect(antigravityBrainDir(env, 'C:\\other', 'win32')).toBe(
      `${PROFILE}\\.gemini\\antigravity-cli\\brain`
    )
  })

  it("fall back to the system's home when USERPROFILE is missing or empty", () => {
    for (const bare of [{ HOME: '/x' }, { HOME: '/x', USERPROFILE: '' }]) {
      expect(antigravityHome(bare, PROFILE, 'win32')).toBe(`${PROFILE}\\.gemini`)
    }
  })

  it('leave macOS and Linux on HOME', () => {
    expect(antigravityHome({ HOME: '/tmp/scratch', USERPROFILE: PROFILE }, '/h', 'darwin')).toBe(
      '/tmp/scratch/.gemini'
    )
    expect(antigravityBrainDir({}, '/home/dev', 'linux')).toBe(
      '/home/dev/.gemini/antigravity-cli/brain'
    )
  })
})
