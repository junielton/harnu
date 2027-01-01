import { describe, it, expect } from 'vitest'
import { isArtifactTarget } from '../src/shared/artifact-rule'

/** Artifacts S-1, AC-76: which targets an agent opens count as artifacts. */

const file = (path: string): boolean => isArtifactTarget({ type: 'file', path })

describe('what is an artifact', () => {
  it('a file under a data dir is one', () => {
    expect(file('/work/acme/.harnu/out/report.md')).toBe(true)
    expect(file('/work/acme/.harnu/out/shots/a.png')).toBe(true)
    expect(file('/work/acme/.harnu/notes.md')).toBe(true)
    expect(file('C:\\work\\acme\\.harnu\\out\\report.md')).toBe(true)
  })

  it('a live panel, a canvas, a walk and a site are artifacts', () => {
    for (const type of ['page', 'canvas', 'walk', 'site'] as const) {
      expect(isArtifactTarget({ type }), type).toBe(true)
    }
  })

  it('a file outside a data dir is not one', () => {
    expect(file('/work/acme/README.md')).toBe(false)
    expect(file('/work/acme/docs/out/report.md')).toBe(false)
    expect(file('/work/acme/.harnuout/report.md')).toBe(false)
    expect(file('/work/acme/my.harnu/report.md')).toBe(false)
    expect(file('/work/acme/.harnu')).toBe(false)
  })

  it('a terminal is not one', () => {
    expect(isArtifactTarget({ type: 'terminal' })).toBe(false)
  })

  it('a file in a folder Harnu keeps its state in is not one', () => {
    // Spelled out here, not read from the module: the list is the requirement.
    for (const dir of [
      'memory',
      'missions',
      'missions-v4',
      'campaigns',
      'goals',
      'goal-archive',
      'walks'
    ]) {
      expect(file(`/work/acme/.harnu/${dir}/a.md`), dir).toBe(false)
      expect(file(`/work/acme/.harnu/${dir}/deep/er/a.md`), dir).toBe(false)
    }
  })

  it('a state folder name deeper than the data dir does not exclude a file', () => {
    expect(file('/work/acme/.harnu/out/memory/a.md')).toBe(true)
  })
})
