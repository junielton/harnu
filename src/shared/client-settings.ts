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
  /** Posture rows: a saved choice is not used for a session an agent starts (T545 F8). */
  operatorOnly?: true
  /** The choice takes the client's limits away: the sentence, with `{client}`, shown while it counts. */
  riskKey?: string
  /** What to know about the choice, shown the same way but as a fact, not a warning. */
  noteKey?: string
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
  /**
   * The value is for a new session alone (T545 F8): one opened again keeps its own, which the client
   * remembers. A copy keeps what the client copies: of Codex's three that is the posture, and its config gives the others. A saved posture
   * would otherwise widen a read-only conversation.
   */
  newOnly?: true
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
  /** The path of a key that counts in place of this one while it is set (T545 F8). */
  notUsedWith?: string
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
  /**
   * Set when Harnu never writes this file (T545 F8): the i18n key of the reason, with `{client}`. The
   * tab shows the values and refuses every edit, whatever the client's version is.
   */
  readOnlyKey?: string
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

/** Every row of a catalog, in order. */
export function catalogRows(catalog: LaunchCatalog): LaunchRow[] {
  return catalog.sections.flatMap((s) => s.rows)
}

/** One stored value read against its row: the value, or undefined when it does not fit. */
function sanitizeValue(row: LaunchRow, v: unknown): string | boolean | string[] | undefined {
  switch (row.type) {
    case 'bool':
      return typeof v === 'boolean' ? v : undefined
    case 'list': {
      if (!Array.isArray(v)) return undefined
      const items = v
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.trim())
        .filter(Boolean)
      return items.length ? items : undefined
    }
    case 'select':
      if (typeof v !== 'string' || !v) return undefined
      if (row.options && !row.options.some((o) => o.value === v)) {
        // A free-text model (the endpoint override) is the one select that may hold any value.
        return row.normalized === 'model' ? v : undefined
      }
      return v
    default:
      return typeof v === 'string' && v.trim() !== '' ? v : undefined
  }
}

/**
 * A client's stored launch config read against its catalog (T545 D5, D-2): a key the catalog does
 * not declare, a value of the wrong type, or a choice the row does not offer is dropped, so a
 * hand-edited file or a key a later catalog removed never reaches argv.
 */
export function sanitizeClientLaunchConfig(
  catalog: LaunchCatalog,
  raw: unknown
): ClientLaunchConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const src = raw as Record<string, unknown>
  const out: ClientLaunchConfig = {}
  for (const row of catalogRows(catalog)) {
    if (!(row.key in src)) continue
    const v = sanitizeValue(row, src[row.key])
    if (v !== undefined) out[row.key] = v
  }
  return out
}

export interface ChoiceLine {
  key: string
  risk: boolean
}

/** The sentence of a row's choice, its own or the inherited one, if it has one. */
export function choiceLine(
  row: LaunchRow,
  own: Record<string, unknown>,
  inherited: Record<string, unknown> = {}
): ChoiceLine | undefined {
  const value = own[row.key] ?? inherited[row.key]
  const choice = row.options?.find((o) => o.value === value)
  const key = choice?.riskKey ?? choice?.noteKey
  return key === undefined ? undefined : { key, risk: choice?.riskKey !== undefined }
}

/**
 * `cfg` without what a client keeps for some starts only (T545 F8): `newOnly` rows for a session that
 * is opened again or copied, and `operatorOnly` choices for one an agent starts.
 */
export function dropForStart(
  catalog: LaunchCatalog,
  cfg: ClientLaunchConfig,
  start: { fresh: boolean; byAgent: boolean }
): ClientLaunchConfig {
  const out: ClientLaunchConfig = { ...cfg }
  for (const row of catalogRows(catalog)) {
    const choice = row.options?.find((o) => o.value === out[row.key])
    if ((row.newOnly && !start.fresh) || (choice?.operatorOnly && start.byAgent))
      delete out[row.key]
  }
  return out
}

/** Between two scopes' values of an accumulating text row (as Claude's `ACCUMULATE_SEP`). */
export const ACCUMULATE_TEXT_SEP = '\n\n---\n\n'

/**
 * `over` on top of `base`: a later scope wins, except an accumulating row, whose value is added to
 * the inherited one (lists unioned in order, text joined).
 */
export function mergeClientLaunchConfig(
  catalog: LaunchCatalog,
  base: ClientLaunchConfig,
  over: ClientLaunchConfig
): ClientLaunchConfig {
  const out: ClientLaunchConfig = { ...base }
  const accumulate = new Set(
    catalogRows(catalog)
      .filter((r) => r.accumulate)
      .map((r) => r.key)
  )
  for (const [k, v] of Object.entries(over)) {
    const prev = out[k]
    if (accumulate.has(k) && Array.isArray(prev) && Array.isArray(v)) {
      out[k] = [...new Set([...prev, ...v])]
    } else if (accumulate.has(k) && typeof prev === 'string' && typeof v === 'string') {
      out[k] = `${prev}${ACCUMULATE_TEXT_SEP}${v}`
    } else out[k] = v
  }
  return out
}

/**
 * The argv a catalog's own rows produce (T545 D5, D-4): one `--flag=value` argument per value, so a
 * value starting with a dash, or a variadic flag, never swallows the next argument. A switch set on
 * gives its flag, set off its negative flag, unset nothing. Rows with no `flag` (the normalized
 * model, effort and posture, and extra arguments) are the launch request's, not this function's.
 */
/**
 * `cfg` without the values of rows whose normalized field the client's gates switch off (T545 D5):
 * a value saved before a probe turned the field off is kept on disk but never launched, the way the
 * form hides it. Posture is handled by {@link resolveLaunchPosture}.
 */
export function dropGatedOff(
  catalog: LaunchCatalog,
  cfg: ClientLaunchConfig,
  gates: CapabilityGates
): ClientLaunchConfig {
  const out: ClientLaunchConfig = { ...cfg }
  for (const row of catalogRows(catalog)) {
    if (row.normalized && !normalizedOn(row.normalized, gates)) delete out[row.key]
  }
  return out
}

export function buildCatalogArgs(catalog: LaunchCatalog, options: ClientLaunchConfig): string[] {
  const out: string[] = []
  for (const row of catalogRows(catalog)) {
    if (!row.flag) continue
    const v = options[row.key]
    if (v === undefined) continue
    if (row.type === 'bool') {
      if (v === true) out.push(row.flag)
      else if (v === false && row.negFlag) out.push(row.negFlag)
    } else if (Array.isArray(v)) {
      for (const item of v) out.push(`${row.flag}=${item}`)
    } else if (typeof v === 'string' && v !== '') out.push(`${row.flag}=${v}`)
  }
  return out
}

/**
 * Extra arguments without the flags Harnu owns (D-5): a reserved flag goes with its value in every
 * form the client's parser reads it: `--flag value`, `--flag=value`, an attached short value
 * (`-pfoo`, `-p=foo`) and a short cluster (`-sv`, `-sp foo`, `-spfoo`). A short flag named in
 * `valueShorts` takes the rest of its cluster as its value, so `-nproject` is not read as `-p`. A
 * value is taken to be the next token unless it starts with a dash.
 */
export function stripReserved(
  args: string[],
  reserved: readonly string[],
  valueShorts: readonly string[] = []
): string[] {
  const set = new Set(reserved)
  const takesValue = new Set(valueShorts)
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const hit = reservedForm(args[i], set, takesValue)
    if (!hit) {
      out.push(args[i])
      continue
    }
    if (hit === 'next' && i + 1 < args.length && !args[i + 1].startsWith('-')) i++
  }
  return out
}

/**
 * Whether `a` sets a reserved flag and, if so, whether the next token may be a value it carries:
 * `'next'` when the flag (or the cluster's last flag, a value taker or a reserved one) ends the
 * token, `'self'` when the token holds everything.
 */
function reservedForm(
  a: string,
  reserved: Set<string>,
  takesValue: Set<string>
): false | 'self' | 'next' {
  if (a.startsWith('--')) {
    const eq = a.indexOf('=')
    if (!reserved.has(eq === -1 ? a : a.slice(0, eq))) return false
    return eq === -1 ? 'next' : 'self'
  }
  if (!a.startsWith('-')) return false
  let found = false
  for (let k = 1; k < a.length; k++) {
    const flag = `-${a[k]}`
    if (reserved.has(flag)) found = true
    if (takesValue.has(flag)) {
      if (!found) return false
      return k === a.length - 1 ? 'next' : 'self'
    }
  }
  if (!found) return false
  return reserved.has(`-${a[a.length - 1]}`) ? 'next' : 'self'
}

/**
 * The posture a saved choice launches with (D-3, spec §5.13): the option's posture when the
 * client's manifest still lists it, otherwise none. Never a near posture.
 */
export function resolveLaunchPosture(
  catalog: LaunchCatalog,
  saved: unknown,
  postures: readonly Posture[]
): Posture | undefined {
  if (typeof saved !== 'string') return undefined
  const row = catalogRows(catalog).find((r) => r.normalized === 'posture')
  const opt = row?.options?.find((o) => o.value === saved)
  return opt?.posture && postures.includes(opt.posture) ? opt.posture : undefined
}
