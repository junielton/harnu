/**
 * `node scripts/ci/e2e-shards.mjs 2/4` prints the spec files of shard 2 of 4, one per line, for
 * `playwright test --project=ci`. See e2e-shards-core.mjs. An empty shard is an error: Playwright
 * with no file argument would run every spec.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { planShards } from './e2e-shards-core.mjs'

const DIR = 'tests/e2e/ci'

const match = /^(\d+)\/(\d+)$/.exec(process.argv[2] ?? '')
const shard = Number(match?.[1])
const total = Number(match?.[2])
if (!match || shard < 1 || shard > total) {
  console.error('usage: node scripts/ci/e2e-shards.mjs <shard>/<total>')
  process.exit(2)
}

// Recursive, like the `ci` project's testMatch in playwright.config.ts.
const files = readdirSync(DIR, { recursive: true, encoding: 'utf8' }).filter((f) =>
  f.endsWith('.spec.ts')
)
const plan = planShards(files, total)
const mine = plan[shard - 1]
if (mine.files.length === 0) {
  console.error(`shard ${shard}/${total} has no spec file: use fewer shards`)
  process.exit(1)
}
console.error(
  plan.map((s, i) => `shard ${i + 1}: ~${s.seconds} s, ${s.files.length} files`).join('\n')
)
for (const f of mine.files) console.log(join(DIR, f))
