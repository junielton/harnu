import { ipcMain } from 'electron'
import { readFile } from 'node:fs/promises'
import {
  claudeSettingsPath,
  isAllowedSettingsPath,
  patchClaudeSettings,
  type ClaudeSettings,
  type SettingsPatch,
  UNSET
} from './claude-settings'
import { adapterFor, clientInfos, configDescriptorFor, probeManifest } from './adapter-registry'
import { patchClientConfig, readClientConfig } from './client-config-writer'
import type { CapabilityManifest, ProviderId } from '../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'

/**
 * IPC bridge for the "Claude config" Settings tab (issue #16, Phases 1–2). The
 * renderer reads the GLOBAL `~/.claude/settings.json` and writes field-level
 * edits through the hardened patch layer in `claude-settings.ts` — never a
 * whole-file reserialize from editor state.
 *
 * The wire patch is `{ set, unset }` (plain JSON) because the `UNSET` Symbol used
 * in-process can't cross the context bridge; we reconstitute it here.
 */

export interface ClaudeSettingsRead {
  /** Absolute path of the settings file (shown in the UI). */
  path: string
  /** Parsed settings, or `{}` when missing/empty/corrupt. */
  settings: ClaudeSettings
  /** True when the file exists on disk. */
  exists: boolean
  /** True when the file exists and is non-empty but does not parse to an object. */
  corrupt: boolean
}

/** Read + classify the global settings file for the viewer (never throws). */
async function readForUi(): Promise<ClaudeSettingsRead> {
  const path = claudeSettingsPath()
  let raw: string | null = null
  try {
    raw = await readFile(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      // A transient/permission read error — surface as "corrupt" so the UI stays
      // read-only rather than offering edits against an unknown state.
      return { path, settings: {}, exists: true, corrupt: true }
    }
    return { path, settings: {}, exists: false, corrupt: false }
  }
  if (raw.trim() === '') return { path, settings: {}, exists: true, corrupt: false }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { path, settings: {}, exists: true, corrupt: true }
    }
    return { path, settings: parsed as ClaudeSettings, exists: true, corrupt: false }
  } catch {
    return { path, settings: {}, exists: true, corrupt: true }
  }
}

export interface ClaudeSettingsWire {
  /** dot-path → new value */
  set?: Record<string, unknown>
  /** dot-paths to delete */
  unset?: string[]
}

export interface ClaudeSettingsPatchResult {
  ok: boolean
  settings?: ClaudeSettings
  error?: string
}

/** Apply a `{ set, unset }` wire patch through the hardened RMW.
 *
 * Every dot-path is screened against the write allowlist
 * ({@link isAllowedSettingsPath}) BEFORE it reaches the patch layer. The renderer
 * is sandboxed but untrusted, and the settings file holds command-executing
 * (`hooks.*`, `statusLine.command`) and permission subtrees; a rogue/buggy patch
 * targeting those is dropped (and logged) rather than written. Only fields the
 * GUI's own catalog manages survive the filter. */
async function applyWirePatch(wire: ClaudeSettingsWire): Promise<ClaudeSettingsPatchResult> {
  const patch: SettingsPatch = {}
  const rejected: string[] = []
  for (const [dotPath, value] of Object.entries(wire.set ?? {})) {
    if (isAllowedSettingsPath(dotPath)) patch[dotPath] = value
    else rejected.push(dotPath)
  }
  for (const dotPath of wire.unset ?? []) {
    if (isAllowedSettingsPath(dotPath)) patch[dotPath] = UNSET
    else rejected.push(dotPath)
  }
  if (rejected.length > 0) {
    console.warn(
      `[claudeSettings:patch] dropped ${rejected.length} disallowed path(s): ${rejected.join(', ')}`
    )
  }
  try {
    const settings = await patchClaudeSettings(claudeSettingsPath(), patch)
    return { ok: true, settings }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

// ── Any client's config file (T545 D5) ─────────────────────────────────────────────────────────

/** What the config tab reads for one client: its file, and whether it may be edited. */
export interface ClientSettingsRead extends ClaudeSettingsRead {
  /** The client's version is unknown or outside the tested range: every write is refused. */
  readOnly: boolean
  /** Set when the version is unknown (T545 E7): the CLI is not found, or did not answer. */
  versionUnknown?: VersionUnknown
}

export type VersionUnknown = 'not-installed' | 'unreadable'

/**
 * Whether another client's config file is read-only: it is, unless the client is enabled, its
 * installed version is known, and that version is inside the range Harnu was tested against
 * (spec §5.11: config writes stop out of range). A probe that has not answered yet is not a yes.
 * A CLI that is not found keeps the manifest's default `withinTestedRange`, so the version itself
 * is checked too.
 */
export function configReadOnly(
  info: { enabled: boolean; manifest: CapabilityManifest | null } | undefined
): boolean {
  if (!info?.enabled || !info.manifest) return true
  return info.manifest.cliVersion === null || !info.manifest.withinTestedRange
}

const isOn = (provider: ProviderId): boolean =>
  clientInfos().find((c) => c.provider === provider)?.enabled === true

type ConfigAccess = Pick<ClientSettingsRead, 'readOnly' | 'versionUnknown'>

/**
 * A client that is on is probed again first, so it is judged on what is installed now (T545 E7):
 * `agy` replaces its binary while Harnu runs, and any CLI can be removed. An unchanged binary costs
 * one `stat`. A probe that throws, or that finds no version, is read-only.
 */
async function accessFor(provider: ProviderId): Promise<ConfigAccess> {
  const info = (): ReturnType<typeof clientInfos>[number] | undefined =>
    clientInfos().find((c) => c.provider === provider)
  if (!info()?.enabled) return { readOnly: true }
  try {
    await probeManifest(provider)
  } catch {
    return { readOnly: true, versionUnknown: 'unreadable' }
  }
  const now = info()
  if (now?.manifest?.cliVersion === null) {
    const gone = now.manifest.unchecked === 'not-installed'
    return { readOnly: true, versionUnknown: gone ? 'not-installed' : 'unreadable' }
  }
  return { readOnly: configReadOnly(now) }
}

/**
 * Read a client's config file. The default client reads exactly as `claudeSettings:read` does;
 * another reads the first file its descriptor names, through the span writer's tolerant parser, or
 * asks the client itself where Harnu never writes the file (T545 F8).
 */
export async function readClientSettings(provider: ProviderId): Promise<ClientSettingsRead> {
  if (provider === DEFAULT_SESSION_PROVIDER) return { ...(await readForUi()), readOnly: false }
  const d = configDescriptorFor(provider)
  if (!d || d.files.length === 0) throw new Error(`Client "${provider}" declares no config file`)
  const access = await accessFor(provider)
  if (d.readOnlyKey === undefined)
    return { ...(await readClientConfig(d.files[0].path)), ...access }
  // T545 F8: the client reads its own file, so it is asked only while it is on.
  const adapter = isOn(provider) ? adapterFor(provider) : undefined
  if (!adapter?.readConfig) throw new Error(`Client "${provider}" cannot say what its settings are`)
  const { path, settings, corrupt } = await adapter.readConfig()
  return {
    path: path ?? d.files[0].path,
    settings,
    exists: true,
    corrupt,
    ...access,
    readOnly: true
  }
}

/** Patch a client's config file: Claude's writer for the default client, the span writer else. */
export async function patchClientSettings(
  provider: ProviderId,
  wire: ClaudeSettingsWire
): Promise<ClaudeSettingsPatchResult> {
  if (provider === DEFAULT_SESSION_PROVIDER) return applyWirePatch(wire)
  const d = configDescriptorFor(provider)
  if (!d || d.files.length === 0) return { ok: false, error: 'no config file' }
  if (d.readOnlyKey !== undefined)
    return { ok: false, error: 'read-only: Harnu never writes this file' }
  try {
    const access = await accessFor(provider)
    return await patchClientConfig(d.files[0].path, d.writable, wire, {
      readOnly: access.versionUnknown
        ? "read-only: the client's installed version is unknown"
        : access.readOnly
    })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function registerClaudeSettingsHandlers(): void {
  ipcMain.handle('claudeSettings:read', () => readForUi())
  ipcMain.handle('claudeSettings:patch', (_e, wire: ClaudeSettingsWire) => applyWirePatch(wire))
  ipcMain.handle('clientSettings:read', (_e, provider: ProviderId) => readClientSettings(provider))
  ipcMain.handle('clientSettings:patch', (_e, provider: ProviderId, wire: ClaudeSettingsWire) =>
    patchClientSettings(provider, wire)
  )
}
