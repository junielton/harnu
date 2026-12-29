import { describe, it, expect } from 'vitest'
import { FOOTER_DROP_ORDER, footerSessionChips } from '../src/renderer/src/components/footer-format'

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

  describe('the tokens of the turn (T545 F5)', () => {
    const tele = (turnTokens?: number | null): never =>
      ({ modelName: '', contextPercent: 25, costUsd: null, turnTokens }) as never
    const values = (t: never): Record<string, string> =>
      Object.fromEntries(footerSessionChips(t, null).map((c) => [c.key, c.value]))

    it('follow the context, short', () => {
      expect(footerSessionChips(tele(12_345), null).map((c) => c.key)).toEqual([
        'context',
        'tokens'
      ])
      expect(values(tele(940)).tokens).toBe('940')
      expect(values(tele(12_345)).tokens).toBe('12.3k')
      expect(values(tele(1_250_000)).tokens).toBe('1.3M')
    })

    it.each([[undefined], [null], [0]])('%s shows no chip', (n) => {
      expect(values(tele(n)).tokens).toBeUndefined()
    })

    it('need a client that reports usage', () => {
      const gates = { usagePanels: { on: false, whenOff: 'hidden' } } as never
      expect(footerSessionChips(tele(10), null, gates)).toEqual([])
    })

    it('give way after the cost and before the context', () => {
      const order = [...FOOTER_DROP_ORDER]
      expect(order.indexOf('tokens')).toBeGreaterThan(order.indexOf('cost'))
      expect(order.indexOf('tokens')).toBeLessThan(order.indexOf('context'))
    })
  })
})
