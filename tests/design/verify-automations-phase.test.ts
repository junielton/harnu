import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  parseAppendixA,
  phaseProblems,
  planRun,
  waitingLines,
  WAITING
} from '../../scripts/design/verify-automations-core.mjs'

/**
 * The checker for a later phase (Automations P8 spec, slice S-6): `--phase`, a list in `--only`, the app map
 * asked only for the rows that run, no pass without a row, and the rows that wait for S-9 named.
 */
const ROOT = resolve(__dirname, '../..')
const ROWS = parseAppendixA(readFileSync(resolve(ROOT, 'docs/prds/automations.md'), 'utf8'))
const MAP = JSON.parse(
  readFileSync(resolve(ROOT, 'docs/design/automations/app-map.json'), 'utf8')
) as { selectors: Record<string, string>; states: Record<string, unknown> }

const ids = (plan: ReturnType<typeof planRun>): string[] =>
  plan.runs.flatMap((r) => r.rows.map((row) => row.id)).sort()
const cli = (...args: string[]): { status: number | null; out: string } => {
  const r = spawnSync(process.execPath, ['scripts/design/verify-automations.mjs', ...args], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  return { status: r.status, out: r.stdout + r.stderr }
}

describe('a later phase', () => {
  it('runs the rows of the phase and of every state in the list, and no other', () => {
    const plan = planRun(ROWS, {
      app: true,
      phase: 8,
      only: 'overview:default,overview:by-subject'
    })
    const n = (from: number, to: number): string[] =>
      Array.from({ length: to - from + 1 }, (_, i) => `M-${String(from + i).padStart(3, '0')}`)
    expect(ids(plan)).toEqual([...n(35, 42), 'M-070', 'M-085', 'M-086'])
    expect(plan.skipped.every((r) => r.phase !== 8)).toBe(true)
  })

  it('leaves out the rows that wait for a slice, and names each one', () => {
    expect(WAITING).toEqual({
      'S-9': ['M-208', 'M-209', 'M-210', 'M-211', 'M-212', 'M-213', 'M-214', 'M-215']
    })
    const plan = planRun(ROWS, { app: true, phase: 8, only: 'overview:new-bot' })
    expect(ids(plan)).toEqual(['M-141'])
    expect(plan.waiting.map((r) => r.id)).toEqual(['M-215'])
    expect(waitingLines(plan.waiting)).toEqual(['Waiting for S-9, not measured: M-215.'])
    // The mockup draws them already: there nothing waits.
    expect(ids(planRun(ROWS, { only: 'overview:new-bot' }))).toEqual(['M-141', 'M-215'])
  })

  it('asks the app map only for the rows that run', () => {
    const map = { states: MAP.states, selectors: { ...MAP.selectors } }
    const rowsOf = (only: string): ReturnType<typeof planRun>['runs'][number]['rows'] =>
      planRun(ROWS, { app: true, phase: 8, only }).runs.flatMap((r) => r.rows)
    const asked = rowsOf('overview:default')
    expect(phaseProblems(ROWS, map, asked)).toEqual([])
    delete map.selectors['.day .tm']
    expect(phaseProblems(ROWS, map, asked)).toEqual([
      'M-041 has no app-map.json selector for .day .tm'
    ])
    expect(phaseProblems(ROWS, map, rowsOf('overview:new-bot'))).toEqual([])
    expect(phaseProblems(ROWS, map)).toEqual([])
  })
})

describe('the script', () => {
  const PLAN = ['--app', '--plan', '--phase', '8', '--only']
  it('names the rows it runs and the ones that wait', () => {
    const { status, out } = cli(...PLAN, 'overview:new-bot')
    expect(out).toContain('Measuring 1 rows of Appendix A on the built app (phase 8 rows)')
    expect(out).toContain('Waiting for S-9, not measured: M-215.')
    expect(status).toBe(0)
  })

  it('fails when it runs no row, also for one state of the list, and for an option without a value', () => {
    for (const args of [
      [...PLAN, 'overview:nope'],
      [...PLAN, 'overview:new-bot,overview:nope'],
      // Its only rows wait for S-9.
      [...PLAN, 'bot:connectors'],
      ['--app', '--plan', '--phase', '9'],
      ['--app', '--plan', '--phase'],
      ['--app', '--plan', '--only']
    ]) {
      const { status, out } = cli(...args)
      expect(`${args.join(' ')} → ${status}`).toBe(`${args.join(' ')} → 2`)
      expect(out).toMatch(/verify-automations: /)
    }
  })
})
