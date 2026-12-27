/**
 * The provider-neutral half of a contract's surface (T545 C7, generalized in D1; spec §5.11).
 *
 * A provider's surface is what a release exposes that can be read without logging in: its option
 * names, its command names per command path and, when some source lists them, its hook events. Its
 * contract declares the part Harnu depends on. This module compares the two; each provider's own
 * `contract/surface.ts` reads its help pages into a {@link ProviderSurface} and binds its declared
 * usage. Pure: no I/O, no Node import.
 */

export interface ProviderSurface {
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
  /**
   * The config-file keys the CLI documents (T545 D5), or absent / null when no list was read.
   * Optional so a provider whose help lists none keeps its snapshot as it was.
   */
  configKeys?: string[] | null
}

export interface DeclaredFlag<G extends string> {
  /** As the CLI's `--help` spells it, e.g. `--session-id` or `-p`. */
  flag: string
  /** Where Harnu passes it, for the person reading a drift issue. */
  usedBy: string
  gates?: G[]
  /**
   * False for a flag the CLI accepts but does not list in `--help`. Neither the probe nor the
   * watcher can see it, so it is declared for the record and never checked.
   */
  listed?: false
}

export interface DeclaredCommand<G extends string> {
  /** The command path, e.g. `plugin` or `plugin list`. */
  command: string
  usedBy: string
  gates?: G[]
}

export interface DeclaredHookEvent<G extends string> {
  event: string
  usedBy: string
  gates?: G[]
}

/** A config-file key Harnu edits (T545 D5: a known key of the client's config descriptor). */
export interface DeclaredConfigKey<G extends string> {
  key: string
  usedBy: string
  gates?: G[]
}

export interface DeclaredUsage<G extends string> {
  flags: readonly DeclaredFlag<G>[]
  commands: readonly DeclaredCommand<G>[]
  hookEvents: readonly DeclaredHookEvent<G>[]
  configKeys?: readonly DeclaredConfigKey<G>[]
}

/**
 * One declared item the surface no longer has. `behaviour` is an undocumented behaviour a
 * provider's drift script checks by running the CLI (Copilot's session lock), not read from help.
 */
export interface MissingItem<G extends string = string> {
  kind:
    | 'flag'
    | 'command'
    | 'hook'
    | 'config'
    | 'behaviour'
    // A method of a provider's published protocol schema (Codex, T545 F4).
    | 'client-request'
    | 'server-request'
    | 'notification'
  name: string
  usedBy: string
  gates: G[]
}

export interface SurfaceDiff<G extends string = string> {
  /** The snapshot's version and the version compared with it. */
  from: string
  to: string
  /** Declared usage that is gone: a `provider-break`. */
  removedDeclared: MissingItem<G>[]
  /** New options, commands and hook events: a `provider-new-capability`. */
  added: { options: string[]; commands: string[]; hookEvents: string[] }
  /** Gone, but nothing Harnu depends on: reported in the summary only. */
  removedOther: { options: string[]; commands: string[]; hookEvents: string[] }
}

/** Whether `surface` has the command path `path` (`plugin list` → `plugin` lists `list`). */
export function hasCommand(surface: Pick<ProviderSurface, 'commands'>, path: string): boolean {
  const parts = path.split(' ')
  const name = parts.pop()!
  return (surface.commands[parts.join(' ')] ?? []).includes(name)
}

/**
 * The declared items `surface` lacks. Unlisted flags are skipped (nothing can see them), and so
 * are hook events and config keys when the surface holds no such list: absent evidence is not a
 * removal. An empty config-key list counts as absent too: a help page that changed layout parses to
 * no keys, and that is a parser problem, not every key dropped.
 */
export function missingDeclaredIn<G extends string>(
  surface: Pick<ProviderSurface, 'options' | 'commands'> & {
    hookEvents?: string[] | null
    configKeys?: string[] | null
  },
  declared: DeclaredUsage<G>
): MissingItem<G>[] {
  const out: MissingItem<G>[] = []
  const options = new Set(surface.options)
  for (const f of declared.flags) {
    if (f.listed === false || options.has(f.flag)) continue
    out.push({ kind: 'flag', name: f.flag, usedBy: f.usedBy, gates: f.gates ?? [] })
  }
  for (const c of declared.commands) {
    if (hasCommand(surface, c.command)) continue
    out.push({ kind: 'command', name: c.command, usedBy: c.usedBy, gates: c.gates ?? [] })
  }
  if (surface.hookEvents) {
    const hooks = new Set(surface.hookEvents)
    for (const h of declared.hookEvents) {
      if (hooks.has(h.event)) continue
      out.push({ kind: 'hook', name: h.event, usedBy: h.usedBy, gates: h.gates ?? [] })
    }
  }
  if (surface.configKeys?.length) {
    const keys = new Set(surface.configKeys)
    for (const k of declared.configKeys ?? []) {
      if (keys.has(k.key)) continue
      out.push({ kind: 'config', name: k.key, usedBy: k.usedBy, gates: k.gates ?? [] })
    }
  }
  return out
}

function minus(a: readonly string[], b: readonly string[]): string[] {
  const set = new Set(b)
  return a.filter((x) => !set.has(x)).sort()
}

function commandPaths(surface: ProviderSurface): string[] {
  return Object.entries(surface.commands).flatMap(([parent, names]) =>
    names.map((n) => (parent ? `${parent} ${n}` : n))
  )
}

/** Compare a release's surface with the snapshot, against the declared usage. */
export function diffSurfaceAgainst<G extends string>(
  snapshot: ProviderSurface,
  latest: ProviderSurface,
  declared: DeclaredUsage<G>
): SurfaceDiff<G> {
  const removedDeclared = missingDeclaredIn(latest, declared)
  const declaredNames = new Set(removedDeclared.map((m) => m.name))
  // A hook list that could not be read is not a list of removals.
  const hooksBefore = latest.hookEvents ? (snapshot.hookEvents ?? []) : []
  const hooksAfter = latest.hookEvents ?? []
  const notDeclared = (xs: string[]): string[] => xs.filter((x) => !declaredNames.has(x))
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
