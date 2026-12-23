/**
 * Canvas map S-5 — the `canvas` skill repeats things the code owns: the icon names a box may carry and the
 * shape of a `draw_canvas` call. Nothing compiles a skill, so a renamed icon or a new refusal would leave it
 * teaching calls the verb rejects. These pins fail instead.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import * as path from 'node:path'
import { emptyCanvasDocument } from '../src/main/canvas-core'
import { applyCanvasOps } from '../src/main/mcp/canvas-ops'
import { CANVAS_ICONS } from '../src/main/mcp/canvas-shapes'

const CANVAS_DIR = path.resolve(
  import.meta.dirname,
  '..',
  'resources',
  'skills',
  'skills',
  'canvas'
)
const REFERENCES = path.join(CANVAS_DIR, 'references')

describe('the canvas skill agrees with draw_canvas', () => {
  it('lists exactly the icons a box can carry', () => {
    const body = readFileSync(path.join(CANVAS_DIR, 'SKILL.md'), 'utf8')
    const section = /^Icons \(`props\.icon`[^\n]*:([\s\S]*?)\n\n/m.exec(body)?.[1] ?? ''
    const listed = [...section.matchAll(/`([^`]+)`/g)].flatMap((m) => m[1].split(/\s+/))
    expect(listed.sort()).toEqual([...CANVAS_ICONS].sort())
  })

  it.each(readdirSync(REFERENCES))('%s shows a call the verb accepts', (page) => {
    const text = readFileSync(path.join(REFERENCES, page), 'utf8')
    const blocks = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1])
    expect(blocks.length, 'the page carries an example').toBeGreaterThan(0)
    for (const block of blocks) {
      let minted = 0
      const res = applyCanvasOps({
        doc: emptyCanvasDocument('2026-12-23T00:00:00.000Z'),
        ops: JSON.parse(block),
        mintId: (prefix) => `${prefix}-${minted++}`
      })
      expect(res).toMatchObject({ ok: true })
    }
  })
})
