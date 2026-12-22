/**
 * What Antigravity sessions need for Harnu's hooks (T545 E4, plan D-1, D-7).
 *
 *  - {@link prepareAntigravityHooks} runs when the adapter starts (only while the client is on): it
 *    writes the script under Harnu's user data, puts Harnu's group in `agy`'s global `hooks.json`,
 *    and records in a marker that it did, so turning the client off knows there is a group to remove.
 *  - {@link antigravityHookEnv} runs at every launch: it re-reads the group, and hands `agy` the
 *    bridge's endpoint file only while the group is installed and the bridge listens. Otherwise the
 *    session starts with no Harnu gate and answers its approvals in its own UI.
 *  - {@link removeAntigravityHooks} removes the group, but only when the marker says Harnu wrote one:
 *    with no marker it reads and writes nothing under `~/.gemini`.
 *
 * Every path comes in through {@link AntigravityHookDeps}, so tests use temp directories only; the
 * real ones are built in {@link defaultAntigravityHookDeps}, which only the adapter registry calls.
 */
import { app } from 'electron'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { currentHookEndpoint, currentHookProofKey } from '../../hook-endpoint-file'
import type { HookRunner } from './hook-check'
import {
  checkHarnuGroup,
  ensureHarnuGroup,
  removeHarnuGroup,
  type HookGroupState
} from './hook-file'
import { HARNU_ANTIGRAVITY_ENDPOINT_ENV, writeAntigravityHookScript } from './hook-script'
import { antigravityHooksFile } from './paths'

export interface AntigravityHookDeps {
  /** `agy`'s global `hooks.json`. */
  hooksFile: string
  /** Where Harnu keeps its script (`harnu-hook.sh`). */
  scriptDir: string
  /** The marker that says Harnu wrote its group, and in which file. */
  markerFile: string
  /** The bridge's endpoint file, null while it is not listening or has no proof key. */
  endpoint: () => string | null
  /** The platform the group is written for; this machine's when absent. */
  platform?: NodeJS.Platform
  /** `%SystemRoot%`, where the Windows group finds PowerShell; this process's when absent. */
  systemRoot?: string
  /** Runs the Windows self-check (`hook-check.ts`); the spawn runner when absent. */
  run?: HookRunner
}

/** The real paths: `~/.gemini/config/hooks.json` and `<userData>/antigravity/`. */
export function defaultAntigravityHookDeps(): AntigravityHookDeps {
  const scriptDir = join(app.getPath('userData'), 'antigravity')
  return {
    hooksFile: antigravityHooksFile(),
    scriptDir,
    markerFile: join(scriptDir, 'hook-group.json'),
    endpoint: () => (currentHookProofKey() ? currentHookEndpoint() : null)
  }
}

/** Where the script lives for `deps`. */
export function antigravityScriptPath(deps: AntigravityHookDeps): string {
  return join(deps.scriptDir, 'harnu-hook.sh')
}

async function writeMarker(deps: AntigravityHookDeps): Promise<void> {
  const content = JSON.stringify({ hooksFile: deps.hooksFile }) + '\n'
  const current = await readFile(deps.markerFile, 'utf8').catch(() => null)
  if (current === content) return
  await mkdir(dirname(deps.markerFile), { recursive: true })
  const tmp = `${deps.markerFile}.${process.pid}.tmp`
  await writeFile(tmp, content, { mode: 0o600 })
  await rename(tmp, deps.markerFile)
}

/** Write the script and Harnu's group; returns the group's state. Never throws. */
export async function prepareAntigravityHooks(
  deps: AntigravityHookDeps,
  log: (line: string) => void = (line) => console.warn(line)
): Promise<HookGroupState> {
  try {
    const { sh } = await writeAntigravityHookScript(deps.scriptDir, deps.platform)
    const state = await ensureHarnuGroup(deps.hooksFile, sh, deps.platform, log, deps.systemRoot)
    if (state === 'installed') await writeMarker(deps)
    else
      log(
        `[antigravity] Harnu's hook group is ${state} in ${deps.hooksFile}: approvals stay in the client`
      )
    return state
  } catch (err) {
    log(
      `[antigravity] the hook group could not be written: approvals stay in the client (${String(err)})`
    )
    return 'corrupt'
  }
}

/**
 * The hook variable for one launch, and the group's state now. The variable names a file; the port
 * and token stay in that 0600 file, never in the spec.
 */
export async function antigravityHookEnv(
  deps: AntigravityHookDeps,
  log: (line: string) => void = (line) => console.warn(line)
): Promise<{ env: Record<string, string>; state: HookGroupState }> {
  const state = await checkHarnuGroup(
    deps.hooksFile,
    antigravityScriptPath(deps),
    deps.platform,
    deps.systemRoot
  )
  if (state !== 'installed') {
    log(`[antigravity] Harnu's hook group is ${state}: launching with no Harnu gate`)
    return { env: {}, state }
  }
  const endpoint = deps.endpoint()
  if (!endpoint) {
    log('[antigravity] the hook bridge is not listening: launching with no Harnu gate')
    return { env: {}, state }
  }
  return { env: { [HARNU_ANTIGRAVITY_ENDPOINT_ENV]: endpoint }, state }
}

/**
 * Remove Harnu's group if the marker says Harnu wrote one. `no-marker`: nothing was read or written
 * under `~/.gemini`. A corrupt file keeps the marker, so a later attempt can still remove the group.
 */
export async function removeAntigravityHooks(
  markerFile: string
): Promise<'removed' | 'absent' | 'corrupt' | 'no-marker'> {
  const raw = await readFile(markerFile, 'utf8').catch(() => null)
  if (raw === null) return 'no-marker'
  let hooksFile: unknown
  try {
    hooksFile = (JSON.parse(raw) as { hooksFile?: unknown }).hooksFile
  } catch {
    hooksFile = undefined
  }
  if (typeof hooksFile !== 'string' || hooksFile === '') {
    await rm(markerFile, { force: true })
    return 'no-marker'
  }
  const r = await removeHarnuGroup(hooksFile)
  if (r !== 'corrupt') await rm(markerFile, { force: true })
  return r
}
