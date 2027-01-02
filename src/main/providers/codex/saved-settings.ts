/**
 * What Harnu knows of what its Codex conversations may do, for when they are opened again (T545 F8).
 * Codex loses it in two ways, and then `config.toml` counts, which can allow everything:
 *
 *  - It keeps the settings of a conversation from its first turn on. Harnu has it save them before that
 *    and notes the id here. One that has no turn and is not here is one nobody can say that of, and
 *    Harnu opens it read-only.
 *  - It never uses a saved `workspace-write` again, with or without a turn. So the sandbox to give back
 *    is noted here too, for a session whose posture was chosen.
 *
 * A session held to a permission profile that hides files (BUG-55) has the profile noted instead: Codex
 * keeps its name, and not what Harnu took from it.
 *
 * One file in Harnu's data folder. A conversation that was not written is opened as Codex has it, or
 * read-only when it has no turn. While the file cannot be read, nobody can say what the others were started
 * with: Harnu opens them read-only and leaves the file as it is. Only a missing file is an empty one.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../../mcp/atomic-write'
import type { HeldProfile } from './read-limit'

/**
 * Of those with no limit to give back, the oldest go first; one that is opened again is the newest. A limit
 * is never dropped: without its note the conversation would come back with more than it had.
 */
const CAP = 2000

/** A `workspaceWrite` policy as Codex's answers have it. Null: nobody chose what the session may do. */
export type SandboxToKeep = { type: 'workspaceWrite'; [field: string]: unknown } | null

/** What is noted of a conversation. */
export type Noted = SandboxToKeep | HeldProfile

export interface SavedSettings {
  /**
   * Undefined for a conversation Harnu knows nothing of, and for one without a turn (`blank`) whose settings
   * Codex did not save. `unreadable`: its note may be in a file that cannot be read.
   */
  of(threadId: string, about?: { blank: boolean }): Promise<Noted | undefined | 'unreadable'>
  /**
   * Never rejects: what cannot be written still counts while Harnu runs, and is tried again with the next
   * one. False when it would be forgotten after that. `unsaved`: Codex did not save the settings, so the
   * note is for when there is a turn.
   */
  add(threadId: string, noted: Noted, how?: { unsaved: boolean }): Promise<boolean>
}

const isPolicy = (v: unknown): v is NonNullable<SandboxToKeep> =>
  (v as { type?: unknown } | null)?.type === 'workspaceWrite'

export const isHeldProfile = (v: unknown): v is HeldProfile => {
  const { type, profile, writes } = (v ?? {}) as Partial<Record<keyof HeldProfile, unknown>>
  return (
    type === 'profile' &&
    (profile === undefined || typeof profile === 'string') &&
    ['none', 'folder', 'ask'].includes(writes as string)
  )
}

/**
 * The sandbox to keep for a session whose posture was chosen, from what Codex says it has. `full`: it had
 * full access, so a note with the type alone is of a read-only one.
 */
export const sandboxToKeep = ({ sandbox }: { sandbox?: unknown }): NonNullable<SandboxToKeep> =>
  isPolicy(sandbox)
    ? sandbox
    : {
        type: 'workspaceWrite',
        ...((sandbox as { type?: unknown } | null | undefined)?.type === 'dangerFullAccess'
          ? { full: true }
          : {})
      }

/** The same as Codex takes it. */
export const policyOf = ({ full: _, ...policy }: NonNullable<SandboxToKeep>): object => policy

export function createSavedSettings(
  dataDir: string,
  warn: (line: string) => void = () => {}
): SavedSettings {
  const file = join(dataDir, 'codex', 'saved-settings.json')
  let known: Map<string, Noted> | undefined
  /** Noted while the file could not be read. */
  const meanwhile = new Map<string, Noted>()
  let loading: Promise<void> | undefined
  let told = false
  let writing: Promise<unknown> = Promise.resolve()
  /** Whether the file has all that is known. */
  let whole = true

  async function read(): Promise<void> {
    try {
      const text = await readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') return '{}'
        throw err
      })
      const all: unknown = JSON.parse(text)
      if (typeof all !== 'object' || all === null || Array.isArray(all)) throw new Error('no table')
      const noted = Object.entries(all).map(
        ([id, v]) => [id, isPolicy(v) || isHeldProfile(v) ? v : null] as const
      )
      known = new Map([...noted, ...meanwhile])
      if (meanwhile.size > 0) void write(known)
    } catch {
      // What was wrong can quote the file.
      if (!told) {
        warn(
          `[codex] could not read what earlier sessions may do, so they open Read only until ${file} can be read`
        )
      }
      told = true
    }
  }

  /** Undefined while the file cannot be read, which the next one tries again. */
  async function load(): Promise<Map<string, Noted> | undefined> {
    if (!known) await (loading ??= read().finally(() => (loading = undefined)))
    return known
  }

  function write(all: Map<string, Noted>): Promise<boolean> {
    const written = writing.then(() =>
      atomicWriteFile(file, JSON.stringify(Object.fromEntries(all)), 0o600).then(
        () => (whole = true),
        () => {
          warn(`[codex] could not write down what a session may do in ${file}`)
          return (whole = false)
        }
      )
    )
    writing = written
    return written
  }

  return {
    async of(threadId, { blank } = { blank: false }) {
      const all = await load()
      if (!all && !meanwhile.has(threadId)) return 'unreadable'
      const found = (all ?? meanwhile).get(threadId)
      if (!found) return found
      const { unsaved, ...noted } = found as NonNullable<Noted> & { unsaved?: unknown }
      return blank && unsaved === true ? undefined : (noted as Noted)
    },
    async add(threadId, as, { unsaved } = { unsaved: false }) {
      const noted = as && unsaved ? { ...as, unsaved } : as
      const all = await load()
      if (!all) {
        // Until the file can be read, this one opens Read only after a restart, like all in it.
        meanwhile.set(threadId, noted)
        return true
      }
      const there = whole && JSON.stringify(all.get(threadId)) === JSON.stringify(noted)
      all.delete(threadId)
      all.set(threadId, noted)
      let more = [...all.values()].filter((n) => n === null).length - CAP
      for (const [id, n] of all) {
        if (more <= 0) break
        if (n === null) more -= Number(all.delete(id))
      }
      return (await write(all)) || there
    }
  }
}
