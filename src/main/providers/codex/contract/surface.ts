/**
 * Codex CLI's surface (T545 F4, spec §5.11): its help pages and the method names of its app-server
 * protocol schema, read into a provider surface and compared with the contract through
 * `../../contract/surface-core.ts`. Pure: no I/O, no Node import.
 *
 * The help is clap output: a column-0 `Commands:` block of `  name  description` lines, and a
 * column-0 `Options:` block whose entries start `  -x, --long` or `      --long`, each description
 * indented further. It lists no hook events, so `hookEvents` is always null.
 */
import {
  CODEX_DECLARED_CLIENT_REQUESTS,
  CODEX_DECLARED_COMMANDS,
  CODEX_DECLARED_FLAGS,
  CODEX_DECLARED_HOOK_EVENTS,
  CODEX_DECLARED_NOTIFICATIONS,
  CODEX_DECLARED_SERVER_REQUESTS,
  type CodexGate,
  type DeclaredMethod
} from './contract'
import {
  diffSurfaceAgainst,
  missingDeclaredIn,
  type DeclaredUsage,
  type MissingItem,
  type ProviderSurface,
  type SurfaceDiff
} from '../../contract/surface-core'

export interface CodexProtocolSurface {
  /** Sorted method names from ClientRequest.json. */
  clientRequests: string[]
  /** From ServerRequest.json. */
  serverRequests: string[]
  /** From ServerNotification.json. */
  notifications: string[]
}

export interface CodexSurface extends ProviderSurface {
  protocol: CodexProtocolSurface
}

const DECLARED: DeclaredUsage<CodexGate> = {
  flags: CODEX_DECLARED_FLAGS,
  commands: CODEX_DECLARED_COMMANDS,
  hookEvents: CODEX_DECLARED_HOOK_EVENTS
}

const PROTOCOL: ReadonlyArray<{
  list: keyof CodexProtocolSurface
  kind: 'client-request' | 'server-request' | 'notification'
  declared: readonly DeclaredMethod[]
}> = [
  { list: 'clientRequests', kind: 'client-request', declared: CODEX_DECLARED_CLIENT_REQUESTS },
  { list: 'serverRequests', kind: 'server-request', declared: CODEX_DECLARED_SERVER_REQUESTS },
  { list: 'notifications', kind: 'notification', declared: CODEX_DECLARED_NOTIFICATIONS }
]

/** Read the option and command names out of one `codex` help page. */
export function parseCodexHelp(text: string): { options: string[]; commands: string[] } {
  const options = new Set<string>()
  const commands = new Set<string>()
  let section: 'options' | 'commands' | null = null
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      section = /^Options:\s*$/.test(line)
        ? 'options'
        : /^Commands:\s*$/.test(line)
          ? 'commands'
          : null
      continue
    }
    if (section === 'options') {
      // An entry sits at two spaces (with a short form) or six; descriptions sit at ten.
      const entry = /^(?: {2}| {6})(-[^ ].*)$/.exec(line)
      if (!entry) continue
      for (const token of entry[1].split(/[ ,]+/)) {
        if (!token.startsWith('-')) break
        options.add(token)
      }
    } else if (section === 'commands') {
      const name = /^ {2}([a-z][\w-]*)(?:\s|$)/.exec(line)?.[1]
      if (name && name !== 'help') commands.add(name)
    }
  }
  return { options: [...options].sort(), commands: [...commands].sort() }
}

/**
 * The method names of one schema file: `{ oneOf: [{ properties: { method: { enum: [name] } } }] }`.
 * A file or a branch that names none is an error, so a changed layout never reads as "no methods".
 */
export function methodsFromSchema(schema: unknown, file: string): string[] {
  const branches = (schema as { oneOf?: unknown } | null)?.oneOf
  if (!Array.isArray(branches) || branches.length === 0) {
    throw new Error(`${file}: names no method`)
  }
  const names = branches.map((branch, i) => {
    const name = (branch as { properties?: { method?: { enum?: unknown[] } } } | null)?.properties
      ?.method?.enum?.[0]
    if (typeof name !== 'string') throw new Error(`${file}: oneOf[${i}] names no method`)
    return name
  })
  return [...new Set(names)].sort()
}

/**
 * Build the surface from what was read for one version. Without `schema` (the runtime probe reads
 * help only) the protocol lists are empty, which means "not read", never "removed".
 */
export function buildCodexSurface(input: {
  version: string
  topHelp: string
  subcommandHelp: Record<string, string>
  schema?: { clientRequests: unknown; serverRequests: unknown; notifications: unknown }
}): CodexSurface {
  const top = parseCodexHelp(input.topHelp)
  const options = new Set(top.options)
  const commands: Record<string, string[]> = { '': top.commands }
  for (const [name, text] of Object.entries(input.subcommandHelp).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    const page = parseCodexHelp(text)
    for (const option of page.options) options.add(option)
    if (page.commands.length) commands[name] = page.commands
  }
  const { schema } = input
  return {
    version: input.version,
    options: [...options].sort(),
    commands,
    hookEvents: null,
    hookEventsSource: null,
    configKeys: null,
    protocol: schema
      ? {
          clientRequests: methodsFromSchema(schema.clientRequests, 'ClientRequest.json'),
          serverRequests: methodsFromSchema(schema.serverRequests, 'ServerRequest.json'),
          notifications: methodsFromSchema(schema.notifications, 'ServerNotification.json')
        }
      : { clientRequests: [], serverRequests: [], notifications: [] }
  }
}

/** The declared items `surface` lacks. A protocol list that was not read is not compared. */
export function missingCodexDeclared(
  surface: Pick<CodexSurface, 'options' | 'commands' | 'protocol'>
): MissingItem<CodexGate>[] {
  const out = missingDeclaredIn(surface, DECLARED)
  for (const { list, kind, declared } of PROTOCOL) {
    const names = new Set(surface.protocol[list])
    if (names.size === 0) continue
    for (const d of declared) {
      if (names.has(d.method)) continue
      out.push({ kind, name: d.method, usedBy: d.usedBy, gates: d.gates ?? [] })
    }
  }
  return out
}

/**
 * Compare a release's surface with the snapshot, against the declared usage. A method added to or
 * removed from a protocol list is reported with the commands, named by its kind, so the shared
 * drift reporter words it like any other change.
 */
export function diffCodexSurface(
  snapshot: CodexSurface,
  latest: CodexSurface
): SurfaceDiff<CodexGate> {
  const diff = diffSurfaceAgainst(snapshot, latest, DECLARED)
  const removedDeclared = missingCodexDeclared(latest)
  const declaredGone = new Set(removedDeclared.map((m) => `${m.kind} ${m.name}`))
  const added: string[] = []
  const removed: string[] = []
  for (const { list, kind } of PROTOCOL) {
    const before = new Set(snapshot.protocol[list])
    const after = new Set(latest.protocol[list])
    if (after.size === 0) continue
    added.push(...latest.protocol[list].filter((m) => !before.has(m)).map((m) => `${kind} ${m}`))
    removed.push(
      ...snapshot.protocol[list]
        .filter((m) => !after.has(m) && !declaredGone.has(`${kind} ${m}`))
        .map((m) => `${kind} ${m}`)
    )
  }
  return {
    ...diff,
    removedDeclared,
    added: { ...diff.added, commands: [...diff.added.commands, ...added] },
    removedOther: { ...diff.removedOther, commands: [...diff.removedOther.commands, ...removed] }
  }
}
