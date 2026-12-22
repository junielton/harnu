/**
 * Antigravity CLI's surface (T545 E2, spec §5.11): its help pages read into a provider surface and
 * compared with the contract through `../../contract/surface-core.ts`. Pure: no I/O, no Node import.
 *
 * `agy` prints Go `flag`-shaped help (1.5.30): column-0 headers (`Usage of agy:` and `Flags:` before
 * options, `Available subcommands:` and `Commands:` before commands), every entry indented two
 * spaces (`  --add-dir   Add a directory…`, `  -c   Short alias…`, `  changelog   Show…`), and a
 * wrapped description indented further. It lists no hook events, so `hookEvents` is always null.
 * The settings keys come from the vendor's schema, when one is given (`settings-schema.ts`).
 */
import {
  ANTIGRAVITY_DECLARED_COMMANDS,
  ANTIGRAVITY_DECLARED_CONFIG_KEYS,
  ANTIGRAVITY_DECLARED_FLAGS,
  ANTIGRAVITY_DECLARED_HOOK_EVENTS,
  type AntigravityGate
} from './contract'
import { parseAntigravitySettingsSchema } from './settings-schema'
import {
  diffSurfaceAgainst,
  missingDeclaredIn,
  type DeclaredUsage,
  type MissingItem,
  type ProviderSurface,
  type SurfaceDiff
} from '../../contract/surface-core'
import { compareAntigravityVersions } from '../version'

export type AntigravitySurface = ProviderSurface

const DECLARED: DeclaredUsage<AntigravityGate> = {
  flags: ANTIGRAVITY_DECLARED_FLAGS,
  commands: ANTIGRAVITY_DECLARED_COMMANDS,
  hookEvents: ANTIGRAVITY_DECLARED_HOOK_EVENTS,
  configKeys: ANTIGRAVITY_DECLARED_CONFIG_KEYS
}

/** Read the option and command names out of one `agy` help page. */
export function parseAntigravityHelp(text: string): { options: string[]; commands: string[] } {
  const options = new Set<string>()
  const commands = new Set<string>()
  let section: 'options' | 'commands' | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    if (/^\S/.test(line)) {
      section = /^(Usage of \S+:|Flags:)$/.test(line)
        ? 'options'
        : /^(Available subcommands|Commands):$/.test(line)
          ? 'commands'
          : null
      continue
    }
    if (!section) continue
    // Entries sit at two spaces; a wrapped description is indented further.
    if (/^ */.exec(line)![0].length !== 2) continue
    const name = line.trim().split(/\s/)[0]
    if (section === 'options') {
      if (/^--?[A-Za-z][\w-]*$/.test(name)) options.add(name)
    } else if (/^[a-z][\w-]*$/.test(name)) {
      commands.add(name)
    }
  }
  return { options: [...options].sort(), commands: [...commands].sort() }
}

/** Build the surface from the help pages read for one version. */
export function buildAntigravitySurface(input: {
  version: string
  topHelp: string
  subcommandHelp: Record<string, string>
  /** The text of the vendor's settings schema; absent when it was not downloaded. */
  settingsSchema?: string
}): AntigravitySurface {
  const top = parseAntigravityHelp(input.topHelp)
  const commands: Record<string, string[]> = { '': top.commands }
  for (const [name, text] of Object.entries(input.subcommandHelp).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    commands[name] = parseAntigravityHelp(text).commands
  }
  return {
    version: input.version,
    options: top.options,
    commands,
    hookEvents: null,
    hookEventsSource: null,
    configKeys:
      input.settingsSchema === undefined
        ? null
        : parseAntigravitySettingsSchema(input.settingsSchema)
  }
}

/**
 * The declared items `surface` lacks. Hook events are never compared (`agy` lists none), and config
 * keys only when the surface has the schema's list.
 */
export function missingAntigravityDeclared(
  surface: Pick<AntigravitySurface, 'options' | 'commands' | 'configKeys'>
): MissingItem<AntigravityGate>[] {
  return missingDeclaredIn(surface, DECLARED)
}

/**
 * Compare a release's surface with the snapshot, against the declared usage. A flag newer than the
 * release compared ({@link ANTIGRAVITY_DECLARED_FLAGS}' `since`) is not one it dropped.
 */
export function diffAntigravitySurface(
  snapshot: AntigravitySurface,
  latest: AntigravitySurface
): SurfaceDiff<AntigravityGate> {
  const diff = diffSurfaceAgainst(snapshot, latest, DECLARED)
  const notYet = new Set(
    ANTIGRAVITY_DECLARED_FLAGS.filter(
      (f) => f.since && compareAntigravityVersions(latest.version, f.since) < 0
    ).map((f) => f.flag)
  )
  return { ...diff, removedDeclared: diff.removedDeclared.filter((m) => !notYet.has(m.name)) }
}
