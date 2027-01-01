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
 * One file in Harnu's data folder. A conversation that was not written, or fell off the end, is opened
 * as Codex has it, or read-only when it has no turn.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../../mcp/atomic-write'

/** The oldest go first; one that is opened again is the newest. */
const CAP = 2000

/** A `workspaceWrite` policy as Codex's answers have it. Null: nobody chose what the session may do. */
export type SandboxToKeep = { type: 'workspaceWrite'; [field: string]: unknown } | null

export interface SavedSettings {
  /** Undefined for a conversation Harnu knows nothing of. */
  of(threadId: string): Promise<SandboxToKeep | undefined>
  /** Never rejects: what cannot be written still counts while Harnu runs. */
  add(threadId: string, sandbox: SandboxToKeep): Promise<void>
}

const isPolicy = (v: unknown): v is NonNullable<SandboxToKeep> =>
  (v as { type?: unknown } | null)?.type === 'workspaceWrite'

/** The sandbox to keep for a session whose posture was chosen, from what Codex says it has. */
export const sandboxToKeep = (answer: { sandbox?: unknown }): SandboxToKeep =>
  isPolicy(answer.sandbox) ? answer.sandbox : { type: 'workspaceWrite' }

export function createSavedSettings(
  dataDir: string,
  warn: (line: string) => void = () => {}
): SavedSettings {
  const file = join(dataDir, 'codex', 'saved-settings.json')
  let loaded: Promise<Map<string, SandboxToKeep>> | undefined
  let writing: Promise<void> = Promise.resolve()

  const load = (): Promise<Map<string, SandboxToKeep>> =>
    (loaded ??= readFile(file, 'utf8')
      .then((text) => {
        const all = Object.entries((JSON.parse(text) ?? {}) as Record<string, unknown>)
        return new Map(all.map(([id, v]) => [id, isPolicy(v) ? v : null]))
      })
      .catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') {
          warn(
            '[codex] could not read what earlier sessions may do; one without a message opens Read only'
          )
        }
        return new Map<string, SandboxToKeep>()
      }))

  return {
    of: async (threadId) => (await load()).get(threadId),
    async add(threadId, sandbox) {
      const known = await load()
      known.delete(threadId)
      known.set(threadId, sandbox)
      for (const id of known.keys()) {
        if (known.size <= CAP) break
        known.delete(id)
      }
      writing = writing.then(() =>
        atomicWriteFile(file, JSON.stringify(Object.fromEntries(known)), 0o600).catch(() => {})
      )
      await writing
    }
  }
}
