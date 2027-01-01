/**
 * The probed Codex manifest (T545 F4, ADR-0028 §9 and §10, spec §5.11 layer 1). The same shape as
 * Antigravity's (`../antigravity/probe.ts`): the adapter's defaults, with each capability whose
 * declared flag or command (`contract/contract.ts`) the installed CLI no longer lists switched off.
 * It only ever turns things off.
 *
 * Each probe costs one async `stat` (the binary's stamp: path, size, mtime). The same stamp, in
 * memory or in the shared probe store, runs no process at all; a new stamp runs `--version` and the
 * four help pages once. The protocol schema is not generated here: that is the drift watcher's.
 *
 * A failed probe is not persisted, is tried again on the next call, and falls back to the defaults
 * marked `unchecked`.
 */
import type { CapabilityManifest } from '../../../shared/agent-adapter'
import type { MissingItem } from '../contract/surface-core'
import {
  CODEX_DECLARED_COMMANDS,
  CODEX_DECLARED_FLAGS,
  CODEX_SURFACE_SUBCOMMANDS,
  type CodexGate
} from './contract/contract'
import { buildCodexSurface, missingCodexDeclared } from './contract/surface'
import { withinCodexRange } from './version'

export type ManifestDefaults = Omit<CapabilityManifest, 'cliVersion'>

/** Where the probe result is kept between boots: one small JSON document, shared by providers. */
export interface ProbeStore {
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

const STORE_KEY = 'codex'

/** The gates the missing items switch off. */
export function codexOffGates(missing: readonly MissingItem<CodexGate>[]): CodexGate[] {
  return [...new Set(missing.flatMap((m) => m.gates))]
}

/** The defaults with every gate in `off` switched off. Returns a new object. */
export function applyCodexGates(
  defaults: ManifestDefaults,
  off: readonly CodexGate[]
): ManifestDefaults {
  const m: ManifestDefaults = structuredClone(defaults)
  for (const gate of off) {
    switch (gate) {
      case 'resume':
      case 'fork':
      case 'answersApprovals':
      case 'headless':
        m[gate] = false
        break
      case 'launch.effort':
        m.launch.effort = false
        break
      case 'launch.postures':
        m.launch.postures = []
        break
    }
  }
  return m
}

function unchecked(
  defaults: ManifestDefaults,
  why: NonNullable<CapabilityManifest['unchecked']>
): ManifestDefaults {
  return { ...structuredClone(defaults), unchecked: why }
}

/** FNV-1a over the declared usage: a contract change re-probes every machine once. */
function contractFingerprint(): string {
  const text = JSON.stringify([
    CODEX_DECLARED_FLAGS.map((f) => [f.flag, f.listed ?? true, f.gates ?? []]),
    CODEX_DECLARED_COMMANDS.map((c) => [c.command, c.gates ?? []]),
    CODEX_SURFACE_SUBCOMMANDS
  ])
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

interface StoredProbe {
  key: string
  version: string
  missing: MissingItem<CodexGate>[]
  probedAt: string
}

/** One probe's outcome: the version when it could be read, the missing items when the help could. */
interface ProbeOutcome {
  version: string | null
  missing: MissingItem<CodexGate>[] | null
}

export interface CodexProbeDeps {
  resolveCommand: () => Promise<string | null>
  /** The binary's stamp (`cli.ts#codexBinaryStamp`), or null when it cannot be read. */
  stamp: (bin: string) => Promise<string | null>
  /** `codex --version`; null when it cannot be read. */
  readVersion: (bin: string) => Promise<string | null>
  /** Run the CLI and return what it printed. Goes through the spawn runner. */
  runHelp: (bin: string, args: string[]) => Promise<string>
  store: ProbeStore
  now?: () => Date
  log?: (line: string) => void
}

export function createCodexProber(deps: CodexProbeDeps): {
  probe(defaults: ManifestDefaults): Promise<CapabilityManifest>
  /** The declared flags the last probed CLI does not list (T545 F8). Null when no probe could say. */
  unlistedFlags(): Promise<string[] | null>
} {
  const fingerprint = contractFingerprint()
  // Only the latest binary is remembered: an older stamp is never asked for again.
  let last: { key: string; outcome: Promise<ProbeOutcome> } | null = null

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

  async function runProbe(bin: string, key: string): Promise<ProbeOutcome> {
    const stored = (await readStore())[STORE_KEY]
    if (
      stored?.key === key &&
      typeof stored.version === 'string' &&
      Array.isArray(stored.missing)
    ) {
      return { version: stored.version, missing: stored.missing }
    }

    const version = await deps.readVersion(bin)
    if (!version) {
      deps.log?.('[codex adapter] could not read `codex --version`')
      return { version: null, missing: null }
    }
    let surface
    try {
      const topHelp = await deps.runHelp(bin, ['--help'])
      const subcommandHelp: Record<string, string> = {}
      for (const sub of CODEX_SURFACE_SUBCOMMANDS) {
        subcommandHelp[sub] = await deps.runHelp(bin, [sub, '--help'])
      }
      surface = buildCodexSurface({ version, topHelp, subcommandHelp })
    } catch {
      deps.log?.('[codex adapter] capability probe failed')
      return { version, missing: null }
    }
    // A help page we cannot read is a failed probe, not a CLI that dropped every flag.
    if (surface.options.length === 0) {
      deps.log?.('[codex adapter] capability probe read no options')
      return { version, missing: null }
    }
    const missing = missingCodexDeclared(surface)
    if (missing.length) {
      deps.log?.(
        `[codex adapter] Codex CLI ${version} no longer lists: ${missing.map((m) => m.name).join(', ')}`
      )
    }
    try {
      const all = await readStore()
      all[STORE_KEY] = {
        key,
        version,
        missing,
        probedAt: (deps.now?.() ?? new Date()).toISOString()
      }
      await deps.store.write(JSON.stringify(all, null, 2) + '\n')
    } catch {
      // Not persisted: the next boot probes again, which is only a cost.
    }
    return { version, missing }
  }

  return {
    async unlistedFlags() {
      const missing = (await last?.outcome)?.missing
      return missing ? missing.filter((m) => m.kind === 'flag').map((m) => m.name) : null
    },
    async probe(defaults) {
      const bin = await deps.resolveCommand()
      if (!bin) return { ...unchecked(defaults, 'not-installed'), cliVersion: null }
      const stamp = await deps.stamp(bin)
      if (!stamp) return { ...unchecked(defaults, 'not-installed'), cliVersion: null }

      const key = `${stamp}#${fingerprint}`
      if (last?.key !== key) last = { key, outcome: runProbe(bin, key) }
      const pending = last.outcome
      const { version, missing } = await pending
      if (!missing) {
        // Not kept: a probe that failed is asked again next time.
        if (last?.outcome === pending) last = null
        return {
          ...unchecked(defaults, 'probe-failed'),
          cliVersion: version,
          withinTestedRange: version ? withinCodexRange(version, defaults.testedRange) : false
        }
      }
      return {
        ...applyCodexGates(defaults, codexOffGates(missing)),
        cliVersion: version,
        withinTestedRange: withinCodexRange(version!, defaults.testedRange)
      }
    }
  }
}
