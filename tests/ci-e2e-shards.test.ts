import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SECONDS, SECONDS, planShards } from '../scripts/ci/e2e-shards-core.mjs'

/**
 * CI runs the headless e2e as a matrix (`e2e-shard`), each shard with an explicit list of spec
 * files. What must never happen is a spec in no list: it would stop running and stay green.
 */
const WORKFLOW = readFileSync('.github/workflows/ci.yml', 'utf8')
const onDisk = readdirSync('tests/e2e/ci', { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.spec.ts'))
  .sort()

/** The text of one job of ci.yml, from its key to the next key at the same indent. */
function job(name: string): string {
  const from = WORKFLOW.indexOf(`\n  ${name}:\n`)
  expect(from, `job ${name}`).toBeGreaterThan(-1)
  const rest = WORKFLOW.slice(from + 1)
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

/** Shards the workflow really starts. */
const matrix = JSON.parse(/shard: (\[[\d, ]+\])/.exec(job('e2e-shard'))![1]!) as number[]

describe('e2e shards', () => {
  it('the shards CI starts run every spec file exactly once', () => {
    expect(matrix).toEqual(matrix.map((_, i) => i + 1))
    const ran = matrix.flatMap((n) =>
      execFileSync('node', ['scripts/ci/e2e-shards.mjs', `${n}/${matrix.length}`], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      })
        .trim()
        .split('\n')
    )
    expect(onDisk.length).toBeGreaterThan(0)
    expect(ran.sort()).toEqual(onDisk.map((f) => `tests/e2e/ci/${f}`))
  })

  it('places a spec it has no time for, and ignores a time with no spec', () => {
    const plan = planShards(['brand-new.spec.ts', 'tab-drag.spec.ts'], 2)
    expect(plan.flatMap((s) => s.files).sort()).toEqual(['brand-new.spec.ts', 'tab-drag.spec.ts'])
    expect(plan.find((s) => s.files[0] === 'brand-new.spec.ts')!.seconds).toBe(DEFAULT_SECONDS)
  })

  it('makes the same plan whatever order the disk lists the files in', () => {
    const files = Object.keys(SECONDS)
    expect(planShards([...files].reverse(), 4)).toEqual(planShards(files, 4))
  })

  it('refuses a shard that would be empty, instead of printing nothing', () => {
    // Playwright with no file argument runs every spec.
    const run = (): string =>
      execFileSync('node', ['scripts/ci/e2e-shards.mjs', '999/999'], { stdio: 'pipe' }).toString()
    expect(run).toThrow(/no spec file/)
  })

  it('keeps one `e2e` check that is red unless every shard passed', () => {
    const verdict = job('e2e')
    expect(verdict).toContain('needs: e2e-shard')
    expect(verdict).toContain('if: always()')
    expect(verdict).toContain('RESULT: ${{ needs.e2e-shard.result }}')
    expect(verdict).toContain('[ "$RESULT" = success ]')
  })
})
