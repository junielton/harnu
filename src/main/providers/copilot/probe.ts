/**
 * The probed Copilot manifest (T545 D1, ADR-0028 §9 and §10, spec §5.11 layer 1). The same shape
 * as Claude's (`../claude/probe.ts`): the adapter's static defaults, with each capability whose
 * declared flag or command (`contract/contract.ts`) the installed CLI no longer lists switched off.
 * It only ever turns things off.
 *
 * Cost (P12): one probe per installed binary, version and contract, persisted under the `copilot`
 * key of the shared probe store, so a boot with the same CLI runs no process. A failed probe is
 * not persisted, is tried again on the next call, and falls back to {@link uncheckedManifest}: the
 * defaults marked `unchecked`, with no exact allowlist claimed (T545 D6). The store is read-modify-write and Claude's probe
 * shares it: if the two first probes race, one entry can be lost, which only costs a second probe
 * on the next boot.
 */
import type { CapabilityManifest } from '../../../shared/agent-adapter'
import type { MissingItem } from '../contract/surface-core'
import {
  COPILOT_DECLARED_COMMANDS,
  COPILOT_DECLARED_FLAGS,
  COPILOT_SURFACE_SUBCOMMANDS,
  type CopilotGate
} from './contract/contract'
import { buildCopilotSurface, missingCopilotDeclared } from './contract/surface'
import { withinCopilotRange } from './version'

export type ManifestDefaults = Omit<CapabilityManifest, 'cliVersion'>

/** Where the probe result is kept between boots: one small JSON document. */
export interface ProbeStore {
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

const STORE_KEY = 'copilot'

/** The defaults with every gate in `off` switched off. Returns a new object. */
export function applyCopilotGates(
  defaults: ManifestDefaults,
  off: readonly CopilotGate[]
): ManifestDefaults {
  const m: ManifestDefaults = structuredClone(defaults)
  for (const gate of off) {
    switch (gate) {
      case 'mintsSessionId':
      case 'resume':
      case 'answersApprovals':
      case 'toolRestrictionExact':
        m[gate] = false
        break
      case 'toolRestriction':
        m.toolRestriction = 'none'
        m.toolRestrictionExact = false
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
      case 'headless':
        m.headless = false
        break
      case 'receivesMessages':
        m.receivesMessages = false
        break
    }
  }
  return m
}

/**
 * The defaults when no probe succeeded (T545 D6): marked `unchecked`, and with every claim only a
 * probe can verify switched off. Today that is the exact allowlist, which a read-only Scheduler
 * worker relies on: an unverified CLI could run a tick with tools Harnu never listed.
 */
export function uncheckedManifest(
  defaults: ManifestDefaults,
  why: NonNullable<CapabilityManifest['unchecked']>
): ManifestDefaults {
  return { ...applyCopilotGates(defaults, ['toolRestrictionExact']), unchecked: why }
}

/** FNV-1a over the declared usage: a contract change re-probes every machine once. */
function contractFingerprint(): string {
  const text = JSON.stringify([
    COPILOT_DECLARED_FLAGS.map((f) => [f.flag, f.listed ?? true, f.gates ?? []]),
    COPILOT_DECLARED_COMMANDS.map((c) => [c.command, c.gates ?? []]),
    COPILOT_SURFACE_SUBCOMMANDS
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
  missing: MissingItem<CopilotGate>[]
  probedAt: string
}

export interface CopilotProbeDeps {
  resolveCommand: () => Promise<string | null>
  resolveVersion: () => Promise<string | null>
  /** Whether `bin` is still there: the path and version are cached for the process (T545 E7). */
  binaryExists?: (bin: string) => Promise<boolean>
  /** Run the CLI and return what it printed. Goes through the spawn runner. */
  runHelp: (bin: string, args: string[]) => Promise<string>
  store: ProbeStore
  now?: () => Date
  log?: (line: string) => void
}

export function createCopilotProber(deps: CopilotProbeDeps): {
  probe(defaults: ManifestDefaults): Promise<CapabilityManifest>
} {
  const fingerprint = contractFingerprint()
  const seenOnDisk = new Set<string>()
  const memo = new Map<string, Promise<MissingItem<CopilotGate>[] | null>>()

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
  ): Promise<MissingItem<CopilotGate>[] | null> {
    const stored = (await readStore())[STORE_KEY]
    if (stored?.key === key && Array.isArray(stored.missing)) return stored.missing

    let surface
    try {
      const topHelp = await deps.runHelp(bin, ['--help'])
      const subcommandHelp: Record<string, string> = {}
      for (const sub of COPILOT_SURFACE_SUBCOMMANDS) {
        subcommandHelp[sub] = await deps.runHelp(bin, [sub, '--help'])
      }
      surface = buildCopilotSurface({ version, topHelp, subcommandHelp })
    } catch {
      deps.log?.('[copilot adapter] capability probe failed; no exact allowlist is claimed')
      return null
    }
    // A help page we cannot read is a failed probe, not a CLI that dropped every flag.
    if (surface.options.length === 0) {
      deps.log?.(
        '[copilot adapter] capability probe read no options; no exact allowlist is claimed'
      )
      return null
    }
    const missing = missingCopilotDeclared(surface)
    if (missing.length) {
      deps.log?.(
        `[copilot adapter] Copilot CLI ${version} no longer lists: ${missing.map((m) => m.name).join(', ')}`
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
    return missing
  }

  return {
    async probe(defaults) {
      const cliVersion = await deps.resolveVersion()
      if (!cliVersion) return { ...uncheckedManifest(defaults, 'not-installed'), cliVersion: null }
      const withinTestedRange = withinCopilotRange(cliVersion, defaults.testedRange)
      const bin = await deps.resolveCommand()
      if (bin && deps.binaryExists) {
        // Removed means it was there and is gone: a path never seen on disk says nothing.
        if (await deps.binaryExists(bin)) seenOnDisk.add(bin)
        else if (seenOnDisk.has(bin)) {
          return { ...uncheckedManifest(defaults, 'not-installed'), cliVersion: null }
        }
      }
      if (!bin)
        return { ...uncheckedManifest(defaults, 'probe-failed'), cliVersion, withinTestedRange }

      const key = `${bin}@${cliVersion}#${fingerprint}`
      let pending = memo.get(key)
      if (!pending) {
        pending = runProbe(bin, cliVersion, key)
        memo.set(key, pending)
      }
      const missing = await pending
      if (!missing) {
        // Not kept: a probe that timed out or read nothing is asked again next time.
        if (memo.get(key) === pending) memo.delete(key)
        return { ...uncheckedManifest(defaults, 'probe-failed'), cliVersion, withinTestedRange }
      }
      const off = [...new Set(missing.flatMap((m) => m.gates))]
      return { ...applyCopilotGates(defaults, off), cliVersion, withinTestedRange }
    }
  }
}
