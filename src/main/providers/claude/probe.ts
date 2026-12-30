/**
 * The probed Claude manifest (T545 C7, ADR-0028 §9 and §10, spec §5.11 layer 1).
 *
 * The adapter's static defaults are what Claude Code is expected to do; the probe reads the
 * installed CLI's `--help` (and `plugin --help`) and turns off each capability whose declared
 * flag or subcommand (`contract/contract.ts`) the CLI no longer lists. It only ever turns things
 * off, never on.
 *
 * Cost (P12, ADR-0028 §10): one probe per installed CLI binary and version, persisted, so a boot
 * with the same CLI runs no process at all. The two help runs go through the shared spawn runner
 * (P11) and the cache file is read and written with async I/O: nothing here blocks the main
 * thread. A failed probe is not persisted and falls back to the defaults (the tolerant reader):
 * a CLI that times out once must not lose its capabilities for good.
 */
import type { CapabilityManifest } from '../../../shared/agent-adapter'
import type { ClaudeVersion } from '../../claude-cli-version'
import { compareClaudeVersions, parseClaudeVersion } from '../../claude-cli-version'
import {
  CLAUDE_DECLARED_COMMANDS,
  CLAUDE_DECLARED_FLAGS,
  CLAUDE_DECLARED_HOOK_EVENTS,
  CLAUDE_SURFACE_SUBCOMMANDS,
  type ClaudeGate
} from './contract/contract'
import { buildSurface, missingDeclared, type MissingItem } from './contract/surface'

export type ManifestDefaults = Omit<CapabilityManifest, 'cliVersion'>

export function formatClaudeVersion(v: ClaudeVersion | null): string | null {
  if (!v) return null
  return `${v.major}.${v.minor}.${v.patch}${v.prerelease ? `-${v.prerelease}` : ''}`
}

/** Whether `version` lies in `range`, inclusive. An unparseable bound reads as unbounded. */
export function withinRange(version: ClaudeVersion, range: { min: string; max: string }): boolean {
  const min = parseClaudeVersion(range.min)
  const max = parseClaudeVersion(range.max)
  if (min && compareClaudeVersions(version, min) < 0) return false
  if (max && compareClaudeVersions(version, max) > 0) return false
  return true
}

/** The capabilities the missing items gate, deduplicated, in a stable order. */
export function gatesOff(missing: readonly MissingItem[]): ClaudeGate[] {
  return [...new Set(missing.flatMap((m) => m.gates))].sort()
}

/** The defaults with every gate in `off` switched off. Returns a new object. */
export function applyGates(
  defaults: ManifestDefaults,
  off: readonly ClaudeGate[]
): ManifestDefaults {
  const m: ManifestDefaults = structuredClone(defaults)
  for (const gate of off) {
    switch (gate) {
      case 'mintsSessionId':
      case 'resume':
      case 'fork':
      case 'headless':
      case 'toolRestrictionExact':
      case 'answersApprovals':
        m[gate] = false
        break
      case 'toolRestriction':
        m.toolRestriction = 'none'
        m.toolRestrictionExact = false
        break
      case 'instructionInjection':
        m.instructionInjection = 'none'
        break
      case 'mcpRegistration':
        m.mcpRegistration = 'none'
        break
      case 'toolCallGate':
        m.toolCallGate = 'none'
        break
      case 'launch.effort':
        m.launch.effort = false
        break
      case 'launch.postures':
        m.launch.postures = []
        break
      case 'extension:companion-mod':
      case 'extension:bundled-skills':
      case 'extension:mods-audit': {
        const ext = gate.slice('extension:'.length)
        m.extensions = m.extensions.filter((e) => e !== ext)
        break
      }
    }
  }
  return m
}

/** FNV-1a over the declared usage: a contract change re-probes every machine once. */
export function contractFingerprint(): string {
  const text = JSON.stringify([
    CLAUDE_DECLARED_FLAGS.map((f) => [f.flag, f.listed ?? true, f.gates ?? []]),
    CLAUDE_DECLARED_COMMANDS.map((c) => [c.command, c.gates ?? []]),
    CLAUDE_DECLARED_HOOK_EVENTS.map((h) => [h.event, h.gates ?? []]),
    CLAUDE_SURFACE_SUBCOMMANDS
  ])
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Where the probe result is kept between boots: one small JSON document. */
export interface ProbeStore {
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

interface StoredProbe {
  key: string
  version: string
  missing: MissingItem[]
  probedAt: string
}

const STORE_KEY = 'claude'

export interface ClaudeProbeDeps {
  resolveCommand: () => Promise<string | null>
  resolveVersion: () => Promise<ClaudeVersion | null>
  /** Run the CLI and return what it printed. Goes through the spawn runner. */
  runHelp: (bin: string, args: string[]) => Promise<string>
  store: ProbeStore
  now?: () => Date
  log?: (line: string) => void
}

export interface ClaudeProber {
  probe(defaults: ManifestDefaults): Promise<CapabilityManifest>
  /** The last answer of {@link probe}, else the defaults. Runs nothing and waits on nothing. */
  now(defaults: ManifestDefaults): CapabilityManifest
  /** How many times the CLI was actually run for a probe (tests read it). */
  runs(): number
}

export function createClaudeProber(deps: ClaudeProbeDeps): ClaudeProber {
  const fingerprint = contractFingerprint()
  /** Per key: the missing items, or null for a probe that failed this boot. */
  const memo = new Map<string, Promise<MissingItem[] | null>>()
  let runs = 0
  let last: CapabilityManifest | null = null

  async function readStore(): Promise<Record<string, StoredProbe>> {
    try {
      const text = await deps.store.read()
      if (!text) return {}
      const doc = JSON.parse(text) as unknown
      return doc && typeof doc === 'object' && !Array.isArray(doc)
        ? (doc as Record<string, StoredProbe>)
        : {}
    } catch {
      return {}
    }
  }

  async function runProbe(
    bin: string,
    version: string,
    key: string
  ): Promise<MissingItem[] | null> {
    const stored = (await readStore())[STORE_KEY]
    if (stored?.key === key && Array.isArray(stored.missing)) return stored.missing

    runs++
    let surface
    try {
      const topHelp = await deps.runHelp(bin, ['--help'])
      const subcommandHelp: Record<string, string> = {}
      for (const sub of CLAUDE_SURFACE_SUBCOMMANDS) {
        subcommandHelp[sub] = await deps.runHelp(bin, [sub, '--help'])
      }
      surface = buildSurface({ version, topHelp, subcommandHelp })
    } catch {
      deps.log?.('[claude adapter] capability probe failed; using the defaults')
      return null
    }
    // A help page we cannot read is a failed probe, not a CLI that dropped every flag.
    if (surface.options.length === 0) {
      deps.log?.('[claude adapter] capability probe read no options; using the defaults')
      return null
    }
    const missing = missingDeclared(surface)
    if (missing.length) {
      deps.log?.(
        `[claude adapter] Claude Code ${version} no longer lists: ${missing.map((m) => m.name).join(', ')}`
      )
    }
    const entry: StoredProbe = {
      key,
      version,
      missing,
      probedAt: (deps.now?.() ?? new Date()).toISOString()
    }
    try {
      const all = await readStore()
      all[STORE_KEY] = entry
      await deps.store.write(JSON.stringify(all, null, 2) + '\n')
    } catch {
      // Not persisted: the next boot probes again, which is only a cost.
    }
    return missing
  }

  async function manifestOf(defaults: ManifestDefaults): Promise<CapabilityManifest> {
    const v = await deps.resolveVersion()
    const cliVersion = formatClaudeVersion(v)
    if (!v || !cliVersion) return { ...structuredClone(defaults), cliVersion: null }
    const bin = await deps.resolveCommand()
    const withinTestedRange = withinRange(v, defaults.testedRange)
    if (!bin) return { ...structuredClone(defaults), cliVersion, withinTestedRange }

    const key = `${bin}@${cliVersion}#${fingerprint}`
    let pending = memo.get(key)
    if (!pending) {
      pending = runProbe(bin, cliVersion, key)
      memo.set(key, pending)
    }
    const missing = await pending
    const base = missing ? applyGates(defaults, gatesOff(missing)) : structuredClone(defaults)
    return { ...base, cliVersion, withinTestedRange }
  }

  return {
    runs: () => runs,
    now: (defaults) => structuredClone(last ?? { ...defaults, cliVersion: null }),
    async probe(defaults) {
      last = await manifestOf(defaults)
      return structuredClone(last)
    }
  }
}
