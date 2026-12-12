/**
 * T545 D7 (third review of #563): main reads a session's composer from a headless xterm while the
 * operator sees the renderer's xterm. Both must parse the same bytes the same way, so both packages are
 * pinned to one exact version.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  dependencies: Record<string, string>
}

describe('xterm versions', () => {
  it('the headless and the renderer emulator are pinned to the same exact version', () => {
    const view = pkg.dependencies['@xterm/xterm']
    const headless = pkg.dependencies['@xterm/headless']
    expect(view).toMatch(/^\d+\.\d+\.\d+$/)
    expect(headless).toBe(view)
  })
})
