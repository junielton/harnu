// The search as it was before memory chapter 6, which two measuring scripts compare with. The
// commit is the head of pull request #708: a clone that does not hold it gets it from there.

import { execFileSync } from 'node:child_process'

export const OLD_COMMIT = 'cc8d1f6b142576e5f1cf58fbb2cfc10a80221b0e'
const PULL_REF = 'refs/pull/708/head'

/** Makes sure the clone at `repo` holds {@link OLD_COMMIT}, fetching it from `origin` if not. */
export function ensureOldCommit(repo) {
  const git = (...args) => {
    try {
      execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }
  const held = () => git('cat-file', '-e', `${OLD_COMMIT}^{commit}`)
  if (held()) return
  for (const ref of [OLD_COMMIT, PULL_REF]) if (git('fetch', 'origin', ref) && held()) return
  throw new Error(
    `Commit ${OLD_COMMIT} is missing from this clone and could not be fetched from origin, neither by its hash nor as ${PULL_REF}.`
  )
}
