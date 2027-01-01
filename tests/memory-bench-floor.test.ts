import { describe, it, expect } from 'vitest'
import { readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { main } from '../scripts/memory-bench-parity.mjs'
import * as harnu from '../scripts/memory-bench-harnu.mjs'
import { mkRealTmp } from './helpers/tmp'

/**
 * The committed floor of the parity benchmark: Harnu's own result on the public set at 500 pages,
 * as the runner wrote it. To raise it, or after a change to the set, run again and commit:
 *
 *   npm run memory:parity -- --tool harnu --set public --pages 500 \
 *     --out docs/reports/memory-parity/floor.json
 */
const FLOOR = resolve(__dirname, '../docs/reports/memory-parity/floor.json')
/** How many answers a `right.*` key may fall under its floor. `cases.*` and `boot.*` may not. */
const SLACK = 2

type Metric = { value: number | string[]; of?: number } | 'unsupported'
type Result = { set: string; pages: number; metrics: Record<string, Metric> }

/** What of a run is under the floor, in words. Empty when the floor holds. */
function under(floor: Result, run: Result): string[] {
  if (run.set !== floor.set || run.pages !== floor.pages) {
    return [`the floor is ${floor.set} at ${floor.pages} pages, not ${run.set} at ${run.pages}`]
  }
  const found: string[] = []
  // Both tracks. `units.*` is not judged.
  const keys = Object.keys(floor.metrics).filter((key) =>
    /^(agent\.)?(right|cases)\.|^boot\./.test(key)
  )
  if (!keys.some((key) => key.includes('right.'))) found.push('the floor holds no right.* key')
  for (const key of keys) {
    const least = floor.metrics[key]
    if (least === 'unsupported') continue
    const got = run.metrics[key]
    if (got === undefined || got === 'unsupported') {
      found.push(`${key}: the floor has a number and the run has none`)
    } else if (got.of !== least.of) {
      found.push(`${key}: counts ${got.of} questions, the floor ${least.of}`)
    } else if (
      (got.value as number) <
      (least.value as number) - (key.includes('right.') ? SLACK : 0)
    ) {
      found.push(`${key}: ${got.value}, under the floor of ${least.value}`)
    }
  }
  const before = floor.metrics['secrets.leaked']
  const after = run.metrics['secrets.leaked']
  if (!before || before === 'unsupported' || !after || after === 'unsupported') {
    found.push('secrets.leaked: the floor or the run does not say which shapes are readable')
  } else {
    const known = before.value as string[]
    for (const shape of after.value as string[]) {
      if (!known.includes(shape)) found.push(`secrets.leaked: ${shape} is readable now`)
    }
  }
  return found
}

describe('the memory parity floor', () => {
  it('holds the committed floor', async () => {
    // Read first: without a floor there is nothing to run for.
    const floor = JSON.parse(readFileSync(FLOOR, 'utf8')) as Result
    const box = mkRealTmp('memory-floor-')
    try {
      const out = join(box, 'result.json')
      const argv = ['--tool', 'harnu', '--set', 'public', '--pages', '500', '--out', out]
      // Its own lock: a benchmark run a person has going is not this test's business.
      // Counts only: an answer the app gave in part is asked for again, so a slow machine takes
      // longer and is never red. The test's time limit is the only one.
      const load = async (): Promise<object> => ({
        ...harnu,
        create: (context: Parameters<typeof harnu.create>[0]) =>
          harnu.create(context, { patient: true })
      })
      // Only what a patient run is stuck on is shown, so a run cut at the time limit says why.
      const log = (message: string): void => {
        if (message.startsWith('harnu: still waiting')) console.warn(message)
      }
      await main(argv, { load, lockFile: join(box, 'lock'), log, print: () => {} })
      expect(under(floor, JSON.parse(readFileSync(out, 'utf8')) as Result)).toEqual([])
    } finally {
      rmSync(box, { recursive: true, force: true })
    }
  }, 900_000)

  it('names what fell under the floor', () => {
    const floor: Result = {
      set: 'public',
      pages: 500,
      metrics: {
        'right.pages.reworded': { value: 30, of: 56 },
        'agent.right.pages.reworded': { value: 40, of: 56 },
        'units.right.pages.reworded': { value: 30, of: 56 },
        'right.sessions.plain': 'unsupported',
        'cases.short': { value: 4, of: 4 },
        'secrets.leaked': { value: ['jwt'], of: 16 }
      }
    }
    const run = (metrics: Record<string, Metric>): Result => ({
      ...floor,
      metrics: { ...floor.metrics, ...metrics }
    })

    // Two under is still held; keys the floor does not judge may fall.
    const held = run({
      'right.pages.reworded': { value: 28, of: 56 },
      'units.right.pages.reworded': { value: 0, of: 56 },
      'secrets.leaked': { value: [], of: 16 }
    })
    expect(under(floor, held)).toEqual([])

    const fallen = run({
      'right.pages.reworded': { value: 27, of: 56 },
      'agent.right.pages.reworded': 'unsupported',
      'cases.short': { value: 3, of: 4 },
      'secrets.leaked': { value: ['jwt', 'npm-token'], of: 16 }
    })
    expect(under(floor, fallen)).toEqual([
      'right.pages.reworded: 27, under the floor of 30',
      'agent.right.pages.reworded: the floor has a number and the run has none',
      'cases.short: 3, under the floor of 4',
      'secrets.leaked: npm-token is readable now'
    ])

    expect(under(floor, run({ 'right.pages.reworded': { value: 30, of: 48 } }))).toEqual([
      'right.pages.reworded: counts 48 questions, the floor 56'
    ])
    expect(under(floor, { ...floor, pages: 3600 })).toEqual([
      'the floor is public at 500 pages, not public at 3600'
    ])
    expect(under({ ...floor, metrics: {} }, floor)).toContain('the floor holds no right.* key')
  })
})
