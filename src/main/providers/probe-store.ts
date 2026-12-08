/**
 * The file that keeps the adapters' capability probes between boots (T545 C7, ADR-0028 §10):
 * `<userData>/provider-manifests.json`, one entry per provider. Async I/O only (P10); a write
 * goes to a temporary file first and is renamed over the old one, so a crash never leaves half
 * a document. The path is resolved on first use, so importing this module touches nothing.
 */
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'

export interface JsonFileStore {
  read(): Promise<string | null>
  write(text: string): Promise<void>
}

export function createJsonFileStore(path: () => string): JsonFileStore {
  return {
    async read() {
      try {
        return await fs.readFile(path(), 'utf8')
      } catch {
        return null
      }
    },
    async write(text) {
      const target = path()
      await fs.mkdir(dirname(target), { recursive: true })
      const tmp = `${target}.${process.pid}.tmp`
      await fs.writeFile(tmp, text, 'utf8')
      await fs.rename(tmp, target)
    }
  }
}

/** The store the running app uses. */
export const providerProbeStore: JsonFileStore = createJsonFileStore(() =>
  join(app.getPath('userData'), 'provider-manifests.json')
)
