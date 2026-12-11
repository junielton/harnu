/**
 * Settings parity (T545 D5, spec §5.13): the vocabulary every client uses to describe its launch
 * options and its own config file. Each adapter declares a {@link ClientSettings} as pure data under
 * `src/main/providers/<id>/`; it reaches the renderer on `ClientInfo.settings`, and the main process
 * builds argv and enforces config writes from the same object, so the form and the behaviour cannot
 * disagree.
 *
 * Pure: no Node, Electron or Vue import, so main, preload and renderer all read it.
 */
import type { Posture } from './agent-adapter'
import type { CapabilityGates } from './capability-gates'

/** How a launch row is edited. `extra` is the free-text extra-arguments field. */
export type LaunchFieldType = 'text' | 'textarea' | 'list' | 'select' | 'bool' | 'extra'

/**
 * The launch fields every client maps to its own flags (spec §5.13, "Normalized launch fields").
 * A row that names one is shown only while the manifest says the client can honour it.
 */
export type NormalizedField =
  'model' | 'effort' | 'posture' | 'instructions' | 'mcp' | 'toolAllow' | 'toolDeny' | 'extraArgs'

/** One choice of a `select` row. */
export interface LaunchOption {
  /** What is stored and passed to the client. */
  value: string
  /**
   * Posture rows only: the Harnu posture this value is, or null for a mode only this client has.
   * An option whose posture the probe turned off is hidden, never swapped for a near one.
   */
  posture?: Posture | null
  /** Shown instead of the raw value (mono) when set. */
  labelKey?: string
  danger?: boolean
}

export interface LaunchRow {
  /** The stored key in the client's launch config. */
  key: string
  type: LaunchFieldType
  normalized?: NormalizedField
  options?: LaunchOption[]
  /** `text` rows: datalist suggestions. */
  suggestions?: string[]
  /** `bool` rows: the client has an explicit off flag, so "Off" is offered at the global scope too. */
  negatable?: boolean
  danger?: boolean
  /** The value is added to the inherited one (text joined, lists unioned) instead of replacing it. */
  accumulate?: boolean
  /** The flag the value becomes, for clients whose argv is built from the catalog. */
  flag?: string
  /** `bool` rows: the flag an explicit "Off" becomes. */
  negFlag?: string
  labelKey: string
  hintKey?: string
}

export interface LaunchSection {
  /** Names the section; its heading is `${eyebrowPrefix}.${eyebrow}` (see {@link LaunchCatalog}). */
  eyebrow: string
  rows: LaunchRow[]
}

export interface LaunchCatalog {
  sections: LaunchSection[]
  /** Flags the extra-arguments field may not carry: Harnu sets them itself. Stripped in main. */
  reservedFlags: string[]
  /** The client takes a custom Anthropic-compatible endpoint (the Endpoints registry). */
  endpoints: boolean
  /** i18n prefix of the section headings; `claudeBoot.sections` when absent. */
  eyebrowPrefix?: string
}

/** A client's stored launch options: catalog key to value. */
export type ClientLaunchConfig = Record<string, string | boolean | string[]>

export type ConfigControl = 'toggle' | 'select' | 'number' | 'text' | 'tags'

/** One known key of a client's config file (the typed rows of the config tab). */
export interface ConfigKeyDef {
  /** Dot-path of the key in the file. */
  path: string
  group: string
  type: ConfigControl
  labelKey: string
  descKey: string
  /** The documented default, shown as the "Default" hint; never written. */
  default?: unknown
  docs?: string
  options?: Array<{ value: string; labelKey?: string; danger?: boolean }>
  min?: number
  max?: number
  danger?: boolean
}

export interface ConfigFile {
  id: string
  /** Absolute path on this machine. */
  path: string
  format: 'json' | 'toml' | 'yaml'
}

export interface ConfigDescriptor {
  files: ConfigFile[]
  /** The order the groups' sections render in. */
  groups: string[]
  known: ConfigKeyDef[]
  /** Top-level keys Harnu itself manages: shown read-only, never written from the tab. */
  ownedKeys: string[]
  /** The exact dot-paths a write may touch. Every other byte of the file is kept. */
  writable: string[]
}

export interface ClientSettings {
  launch: LaunchCatalog
  /** Null: the client has no config tab. */
  config: ConfigDescriptor | null
}

/** The gate a normalized field follows; a field with none is always shown. */
function normalizedOn(field: NormalizedField, gates: CapabilityGates): boolean {
  switch (field) {
    case 'effort':
      return gates.effortField.on
    case 'instructions':
      return gates.environmentDoc.on
    case 'mcp':
      return gates.mcpVerbs.on
    case 'toolAllow':
    case 'toolDeny':
      return gates.toolFields.on
    default:
      return true
  }
}

/**
 * The sections a launch form shows for a client: its catalog, minus every normalized row whose
 * capability is off and every posture option the probe no longer lists. A section left with no row
 * is dropped. Hidden, never disabled (spec §5.13).
 */
export function visibleLaunchSections(
  settings: ClientSettings,
  gates: CapabilityGates
): LaunchSection[] {
  const out: LaunchSection[] = []
  for (const sec of settings.launch.sections) {
    const rows: LaunchRow[] = []
    for (const row of sec.rows) {
      if (row.normalized && !normalizedOn(row.normalized, gates)) continue
      if (row.normalized === 'posture' && row.options) {
        const options = row.options.filter(
          (o) => o.posture === null || o.posture === undefined || gates.postures.includes(o.posture)
        )
        if (options.length === 0) continue
        rows.push({ ...row, options })
      } else rows.push(row)
    }
    if (rows.length) out.push({ ...sec, rows })
  }
  return out
}
