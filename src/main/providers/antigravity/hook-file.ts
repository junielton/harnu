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
 * real one).
 *
 * The file's shape: the workspace `.agents/hooks.json` form was run live in A6 and E0 (event keys,
 * `command` handlers with a `timeout` in seconds). The global location, the named group and its
 * `enabled` key come from the vendor's hooks page (antigravity.google/docs/hooks, read 2026-12-13)
 * and the doc the CLI ships; E4's live check records them. `PreToolUse` and `PostToolUse` take
 * `{ matcher, hooks }` entries, the other events a bare list of handlers.
 */
import { isDeepStrictEqual } from 'node:util'
import { patchClientConfig, readClientConfig } from '../../client-config-writer'
import { ANTIGRAVITY_HOOK_EVENTS, HOOK_GROUP_TIMEOUT_S } from './hook-script'

/** The one key Harnu owns in `hooks.json`. */
export const HARNU_HOOK_GROUP = 'harnu'

/** The events whose entries take a tool `matcher` (vendor hooks page). */
const MATCHER_EVENTS = new Set(['PreToolUse', 'PostToolUse'])

/**
 * What the group holds:
 * - `installed`: the group is there, as Harnu writes it.
 * - `missing`: no group, or no file.
 * - `disabled`: the operator set `"enabled": false`.
 * - `changed`: the group differs from what Harnu writes (a hand edit, or another script path).
 * - `corrupt`: the file is unreadable, or does not parse to an object.
 */
export type HookGroupState = 'installed' | 'missing' | 'disabled' | 'changed' | 'corrupt'

/** Single-quote `s` for `sh -c` (the hook runs through `sh -c`, E0). */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** The group Harnu writes for the script at `scriptPath`. Pure. */
export function harnuHookGroup(scriptPath: string): Record<string, unknown> {
  const group: Record<string, unknown> = {}
  for (const event of ANTIGRAVITY_HOOK_EVENTS) {
    const handler = {
      type: 'command',
      command: `bash ${shellQuote(scriptPath)} ${event}`,
      timeout: HOOK_GROUP_TIMEOUT_S
    }
    group[event] = MATCHER_EVENTS.has(event) ? [{ matcher: '*', hooks: [handler] }] : [handler]
  }
  return group
}

function stateOf(value: unknown, scriptPath: string): HookGroupState {
  if (value === undefined) return 'missing'
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'changed'
  const { enabled, ...rest } = value as Record<string, unknown>
  if (enabled === false) return 'disabled'
  if (enabled !== undefined && enabled !== true) return 'changed'
  return isDeepStrictEqual(rest, harnuHookGroup(scriptPath)) ? 'installed' : 'changed'
}

/** The state of Harnu's group in `hooksFile`. Reads only; never throws. */
export async function checkHarnuGroup(
  hooksFile: string,
  scriptPath: string
): Promise<HookGroupState> {
  const read = await readClientConfig(hooksFile)
  if (read.corrupt) return 'corrupt'
  return stateOf(read.settings[HARNU_HOOK_GROUP], scriptPath)
}

/**
 * Write Harnu's group when it is missing or changed; returns the state after the call. A disabled
 * group and a corrupt file are left exactly as they are.
 */
export async function ensureHarnuGroup(
  hooksFile: string,
  scriptPath: string
): Promise<HookGroupState> {
  const state = await checkHarnuGroup(hooksFile, scriptPath)
  if (state !== 'missing' && state !== 'changed') return state
  const r = await patchClientConfig(
    hooksFile,
    [HARNU_HOOK_GROUP],
    { set: { [HARNU_HOOK_GROUP]: harnuHookGroup(scriptPath) } },
    { backup: false }
  )
  if (!r.ok) return 'corrupt'
  return stateOf(r.settings?.[HARNU_HOOK_GROUP], scriptPath)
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
