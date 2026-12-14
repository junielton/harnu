/**
 * Automations P5 S-5: what an automation's projects must be for its triggers (spec § Verbs and form,
 * § Sources).
 *
 * - A `pr` or `issue` trigger reads GitHub, so every project needs an `origin` on github.com; one
 *   without is `TRIGGER_NOT_AVAILABLE`, naming it.
 * - A `file` trigger's path must stay inside every project once its links are followed; one that
 *   leaves through a symlink is `BAD_ARGS`. The lexical check (`isProjectPath`) runs earlier.
 *
 * Env-bound (git, the file system), so the rules' wording lives in `rules-core.ts`; tested through
 * the verbs on real folders.
 */

import { realpath } from 'node:fs/promises'
import { dirname, relative, resolve, sep, join, isAbsolute } from 'node:path'
import { githubRepoFromRemote } from '../github-remote'
import { runFile } from '../spawn-runner'
import { githubRefusal, needsGithub, type RuleRefusal } from './rules-core'
import type { Automation } from './types'

/** `org/repo` of `folder`'s origin remote, or `null` when it has none on GitHub. */
export async function repoName(folder: string): Promise<string | null> {
  try {
    const { stdout } = await runFile('git', ['-C', folder, 'remote', 'get-url', 'origin'], {
      windowsHide: true,
      timeout: 5_000
    })
    const ref = githubRepoFromRemote(stdout)
    return ref ? `${ref.owner}/${ref.repo}` : null
  } catch {
    return null
  }
}

/**
 * Where `rel` lands under `folder` once every link that exists on the way is followed. A part that
 * does not exist yet is kept as written (the watch waits for it through its parent folder).
 */
async function realTarget(folder: string, rel: string): Promise<string> {
  const wanted = resolve(folder, rel)
  let at = wanted
  for (;;) {
    try {
      return join(await realpath(at), relative(at, wanted))
    } catch {
      const up = dirname(at)
      if (up === at) return wanted
      at = up
    }
  }
}

/** Whether the file trigger at `rel` leaves `folder` once its links are followed. */
async function leaves(folder: string, rel: string): Promise<boolean> {
  const root = await realpath(folder).catch(() => null)
  // A project that is not on disk is the folder-gone rule's, not this one's.
  if (root === null) return false
  const target = await realTarget(folder, rel)
  const inside = relative(root, target)
  return inside.startsWith('..') || isAbsolute(inside) || inside.split(sep)[0] === '..'
}

/** The first project `a`'s triggers cannot work in, or `undefined`. */
export async function projectRefusal(
  a: Pick<Automation, 'folders' | 'triggers'>
): Promise<RuleRefusal | undefined> {
  const files = a.triggers.flatMap((t) => (t.kind === 'file' ? [t.path] : []))
  for (const folder of a.folders) {
    for (const path of files) {
      if (await leaves(folder, path)) {
        return {
          code: 'BAD_ARGS',
          message: `BAD_ARGS: the file trigger path "${path}" leaves ${folder} once its links are followed`
        }
      }
    }
  }
  if (!needsGithub(a.triggers)) return undefined
  const repos = await Promise.all(a.folders.map(repoName))
  const i = repos.findIndex((r) => r === null)
  return i >= 0 ? githubRefusal(a.triggers, a.folders[i]) : undefined
}
