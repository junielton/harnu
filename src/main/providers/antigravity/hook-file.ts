/**
 * Harnu's own group in Antigravity's global `hooks.json` (T545 E4, plan D-1 as answered on
 * 2026-12-12).
 *
 * `agy` has no per-launch hook flag and no relocation that keeps the sign-in (A6 check 9, E0 P-2),
 * so Harnu's hooks live in the operator's `~/.gemini/config/hooks.json`, as ONE group named
 * {@link HARNU_HOOK_GROUP}. The rules D-1 sets:
 *  - Harnu writes it only while Antigravity is turned on, and removes it when it is turned off.
 *  - It edits only the span of its own key through `jsonc-parser` (`client-config-writer.ts`), so
 *    every other byte (other groups, comments, line ends) stays as it was. No `.backup` beside it.
 *  - It never touches a file it cannot parse, and never switches back on a group the operator
 *    switched off (`"enabled": false`).
 *  - Every entry runs Harnu's script, which does nothing in an `agy` Harnu did not start.
 *
 * Every function takes the file's path, so tests run on temp directories only (`paths.ts` spells the
 * real one). On Windows the group runs the PowerShell twin of the script (T545 E10).
 *
 * The file's shape: the workspace `.agents/hooks.json` form was run live in A6 and E0 (event keys,
 * `command` handlers with a `timeout` in seconds). The global location, the named group and its
 * `enabled` key come from the vendor's hooks page (antigravity.google/docs/hooks, read 2026-12-13)
 * and the doc the CLI ships; E4's live check records them. `PreToolUse` and `PostToolUse` take
 * `{ matcher, hooks }` entries, the other events a bare list of handlers.
 */
import { win32 } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { ClientHookFileState } from '../../../shared/agent-adapter'
import { patchClientConfig, readClientConfig } from '../../client-config-writer'
import { ANTIGRAVITY_HOOK_EVENTS, HOOK_GROUP_TIMEOUT_S } from './hook-script'

/** The one key Harnu owns in `hooks.json`. */
export const HARNU_HOOK_GROUP = 'harnu'

/** The events whose entries take a tool `matcher` (vendor hooks page). */
const MATCHER_EVENTS = new Set(['PreToolUse', 'PostToolUse'])

/** What the group holds ({@link ClientHookFileState}): the one definition is the shared type. */
export type HookGroupState = ClientHookFileState

/** Single-quote `s` for `sh -c` (the hook runs through `sh -c`, E0). */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** The PowerShell twin beside the bash script at `scriptPath`. */
const ps1Of = (scriptPath: string): string => scriptPath.replace(/\.sh$/, '.ps1')

/**
 * The character that keeps `path` out of a `cmd.exe` command line, or null when it can be passed: a
 * `%` is read as a variable even inside double quotes, and a `"` closes them.
 */
export function unsafeForCmd(path: string): 'percent' | 'quote' | null {
  if (path.includes('%')) return 'percent'
  return path.includes('"') ? 'quote' : null
}

/** A drive-letter folder with nothing in it that `cmd.exe` would split or read as a sign. */
const PLAIN_WINDOWS_FOLDER = /^[A-Za-z]:\\[A-Za-z0-9_.\\-]*$/

/**
 * Windows PowerShell by its full path under `systemRoot`, or null when there is none that can be
 * written. `cmd.exe` looks in the current folder first, so a bare `powershell` could run a project's
 * own file. The path is resolved here, not left as `%SystemRoot%`: an unset variable stays in the line
 * as text, which `cmd.exe` would then read as a folder under the current one. It is written unquoted
 * because `cmd /c` drops the outer quotes of a line that starts with one and holds more, so a root
 * that would need them is refused.
 */
function windowsPowerShell(systemRoot: string | undefined): string | null {
  if (!systemRoot || !PLAIN_WINDOWS_FOLDER.test(systemRoot)) return null
  return win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/**
 * The command of one entry, or null when it cannot be written. On Windows `agy` runs it through
 * `cmd.exe` (vendor changelog 1.5.8), so it is Windows PowerShell on the twin, the twin's path in
 * double quotes.
 */
function commandFor(
  scriptPath: string,
  event: string,
  platform: NodeJS.Platform,
  systemRoot: string | undefined
): string | null {
  if (platform !== 'win32') return `bash ${shellQuote(scriptPath)} ${event}`
  const argv = windowsHookArgv(scriptPath, event, systemRoot)
  if (!argv) return null
  const ps1 = ps1Of(scriptPath)
  return [argv.file, ...argv.args.map((a) => (a === ps1 ? `"${a}"` : a))].join(' ')
}

/**
 * The program and arguments of one Windows entry, as a list: the group writes them as a command line,
 * and the self-check (`hook-check.ts`) runs them. Null when there is no path to PowerShell.
 */
export function windowsHookArgv(
  scriptPath: string,
  event: string,
  systemRoot: string | undefined = process.env.SystemRoot
): { file: string; args: string[] } | null {
  const file = windowsPowerShell(systemRoot)
  if (!file) return null
  return {
    file,
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      ps1Of(scriptPath),
      event
    ]
  }
}

/** Why Harnu will not write its group for this script, or null when it can. */
export function unwritableReason(
  scriptPath: string,
  platform: NodeJS.Platform = process.platform,
  systemRoot: string | undefined = process.env.SystemRoot
): 'path-percent' | 'path-quote' | 'system-root' | null {
  if (platform !== 'win32') return null
  const unsafe = unsafeForCmd(ps1Of(scriptPath))
  if (unsafe) return `path-${unsafe}`
  return windowsPowerShell(systemRoot) ? null : 'system-root'
}

/**
 * The group Harnu writes for the script at `scriptPath`. Pure. Null on Windows when `systemRoot` gives
 * no path to PowerShell ({@link windowsPowerShell}).
 */
export function harnuHookGroup(
  scriptPath: string,
  platform: NodeJS.Platform = process.platform,
  systemRoot: string | undefined = process.env.SystemRoot
): Record<string, unknown> | null {
  const group: Record<string, unknown> = {}
  for (const event of ANTIGRAVITY_HOOK_EVENTS) {
    const command = commandFor(scriptPath, event, platform, systemRoot)
    if (command === null) return null
    const handler = { type: 'command', command, timeout: HOOK_GROUP_TIMEOUT_S }
    group[event] = MATCHER_EVENTS.has(event) ? [{ matcher: '*', hooks: [handler] }] : [handler]
  }
  return group
}

function stateOf(
  value: unknown,
  scriptPath: string,
  platform: NodeJS.Platform,
  systemRoot: string | undefined
): HookGroupState {
  if (value === undefined) return 'missing'
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'changed'
  const { enabled, ...rest } = value as Record<string, unknown>
  if (enabled === false) return 'disabled'
  if (enabled !== undefined && enabled !== true) return 'changed'
  const current = harnuHookGroup(scriptPath, platform, systemRoot)
  return isDeepStrictEqual(rest, current) ? 'installed' : 'changed'
}

/** The state of Harnu's group in `hooksFile`. Reads only; never throws. */
export async function checkHarnuGroup(
  hooksFile: string,
  scriptPath: string,
  platform: NodeJS.Platform = process.platform,
  systemRoot: string | undefined = process.env.SystemRoot
): Promise<HookGroupState> {
  const read = await readClientConfig(hooksFile)
  if (read.corrupt) return 'corrupt'
  return stateOf(read.settings[HARNU_HOOK_GROUP], scriptPath, platform, systemRoot)
}

/**
 * Write Harnu's group when it is missing or changed; returns the state after the call. A disabled
 * group and a corrupt file are left exactly as they are, and on Windows nothing is written for a
 * script path `cmd.exe` cannot pass, or when `systemRoot` gives no path to PowerShell.
 */
export async function ensureHarnuGroup(
  hooksFile: string,
  scriptPath: string,
  platform: NodeJS.Platform = process.platform,
  log: (line: string) => void = (line) => console.warn(line),
  systemRoot: string | undefined = process.env.SystemRoot
): Promise<HookGroupState> {
  const state = await checkHarnuGroup(hooksFile, scriptPath, platform, systemRoot)
  if (state !== 'missing' && state !== 'changed') return state
  const reason = unwritableReason(scriptPath, platform, systemRoot)
  const group = reason ? null : harnuHookGroup(scriptPath, platform, systemRoot)
  if (!group) {
    log(
      reason === 'path-percent' || reason === 'path-quote'
        ? `[antigravity] not writing Harnu's hook group: the script path holds a ${reason.slice('path-'.length)} sign, which cmd.exe cannot pass`
        : "[antigravity] not writing Harnu's hook group: SystemRoot does not give a full path to PowerShell that cmd.exe can run unquoted"
    )
    return 'missing'
  }
  const r = await patchClientConfig(
    hooksFile,
    [HARNU_HOOK_GROUP],
    { set: { [HARNU_HOOK_GROUP]: group } },
    { backup: false }
  )
  if (!r.ok) return 'corrupt'
  return stateOf(r.settings?.[HARNU_HOOK_GROUP], scriptPath, platform, systemRoot)
}

/** Remove Harnu's group, whatever it holds. Nothing else in the file changes. */
export async function removeHarnuGroup(
  hooksFile: string
): Promise<'removed' | 'absent' | 'corrupt'> {
  const read = await readClientConfig(hooksFile)
  if (read.corrupt) return 'corrupt'
  if (!read.exists || read.settings[HARNU_HOOK_GROUP] === undefined) return 'absent'
  const r = await patchClientConfig(
    hooksFile,
    [HARNU_HOOK_GROUP],
    { unset: [HARNU_HOOK_GROUP] },
    { backup: false }
  )
  return r.ok ? 'removed' : 'corrupt'
}
