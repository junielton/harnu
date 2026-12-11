/**
 * Helpers for a client's config tab (issue #16; T545 D5). The catalog of known keys is no longer
 * here: each client declares it in its config descriptor (`ClientInfo.settings.config`, spec §5.13),
 * Claude's in `src/main/providers/claude/config-descriptor.ts`. Everything a descriptor does not
 * list still survives on disk (writes touch only changed keys) and shows read-only in the raw block.
 */
import type { ConfigDescriptor } from '../../../shared/client-settings'

/** Top-level keys the catalog or Harnu itself owns — excluded from the raw/unknown
 *  block. Harnu-owned keys are managed by their installers (rendered read-only,
 *  never editable here); the rest are covered by catalog controls.
 *
 *  Only **whole-object coverage** excludes a key: a top-level catalog entry
 *  (e.g. `model`, `tui`) means the control fully represents that key. A *nested*
 *  entry (e.g. `permissions.defaultMode`) covers ONE field of an object that may
 *  hold other on-disk keys (`permissions.allow`/`deny`/`ask`) the catalog has no
 *  control for — so its top-level key is NOT excluded, and the whole object still
 *  surfaces read-only in the Advanced block. Otherwise those sibling keys would
 *  be invisible in the UI ("lost setting"), which the drift safety valve (spec
 *  §11) exists to prevent. */
export function knownTopLevelKeys(d: ConfigDescriptor): Set<string> {
  const keys = new Set<string>(d.ownedKeys)
  for (const def of d.known) {
    if (!def.path.includes('.')) keys.add(def.path)
  }
  return keys
}

/** Every full dot-path the catalog renders a control for. Used to decide whether
 *  an on-disk object is *fully* covered by controls (and can be hidden from the
 *  raw block) or still holds uncovered sub-keys that must surface read-only. */
export function catalogPaths(d: ConfigDescriptor): Set<string> {
  return new Set(d.known.map((k) => k.path))
}

/** Read a dot-path value out of a settings object (undefined if absent). */
export function getAtPath(obj: Record<string, unknown>, dotPath: string): unknown {
  const keys = dotPath.split('.')
  let node: unknown = obj
  for (const k of keys) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return undefined
    node = (node as Record<string, unknown>)[k]
  }
  return node
}
