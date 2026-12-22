/**
 * T545 E6: hook bodies Harnu cannot read. Each one is a counted log line, never with the body. The
 * first of an `agy` version whose folder is known raises one Activity notice, remembered across
 * restarts in `<scriptDir>/noticed-versions.json`.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AdapterContext } from '../../../shared/agent-adapter'

export const NOTICED_VERSIONS_FILE = 'noticed-versions.json'
export const NOTICED_VERSIONS_CAP = 20

export interface UnreadableHook {
  event: string
  /** The first field that failed the pinned shape. */
  field: string
  version: string | null
  /** Where the notice belongs; null when no folder is known. */
  folderPath: string | null
  /** The row the body named, when Harnu launched it. */
  sessionId?: string
}

export interface UnreadableNotice {
  note(hook: UnreadableHook, host: AdapterContext | null): void
  /** Resolves once every notice taken so far is posted and written. */
  settle(): Promise<void>
}

/** `dir`: where the noticed versions are kept; absent, they last as long as the process. */
export function createUnreadableNotice(deps: {
  dir?: string
  log: (line: string) => void
}): UnreadableNotice {
  const file = deps.dir === undefined ? null : join(deps.dir, NOTICED_VERSIONS_FILE)
  /** Versions taken in this process: marked at once, so a burst posts one notice. */
  const taken = new Set<string>()
  let count = 0
  let known: Promise<string[]> | null = null
  let chain: Promise<void> = Promise.resolve()

  async function read(): Promise<string[]> {
    if (!file) return []
    try {
      const doc = JSON.parse(await readFile(file, 'utf8')) as { versions?: unknown }
      return Array.isArray(doc.versions)
        ? doc.versions.filter((v): v is string => typeof v === 'string')
        : []
    } catch {
      return []
    }
  }

  async function write(versions: string[]): Promise<void> {
    known = Promise.resolve(versions)
    if (!file) return
    const tmp = `${file}.${process.pid}.tmp`
    await mkdir(deps.dir!, { recursive: true })
    await writeFile(tmp, JSON.stringify({ versions }) + '\n', { mode: 0o600 })
    await rename(tmp, file)
  }

  return {
    note(hook, host) {
      const { event, field, version, folderPath, sessionId } = hook
      count += 1
      deps.log(
        `[antigravity] unreadable ${event} hook from ${version ?? 'an unknown version'} (${count} so far): ${field}`
      )
      // Not marked without a version, a folder or a host: a later body tries again.
      if (!version || !folderPath || !host?.notice || taken.has(version)) return
      taken.add(version)
      chain = chain
        .then(async () => {
          const versions = await (known ??= read())
          if (versions.includes(version)) return
          host.notice!({
            folderPath,
            title: `Antigravity CLI ${version} sent a hook Harnu does not recognize`,
            description: 'Approvals for it are back in the client until Harnu is updated.',
            kind: 'warning',
            ...(sessionId !== undefined ? { sessionId } : {}),
            titleKey: 'clients.notice.unreadableHookTitle',
            descriptionKey: 'clients.notice.unreadableHookDescription',
            params: { client: 'Antigravity CLI', version }
          })
          await write([...versions, version].slice(-NOTICED_VERSIONS_CAP))
        })
        .catch((err: unknown) => {
          deps.log(
            `[antigravity] the unreadable-hook notice failed: ${err instanceof Error ? err.message : String(err)}`
          )
        })
    },
    settle: () => chain
  }
}
