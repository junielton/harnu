/**
 * Copilot CLI's surface (T545 D1, spec §5.11): its help pages read into a provider surface and
 * compared with the contract through `../../contract/surface-core.ts`. Pure: no I/O, no Node import.
 *
 * Copilot prints clap-shaped help: column-0 section headers (`Commands:`, `Options:`,
 * `Help Topics:`, `Examples:`), commands indented two spaces, option entries indented two or six
 * spaces (`  -C <directory>`, `      --acp`, `  -h, --help`), descriptions indented ten. Help topics
 * are not commands and are not read. It lists no hook events, so `hookEvents` is always null.
 */
import {
  COPILOT_DECLARED_COMMANDS,
  COPILOT_DECLARED_CONFIG_KEYS,
  COPILOT_DECLARED_FLAGS,
  COPILOT_DECLARED_HOOK_EVENTS,
  type CopilotGate
} from './contract'
import {
  diffSurfaceAgainst,
  missingDeclaredIn,
  type DeclaredUsage,
  type MissingItem,
  type ProviderSurface,
  type SurfaceDiff
} from '../../contract/surface-core'

export type CopilotSurface = ProviderSurface

const DECLARED: DeclaredUsage<CopilotGate> = {
  flags: COPILOT_DECLARED_FLAGS,
  commands: COPILOT_DECLARED_COMMANDS,
  hookEvents: COPILOT_DECLARED_HOOK_EVENTS,
  configKeys: COPILOT_DECLARED_CONFIG_KEYS
}

/** Read the option and command names out of one Copilot `--help` page. */
export function parseCopilotHelp(text: string): { options: string[]; commands: string[] } {
  const options = new Set<string>()
  const commands = new Set<string>()
  let section: 'options' | 'commands' | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    if (/^\S/.test(line)) {
      section = /^Options:/.test(line) ? 'options' : /^Commands:/.test(line) ? 'commands' : null
      continue
    }
    if (!section) continue
    const indent = /^ */.exec(line)![0].length
    const head = line.trim()
    if (section === 'options') {
      // An entry starts with a dash at two to six spaces; a description is indented further.
      if (indent > 6 || !head.startsWith('-')) continue
      const spec = head.split(/\s{2,}/)[0]
      for (const m of spec.matchAll(/(?:^|[\s,])(--?[A-Za-z][\w-]*)(?=$|[\s,<[=])/g))
        options.add(m[1])
    } else {
      if (indent !== 2) continue
      const name = head.split(/\s/)[0]
      if (/^[a-z][\w-]*$/.test(name)) commands.add(name)
    }
  }
  return { options: [...options].sort(), commands: [...commands].sort() }
}

/**
 * The config keys `copilot help config` documents (T545 D5): each entry starts at two spaces with
 * the key in backticks and a colon (`  \`theme\`: color palette …`). Nested keys are spelled with
 * dots (`subagents.maxConcurrency`); values and bullets are indented further and are not read.
 */
export function parseCopilotConfigHelp(text: string): string[] {
  const keys = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^ {2}`([A-Za-z][\w.]*)`:/.exec(line)
    if (m) keys.add(m[1])
  }
  return [...keys].sort()
}

/** Build the surface from the help pages read for one version. */
export function buildCopilotSurface(input: {
  version: string
  topHelp: string
  subcommandHelp: Record<string, string>
  /** `copilot help config`; absent when it was not read (the startup probe skips it). */
  configHelp?: string
}): CopilotSurface {
  const top = parseCopilotHelp(input.topHelp)
  const commands: Record<string, string[]> = { '': top.commands }
  for (const [name, text] of Object.entries(input.subcommandHelp).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    commands[name] = parseCopilotHelp(text).commands
  }
  return {
    version: input.version,
    options: top.options,
    commands,
    hookEvents: null,
    hookEventsSource: null,
    ...(input.configHelp !== undefined
      ? { configKeys: parseCopilotConfigHelp(input.configHelp) }
      : {})
  }
}

/** The declared items `surface` lacks (hook events are never compared: Copilot lists none). */
export function missingCopilotDeclared(
  surface: Pick<CopilotSurface, 'options' | 'commands' | 'configKeys'>
): MissingItem<CopilotGate>[] {
  return missingDeclaredIn(surface, DECLARED)
}

/** Compare a release's surface with the snapshot, against the declared usage. */
export function diffCopilotSurface(
  snapshot: CopilotSurface,
  latest: CopilotSurface
): SurfaceDiff<CopilotGate> {
  return diffSurfaceAgainst(snapshot, latest, DECLARED)
}
