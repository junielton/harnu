import { describe, it, expect } from 'vitest'
import { footerSessionChips } from '../src/renderer/src/components/footer-format'

/**
 * The footer's left cluster is additive: each chip renders only when its datum
 * is present, in a fixed order. These cases pin the selection + ordering so the
 * SFC can stay a dumb renderer.
 */
describe('footerSessionChips', () => {
  it('omits null fields and keeps order (model·context·branch·effort·cost·lines)', () => {
    const out = footerSessionChips(
      {
        modelName: 'Opus 4.8',
        contextPercent: 17,
        costUsd: 5.84,
        linesAdded: 603,
        linesRemoved: 0,
        effortLevel: 'high'
      } as never,
      { gitBranch: 'feat/x' } as never
    )
    expect(out.map((c) => c.key)).toEqual(['model', 'context', 'branch', 'effort', 'cost', 'lines'])
    expect(out.find((c) => c.key === 'context')?.value).toBe('17%')
    expect(out.find((c) => c.key === 'cost')?.value).toBe('$5.84')
  })

  it('drops context when null, branch when empty, and lines when both zero', () => {
    const out = footerSessionChips(
      {
        modelName: 'Sonnet',
        contextPercent: null,
        costUsd: 0.1,
        linesAdded: 0,
        linesRemoved: 0,
        effortLevel: null
      } as never,
      { gitBranch: '' } as never
    )
    expect(out.map((c) => c.key)).toEqual(['model', 'cost'])
  })

  it('returns no chips when telemetry is null', () => {
    expect(footerSessionChips(null, { gitBranch: 'main' } as never)).toEqual([])
  })
})
