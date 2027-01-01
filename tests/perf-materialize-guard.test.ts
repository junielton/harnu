/**
 * T545 D8: a reference fleet put on disk for a live run is never written into the operator's real
 * Claude or Copilot folders, nor over a directory that already holds files.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { refuseFleetOut } from '../scripts/perf/materialize-guard.mjs'

let home: string
beforeEach(() => {
  home = mkdtempSync(join(realTmpdir(), 'harnu-guard-home-'))
  mkdirSync(join(home, '.claude', 'projects'), { recursive: true })
  mkdirSync(join(home, '.copilot'), { recursive: true })
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe('refuseFleetOut', () => {
  it.each([
    ['the home itself', () => home],
    ['the real .claude folder', () => join(home, '.claude')],
    ['a folder inside .claude', () => join(home, '.claude', 'projects', 'fleet')],
    ['a folder inside .copilot that does not exist yet', () => join(home, '.copilot', 'a', 'b')],
    ['a folder inside .codex', () => join(home, '.codex', 'fleet')]
  ])('refuses %s', (_n, out) => {
    expect(refuseFleetOut(out(), home)).toMatch(/^Refusing /)
  })

  it('refuses a path that reaches .copilot through a symlink', () => {
    const link = join(home, 'innocent')
    symlinkSync(join(home, '.copilot'), link)
    expect(refuseFleetOut(join(link, 'fleet'), home)).toMatch(/inside your real \.copilot/)
  })

  it('refuses a directory that already holds files', () => {
    const out = join(home, 'used')
    mkdirSync(out)
    writeFileSync(join(out, 'x'), '')
    expect(refuseFleetOut(out, home)).toMatch(/already holds files/)
  })

  it('refuses no --out at all', () => {
    expect(refuseFleetOut(undefined, home)).toMatch(/--out/)
  })

  it('allows a new or empty directory elsewhere, a sibling named like .claude included', () => {
    expect(refuseFleetOut(join(home, 'fleet'), home)).toBeNull()
    expect(refuseFleetOut(join(home, '.claude-fleet'), home)).toBeNull()
    mkdirSync(join(home, 'empty'))
    expect(refuseFleetOut(join(home, 'empty'), home)).toBeNull()
  })
})
