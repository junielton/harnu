/**
 * The conversations whose settings Codex has before their first turn, because Harnu had it save them
 * (T545 F8). Codex keeps the sandbox, the approval policy, the model and the effort of a conversation
 * from its first turn on. What `thread/start` was given before that is gone when the conversation is
 * opened again, and `config.toml` counts in its place, which can let a read-only session do anything.
 *
 * Codex does not say whether it has them. A conversation that has no turn and is not in this list is
 * one nobody can say that of, and Harnu opens it read-only. Ids only, in one file of Harnu's data
 * folder; one that was not written, or fell off the end, is only opened with less.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWriteFile } from '../../mcp/atomic-write'

/** The oldest go first. One that has a turn needs its place no more, and most have one soon. */
const CAP = 1000

export interface SavedSettings {
  has(threadId: string): Promise<boolean>
  /** Never rejects: a list that cannot be written still counts while Harnu runs. */
  add(threadId: string): Promise<void>
}

export function createSavedSettings(dataDir: string): SavedSettings {
  const file = join(dataDir, 'codex', 'saved-settings.json')
  let ids: Promise<Set<string>> | undefined
  let writing: Promise<void> = Promise.resolve()

  const load = (): Promise<Set<string>> =>
    (ids ??= readFile(file, 'utf8').then(
      (text) => {
        try {
          const list: unknown = JSON.parse(text)
          return new Set(Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [])
        } catch {
          return new Set<string>()
        }
      },
      () => new Set<string>()
    ))

  return {
    has: async (threadId) => (await load()).has(threadId),
    async add(threadId) {
      const known = await load()
      known.delete(threadId)
      known.add(threadId)
      for (const id of known) {
        if (known.size <= CAP) break
        known.delete(id)
      }
      writing = writing.then(() =>
        atomicWriteFile(file, JSON.stringify([...known]), 0o600).catch(() => {})
      )
      await writing
    }
  }
}
