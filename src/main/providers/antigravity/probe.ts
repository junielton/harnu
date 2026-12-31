/**
 * The probed Antigravity manifest and its version watch (T545 E2, ADR-0028 §9 and §10, spec §5.11
 * layer 1, plan "Release cadence" item 1). The same shape as Copilot's (`../copilot/probe.ts`): the
 * adapter's defaults, with each capability whose declared flag or command (`contract/contract.ts`)
 * the installed CLI no longer lists switched off. It only ever turns things off.
 *
 * What differs: `agy` replaces its own binary in place in the background (E0, P-13), so the version
 * is never cached for the process. Each probe costs one async `stat` (the binary's stamp: path,
 * size, mtime). The same stamp, in memory or in the shared probe store, runs no process at all; a
 * new stamp runs `agy --version` and `agy --help` once (P12). E3 calls `probe()` at each launch.
 *
 * A failed probe is not persisted, is tried again on the next call, and falls back to the defaults
 * marked `unchecked`.
 */
import type { CapabilityManifest } from '../../../shared/agent-adapter'
import type { MissingItem } from '../contract/surface-core'
import {
  ANTIGRAVITY_DECLARED_COMMANDS,
  ANTIGRAVITY_DECLARED_FLAGS,
  ANTIGRAVITY_PROBE_SUBCOMMANDS,
  type AntigravityGate
} from './contract/contract'
import { buildAntigravitySurface, missingAntigravityDeclared } from './contract/surface'
import { ANTIGRAVITY_POSTURE_FLAG } from './launch-args'
import { withinAntigravityRange } from './version'

export type ManifestDefaults = Omit<CapabilityManifest, 'cliVersion'>

/** Where the probe result is kept between boots: one small JSON document, shared by providers. */
export interface ProbeStore {
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

const STORE_KEY = 'antigravity'

/** The defaults with every gate in `off` switched off. Returns a new object. */
export function applyAntigravityGates(
  defaults: ManifestDefaults,
  off: readonly AntigravityGate[]
): ManifestDefaults {
  const m: ManifestDefaults = structuredClone(defaults)
  for (const gate of off) {
    switch (gate) {
      case 'resume':
      case 'answersApprovals':
        m[gate] = false
        break
      case 'toolCallGate':
        m.toolCallGate = 'none'
        break
      case 'instructionInjection':
        m.instructionInjection = 'none'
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
    ANTIGRAVITY_DECLARED_FLAGS.map((f) => [f.flag, f.listed ?? true, f.gates ?? []]),
    ANTIGRAVITY_DECLARED_COMMANDS.map((c) => [c.command, c.gates ?? []]),
    ANTIGRAVITY_PROBE_SUBCOMMANDS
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
  missing: MissingItem<AntigravityGate>[]
  probedAt: string
}

/** One probe's outcome: the version when it could be read, the missing items when the help could. */
interface ProbeOutcome {
  version: string | null
  missing: MissingItem<AntigravityGate>[] | null
}

export interface AntigravityProbeDeps {
  resolveCommand: () => Promise<string | null>
  /** The binary's stamp (`cli.ts#agyBinaryStamp`), or null when it cannot be read. */
  stamp: (bin: string) => Promise<string | null>
  /** `agy --version`, through the spawn runner; null when it cannot be read. */
  readVersion: (bin: string) => Promise<string | null>
  /** Run the CLI and return what it printed. Goes through the spawn runner. */
  runHelp: (bin: string, args: string[]) => Promise<string>
  store: ProbeStore
  now?: () => Date
  log?: (line: string) => void
}

/** A manifest with the names of the declared items the installed help lacks; null: probe failed. */
export interface DetailedProbe {
  manifest: CapabilityManifest
  missing: readonly string[] | null
}

export interface AntigravityProber {
  probe(defaults: ManifestDefaults): Promise<CapabilityManifest>
  probeDetailed(defaults: ManifestDefaults): Promise<DetailedProbe>
}

export function createAntigravityProber(deps: AntigravityProbeDeps): AntigravityProber {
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
      deps.log?.('[antigravity adapter] could not read `agy --version`')
      return { version: null, missing: null }
    }
    let surface
    try {
      const topHelp = await deps.runHelp(bin, ['--help'])
      const subcommandHelp: Record<string, string> = {}
      for (const sub of ANTIGRAVITY_PROBE_SUBCOMMANDS) {
        subcommandHelp[sub] = await deps.runHelp(bin, [...sub.split(' '), '--help'])
      }
      surface = buildAntigravitySurface({ version, topHelp, subcommandHelp })
    } catch {
      deps.log?.('[antigravity adapter] capability probe failed')
      return { version, missing: null }
    }
    // A help page we cannot read is a failed probe, not a CLI that dropped every flag.
    if (surface.options.length === 0) {
      deps.log?.('[antigravity adapter] capability probe read no options')
      return { version, missing: null }
    }
    const missing = missingAntigravityDeclared(surface)
    if (missing.length) {
      deps.log?.(
        `[antigravity adapter] Antigravity CLI ${version} does not list: ${missing.map((m) => m.name).join(', ')}`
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

  async function probeDetailed(defaults: ManifestDefaults): Promise<DetailedProbe> {
    const absent = {
      manifest: { ...unchecked(defaults, 'not-installed'), cliVersion: null },
      missing: null
    }
    const bin = await deps.resolveCommand()
    if (!bin) return absent
    const stamp = await deps.stamp(bin)
    if (!stamp) return absent

    const key = `${stamp}#${fingerprint}`
    if (last?.key !== key) last = { key, outcome: runProbe(bin, key) }
    const pending = last.outcome
    const { version, missing } = await pending
    if (!missing) {
      // Not kept: a probe that failed is asked again next time.
      if (last?.outcome === pending) last = null
      return {
        manifest: {
          ...unchecked(defaults, 'probe-failed'),
          cliVersion: version,
          withinTestedRange: version ? withinAntigravityRange(version, defaults.testedRange) : false
        },
        missing: null
      }
    }
    const off = [...new Set(missing.flatMap((m) => m.gates))]
    const gated = applyAntigravityGates(defaults, off)
    // T545 E7: a posture goes with its own flag (Ask is `--settings`, which gates nothing else).
    const gone = new Set(missing.map((m) => m.name))
    gated.launch.postures = gated.launch.postures.filter(
      (p) => !gone.has(ANTIGRAVITY_POSTURE_FLAG[p] ?? '')
    )
    return {
      manifest: {
        ...gated,
        cliVersion: version,
        withinTestedRange: withinAntigravityRange(version!, defaults.testedRange)
      },
      missing: missing.map((m) => m.name)
    }
  }

  return {
    probeDetailed,
    async probe(defaults) {
      return (await probeDetailed(defaults)).manifest
    }
  }
}
