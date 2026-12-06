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

export interface ClaudeSurface {
  /** The CLI version the surface was read from. */
  version: string
  /** Every option token `--help` lists, short and long, sorted. */
  options: string[]
  /** Command names per command path: `''` is the top level. Aliases are listed too. */
  commands: Record<string, string[]>
  /** The hook events, or null when no list was read. */
  hookEvents: string[] | null
  /** Where `hookEvents` came from (package and version), or null. */
  hookEventsSource: string | null
}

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

/** Whether `surface` has the command path `path` (`plugin list` → `plugin` lists `list`). */
export function hasCommand(surface: Pick<ClaudeSurface, 'commands'>, path: string): boolean {
  const parts = path.split(' ')
  const name = parts.pop()!
  return (surface.commands[parts.join(' ')] ?? []).includes(name)
}

/** One declared item the surface no longer has. */
export interface MissingItem {
  kind: 'flag' | 'command' | 'hook'
  name: string
  usedBy: string
  gates: ClaudeGate[]
}

/**
 * The declared items `surface` lacks. Unlisted flags are skipped (nothing can see them), and so
 * are hook events when the surface holds no hook list: absent evidence is not a removal.
 */
export function missingDeclared(
  surface: Pick<ClaudeSurface, 'options' | 'commands'> & { hookEvents?: string[] | null }
): MissingItem[] {
  const out: MissingItem[] = []
  const options = new Set(surface.options)
  for (const f of CLAUDE_DECLARED_FLAGS) {
    if (f.listed === false || options.has(f.flag)) continue
    out.push({ kind: 'flag', name: f.flag, usedBy: f.usedBy, gates: f.gates ?? [] })
  }
  for (const c of CLAUDE_DECLARED_COMMANDS) {
    if (hasCommand(surface, c.command)) continue
    out.push({ kind: 'command', name: c.command, usedBy: c.usedBy, gates: c.gates ?? [] })
  }
  if (surface.hookEvents) {
    const hooks = new Set(surface.hookEvents)
    for (const h of CLAUDE_DECLARED_HOOK_EVENTS) {
      if (hooks.has(h.event)) continue
      out.push({ kind: 'hook', name: h.event, usedBy: h.usedBy, gates: h.gates ?? [] })
    }
  }
  return out
}

export interface SurfaceDiff {
  /** The snapshot's version and the version compared with it. */
  from: string
  to: string
  /** Declared usage that is gone: a `provider-break`. */
  removedDeclared: MissingItem[]
  /** New options, commands and hook events: a `provider-new-capability`. */
  added: { options: string[]; commands: string[]; hookEvents: string[] }
  /** Gone, but nothing Harnu depends on: reported in the summary only. */
  removedOther: { options: string[]; commands: string[]; hookEvents: string[] }
}

function minus(a: readonly string[], b: readonly string[]): string[] {
  const set = new Set(b)
  return a.filter((x) => !set.has(x)).sort()
}

function commandPaths(surface: ClaudeSurface): string[] {
  return Object.entries(surface.commands).flatMap(([parent, names]) =>
    names.map((n) => (parent ? `${parent} ${n}` : n))
  )
}

/** Compare a release's surface with the snapshot, against the declared usage. */
export function diffSurface(snapshot: ClaudeSurface, latest: ClaudeSurface): SurfaceDiff {
  const removedDeclared = missingDeclared(latest)
  const declared = new Set(removedDeclared.map((m) => m.name))
  // A hook list that could not be read is not a list of removals.
  const hooksBefore = latest.hookEvents ? (snapshot.hookEvents ?? []) : []
  const hooksAfter = latest.hookEvents ?? []
  const notDeclared = (xs: string[]): string[] => xs.filter((x) => !declared.has(x))
  return {
    from: snapshot.version,
    to: latest.version,
    removedDeclared,
    added: {
      options: minus(latest.options, snapshot.options),
      commands: minus(commandPaths(latest), commandPaths(snapshot)),
      hookEvents: snapshot.hookEvents ? minus(hooksAfter, snapshot.hookEvents) : []
    },
    removedOther: {
      options: notDeclared(minus(snapshot.options, latest.options)),
      commands: notDeclared(minus(commandPaths(snapshot), commandPaths(latest))),
      hookEvents: notDeclared(minus(hooksBefore, hooksAfter))
    }
  }
}

export function hasBreak(diff: SurfaceDiff): boolean {
  return diff.removedDeclared.length > 0
}

export function hasAdditions(diff: SurfaceDiff): boolean {
  const a = diff.added
  return a.options.length + a.commands.length + a.hookEvents.length > 0
}
