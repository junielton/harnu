import { describe, it, expect } from 'vitest'
import { artifactKindOfFile, isArtifactTarget } from '../src/shared/artifact-rule'
import { ALL_CANVAS_SUFFIXES } from '../src/main/canvas-core'
import { imageMimeType } from '../src/main/markdown-core'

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

/** Artifacts S-3, AC-89: the kind of a recorded file follows its extension. */
describe('kind of a file', () => {
  const kinds: Record<string, string[]> = {
    page: ['a.html', 'b.htm', 'C.HTML', 'D.Htm'],
    canvas: ['board.harnucanvas.json', 'old.capycanvas.json', 'B.HARNUCANVAS.JSON'],
    image: ['a.png', 'b.jpg', 'c.jpeg', 'd.gif', 'e.svg', 'f.webp', 'g.bmp', 'h.ico', 'I.PNG'],
    doc: [
      'a.md',
      'b.markdown',
      'c.txt',
      'd.json',
      'e.ts',
      'f.log',
      'Makefile',
      'html',
      'x.html.bak',
      'harnucanvas.json.md'
    ]
  }

  it('agrees with the viewer about images and canvases', () => {
    for (const name of kinds.image) expect(imageMimeType(name), name).not.toBeNull()
    for (const suffix of ALL_CANVAS_SUFFIXES) {
      expect(artifactKindOfFile(`/work/acme/.harnu/out/b${suffix}`), suffix).toBe('canvas')
    }
  })

  it('is page, canvas, image, or doc for every other file', () => {
    for (const [kind, names] of Object.entries(kinds)) {
      for (const name of names) {
        expect(artifactKindOfFile(`/work/acme/.harnu/out/${name}`), name).toBe(kind)
        expect(artifactKindOfFile(`C:\\work\\acme\\.harnu\\${name}`), name).toBe(kind)
      }
    }
  })
})
