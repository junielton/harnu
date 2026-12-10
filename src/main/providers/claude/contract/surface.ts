/**
 * Claude Code's surface (T545 C7, spec §5.11): what a CLI release exposes that can be read
 * without logging in, and how it is compared with the contract. Pure: no I/O, no Node import.
 *
 * - **Options** and **commands** come from `claude --help` and `claude <subcommand> --help`
 *   (commander's layout: an `Options:` and a `Commands:` section, entries indented by two
 *   spaces, wrapped descriptions indented further).
 * - **Hook events** come from the `HOOK_EVENTS` list the Agent SDK's `sdk.d.ts` declares for
 *   the same Claude Code version. `--help` does not list hooks.
 */
import {
  CLAUDE_DECLARED_COMMANDS,
  CLAUDE_DECLARED_FLAGS,
  CLAUDE_DECLARED_HOOK_EVENTS,
  type ClaudeGate
} from './contract'
import {
  diffSurfaceAgainst,
  missingDeclaredIn,
  type DeclaredUsage,
  type MissingItem as CoreMissingItem,
  type ProviderSurface,
  type SurfaceDiff as CoreSurfaceDiff
} from '../../contract/surface-core'

export { hasAdditions, hasBreak, hasCommand } from '../../contract/surface-core'

export type ClaudeSurface = ProviderSurface

export interface HelpSections {
  options: string[]
  commands: string[]
}

/** Read the option and command names out of one commander `--help` page. */
export function parseHelp(text: string): HelpSections {
  const options = new Set<string>()
  const commands = new Set<string>()
  let section: 'options' | 'commands' | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    if (/^\S/.test(line)) {
      section = /^Options:/.test(line) ? 'options' : /^Commands:/.test(line) ? 'commands' : null
      continue
    }
    // An entry starts at exactly two spaces; a wrapped description is indented further.
    const entry = /^ {2}(\S.*)$/.exec(line)
    if (!entry || !section) continue
    const head = entry[1]
    if (section === 'options') {
      // `-p, --print`, `--allowedTools, --allowed-tools <tools...>`, `--bg, --background`
      const spec = head.split(/\s{2,}/)[0]
      for (const m of spec.matchAll(/(?:^|[\s,])(--?[A-Za-z][\w-]*)/g)) options.add(m[1])
    } else {
      // `plugin|plugins`, `stop|kill <id>`, `init|new [options] <name>`
      const name = head.split(/\s/)[0]
      for (const alias of name.split('|')) {
        if (/^[a-z][\w-]*$/.test(alias)) commands.add(alias)
      }
    }
  }
  return { options: [...options].sort(), commands: [...commands].sort() }
}

/** The `HOOK_EVENTS` tuple of the Agent SDK's type declarations, or null when absent. */
export function parseHookEvents(dts: string): string[] | null {
  const m = /HOOK_EVENTS\s*:\s*readonly\s*\[([^\]]*)\]/.exec(dts)
  if (!m) return null
  const events = [...m[1].matchAll(/['"]([A-Za-z]+)['"]/g)].map((x) => x[1])
  return events.length ? [...new Set(events)].sort() : null
}

/** Build the surface from the help pages read for one version. */
export function buildSurface(input: {
  version: string
  topHelp: string
  subcommandHelp: Record<string, string>
  hookEvents?: string[] | null
  hookEventsSource?: string | null
}): ClaudeSurface {
  const top = parseHelp(input.topHelp)
  const commands: Record<string, string[]> = { '': top.commands }
  for (const [name, text] of Object.entries(input.subcommandHelp).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    commands[name] = parseHelp(text).commands
  }
  return {
    version: input.version,
    options: top.options,
    commands,
    hookEvents: input.hookEvents ?? null,
    hookEventsSource: input.hookEventsSource ?? null
  }
}

/** One declared item the surface no longer has. */
export type MissingItem = CoreMissingItem<ClaudeGate>

export type SurfaceDiff = CoreSurfaceDiff<ClaudeGate>

const DECLARED: DeclaredUsage<ClaudeGate> = {
  flags: CLAUDE_DECLARED_FLAGS,
  commands: CLAUDE_DECLARED_COMMANDS,
  hookEvents: CLAUDE_DECLARED_HOOK_EVENTS
}

/**
 * The declared items `surface` lacks. Unlisted flags are skipped (nothing can see them), and so
 * are hook events when the surface holds no hook list: absent evidence is not a removal.
 */
export function missingDeclared(
  surface: Pick<ClaudeSurface, 'options' | 'commands'> & { hookEvents?: string[] | null }
): MissingItem[] {
  return missingDeclaredIn(surface, DECLARED)
}

/** Compare a release's surface with the snapshot, against the declared usage. */
export function diffSurface(snapshot: ClaudeSurface, latest: ClaudeSurface): SurfaceDiff {
  return diffSurfaceAgainst(snapshot, latest, DECLARED)
}
