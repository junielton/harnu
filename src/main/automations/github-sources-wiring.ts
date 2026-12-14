/**
 * Automations P5 S-3: the real effects behind `github-sources.ts` — the app's one GitHub reader, the
 * origin remote, the budget's `gh` login, the main checkout and the cursor file. Events go on the same
 * bus as the local sources (`publishAutomationEvent`).
 *
 * Env-bound (Electron, git) ⇒ e2e-only per ADR-0001; the rules are `github-sources.ts` and
 * `events-core.ts`, unit-tested with fakes.
 */

import { app } from 'electron'
import { join } from 'node:path'
import { repoRoot } from '../data-dir'
import { githubBudget } from '../github-budget-tracker'
import { githubRepoFromRemote } from '../github-remote'
import { onAutomationsChange, readAutomations } from '../scheduler-shell'
import { runFile } from '../spawn-runner'
import { publishAutomationEvent } from './event-sources'
import { readGithubState, writeGithubState } from './github-cursor-file'
import { githubReader } from './github-reader'
import { createGithubSources, type GithubSourceDeps } from './github-sources'

async function repoName(folder: string): Promise<string | null> {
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

function realDeps(): GithubSourceDeps {
  const cursorFile = join(app.getPath('userData'), 'automations-github.json')
  return {
    reader: githubReader,
    emit: publishAutomationEvent,
    now: () => Date.now(),
    mainCheckout: repoRoot,
    repoName,
    viewer: () => githubBudget.snapshot().login,
    loadState: () => readGithubState(cursorFile),
    saveState: (state) => writeGithubState(cursorFile, state)
  }
}

/**
 * Start the GitHub sources: restore the notifications cursor first (R-9), then keep the reader's
 * demand in step with the automations on every change of the store (AC-11). Returns the stop, which
 * stops the reader too.
 */
export function startGithubEventSources(deps: GithubSourceDeps = realDeps()): () => void {
  const sources = createGithubSources(deps)
  let disposed = false
  let running = false
  let again = false
  let off: (() => void) | null = null
  const sync = async (): Promise<void> => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      do {
        again = false
        try {
          const { automations } = await readAutomations()
          if (!disposed) await sources.reconcile(automations)
        } catch (err) {
          console.warn('[automations] could not read the automations for the GitHub sources', err)
        }
      } while (again && !disposed)
    } finally {
      running = false
    }
  }
  void sources
    .start()
    .then(() => {
      if (disposed) return
      off = onAutomationsChange(() => void sync())
      void sync()
    })
    .catch((err) => console.warn('[automations] the GitHub sources could not start', err))
  return () => {
    disposed = true
    off?.()
    sources.dispose()
  }
}
