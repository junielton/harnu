/**
 * Keep unit tests off the developer's machine. Runs in the worker before every test file
 * (`setupFiles` of `vitest.config.mts` only: the perf and Playwright configs keep the real
 * environment).
 *
 * - No `SHELL`, so `captureLoginPath` returns null instead of running `$SHELL -lic`, and
 *   `defaultShell` falls back to `/bin/bash`.
 * - An empty home folder per test file, under the run's temp root, so nothing reads the real
 *   `~/.claude` and no file sees what another one left there.
 * - No global or system git config, and no repo named by the environment.
 * - On macOS, git without the launcher that looks up Xcode on every call: see `direct-git.ts`.
 *
 * A real-CLI run (`HARNU_WITH_CLI`, `HARNU_WITH_CLI_LIVE`) asks for the real machine, sign-in
 * included, so the files in `tests/cli/` keep it then. Every other file stays isolated. A test
 * that needs one of these values sets it itself.
 */
import { mkdtempSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { expect } from 'vitest'
import { realTmpdir } from '../helpers/tmp'
import { withDirectGit } from './direct-git'

// Hooks and `git rebase --exec` export these in a linked worktree, and they beat `git -C`: a
// fixture's commit would land in the real repo. No test wants that, real CLI or not.
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete process.env[name]

const cliTests = join(import.meta.dirname, '..', 'cli') + sep
const usesRealCli =
  Boolean(process.env.HARNU_WITH_CLI || process.env.HARNU_WITH_CLI_LIVE) &&
  join(expect.getState().testPath ?? '').startsWith(cliTests)

if (!usesRealCli) {
  // Electron downloads its binary on first `require`: keep the real download cache, which CI
  // restores too. Windows finds it through `LOCALAPPDATA`, which stays.
  if (process.platform !== 'win32') {
    const caches =
      process.platform === 'darwin'
        ? join(homedir(), 'Library', 'Caches')
        : (process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'))
    process.env.electron_config_cache ??= join(caches, 'electron')
  }

  const home = mkdtempSync(join(process.env.HARNU_TEST_TMP_ROOT ?? realTmpdir(), 'home-'))

  // Unset, these fall back to the home folder.
  for (const name of ['SHELL', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME']) {
    delete process.env[name]
  }
  process.env.HOME = home
  process.env.USERPROFILE = home
  process.env.GIT_CONFIG_GLOBAL = '/dev/null'
  process.env.GIT_CONFIG_SYSTEM = '/dev/null'
  // Git older than 2.32 ignores the two above.
  process.env.GIT_CONFIG_NOSYSTEM = '1'

  const gitDir = process.env.HARNU_TEST_GIT_DIR
  if (gitDir) process.env.PATH = withDirectGit(process.env.PATH ?? '', gitDir)
}
