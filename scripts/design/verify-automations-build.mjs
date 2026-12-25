/**
 * Whether `out/` is the build of the code that is here (`verify-automations.mjs --app` and `--time`): a build
 * older than the code would pass or fail for code nobody measured.
 *
 * A build is fresh when nothing it reads changed after it, by the times of the files; a directory's own time
 * tells of a file taken away. Times alone would also refuse a checkout away and back, which writes the same
 * code again with a new time. So each fresh look writes down a hash of what the build was made of, for that
 * build only, and a later look with newer times passes when the hash is still the same. Without such a look
 * before the checkout there is nothing to compare with: the answer is then to build again.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const BUILT = ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html']

/** What a build reads: a test holds this against the imports that leave `src`. */
export const BUILD_READS = [
  'src',
  'resources',
  'docs/harnu-features.md',
  'docs/harnu-orchestrator.md',
  'docs/harnu-teacher.md',
  'CHANGELOG.md',
  'electron.vite.config.ts',
  'package.json',
  'package-lock.json'
]

/** Every file and directory under `path`, in a fixed order, without the ones that start with a dot. */
function* walk(root, path) {
  const full = join(root, path)
  if (!existsSync(full)) return
  const stat = statSync(full)
  yield { path, at: stat.mtimeMs, dir: stat.isDirectory() }
  if (!stat.isDirectory()) return
  for (const name of readdirSync(full).sort())
    if (!name.startsWith('.')) yield* walk(root, `${path}/${name}`)
}

function hashOf(root, entries) {
  const hash = createHash('sha256')
  for (const e of entries)
    if (!e.dir) {
      const bytes = readFileSync(join(root, e.path))
      hash.update(`${e.path}\0${bytes.length}\0`).update(bytes)
    }
  return hash.digest('hex')
}

/** Why the build cannot be measured, in one sentence, or null when it is of this code. */
export function staleBuild(
  root,
  record = join(root, 'node_modules/.cache/harnu-verify-automations.json')
) {
  const missing = BUILT.find((f) => !existsSync(join(root, f)))
  if (missing) return `${missing} is missing; run \`npm run build\` first`
  // The first part written: what changed while the build ran is newer than it.
  const built = Math.min(...BUILT.map((f) => statSync(join(root, f)).mtimeMs))
  const entries = BUILD_READS.flatMap((path) => [...walk(root, path)])
  const newer = entries.filter((e) => e.at > built)
  const hash = hashOf(root, entries)
  if (newer.length === 0) {
    mkdirSync(dirname(record), { recursive: true })
    writeFileSync(record, JSON.stringify({ root, built, hash }))
    return null
  }
  try {
    const seen = JSON.parse(readFileSync(record, 'utf8'))
    if (seen.root === root && seen.built === built && seen.hash === hash) return null
  } catch {
    // Nothing was written down for this build.
  }
  const named = newer.find((e) => !e.dir) ?? newer[0]
  return `the built app is older than the code (${named.path} changed after it); run \`npm run build\` first`
}
