import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The bake-off tests run when something they read changed, and three lists say what that is: the
 * `paths` of the two triggers in eval.yml, and `EVAL_PATHS` in local-pipeline.sh. An entry missing
 * from one of them skips the tests without a word, so the three have to agree.
 */
const ROOT = resolve(__dirname, '..')
const yaml = createRequire(import.meta.url)('js-yaml')

const { on } = yaml.load(readFileSync(resolve(ROOT, '.github/workflows/eval.yml'), 'utf8')) as {
  on: Record<'pull_request' | 'push', { paths: string[] }>
}

/** The alternatives of `EVAL_PATHS='^(a|b|...)'`; none of them holds a `|` of its own. */
function alternatives(): string[] {
  const script = readFileSync(resolve(ROOT, 'scripts/ci/local-pipeline.sh'), 'utf8')
  const body = /^EVAL_PATHS='\^\((.+)\)'$/m.exec(script)?.[1]
  if (!body) throw new Error("local-pipeline.sh has no line of the form EVAL_PATHS='^(...)'")
  return body.split('|')
}

/** A path the glob matches. Only `*` and `**` are understood. */
function sample(glob: string): string {
  const path = glob.replaceAll('**', 'some/deep/file.txt').replaceAll('*', 'sample')
  if (!/^[\w./-]+$/.test(path)) throw new Error(`no sample path for the glob ${glob}`)
  return path
}

describe('the paths that trigger the eval tests', () => {
  it('are the same for a pull request and for a push', () => {
    expect(on.pull_request.paths.length).toBeGreaterThan(0)
    expect(on.push.paths).toEqual(on.pull_request.paths)
  })

  it('are the same in the local pipeline', () => {
    const globs = on.pull_request.paths
    const regexes = alternatives().map((source) => new RegExp(`^(${source})`))
    const missed = globs.filter((glob) => !regexes.some((regex) => regex.test(sample(glob))))
    expect(missed, 'in eval.yml, not in EVAL_PATHS').toEqual([])
    const extra = regexes.filter((regex) => !globs.some((glob) => regex.test(sample(glob))))
    expect(extra.map(String), 'in EVAL_PATHS, not in eval.yml').toEqual([])
  })
})
