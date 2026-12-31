/**
 * T545 E6: hook bodies Harnu cannot read. Each one is a counted log line, never with the body. The
 * first of an `agy` version whose folder is known raises one Activity notice, whatever the event, so
 * its wording claims only what is true of every one. A shown notice for a named version is remembered
 * across restarts in `<scriptDir>/noticed-versions.json`; one that could name no version lasts as
 * long as the process.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AdapterContext, AdapterNotice } from '../../../shared/agent-adapter'

export const NOTICED_VERSIONS_FILE = 'noticed-versions.json'
export const NOTICED_VERSIONS_CAP = 20

export interface UnreadableHook {
  event: string
  /** The `agy` the sending session runs; null when Harnu does not know it. */
  version: string | null
  /** The first field that failed the pinned shape. */
  field: string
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

/** Resolves only when the host did not refuse the notice. */
async function deliver(host: AdapterContext, notice: AdapterNotice): Promise<void> {
  const answer = (await host.notice!(notice)) as { ok?: unknown; error?: unknown } | undefined
  if (answer?.ok === false) throw new Error(String(answer.error ?? 'refused'))
}

/** `dir`: where the noticed versions are kept; absent, they last as long as the process. */
export function createUnreadableNotice(deps: {
  dir?: string
  /** The newest `agy` Harnu was tested with. */
  tested: string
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
      // Not marked without a folder or a host: a later body tries again.
      const key = version ?? ''
      if (!folderPath || !host?.notice || taken.has(key)) return
      taken.add(key)
      chain = chain
        .then(async () => {
          const versions = version ? await (known ??= read()) : []
          if (version && versions.includes(version)) return
          const client = 'Antigravity CLI'
          try {
            await deliver(host, {
              folderPath,
              title: `Harnu could not read a hook from ${client}${version ? ` ${version}` : ', version unknown'}`,
              description: `Harnu was tested up to ${deps.tested}. Any tool call Harnu cannot read is asked in ${client} itself.`,
              kind: 'warning',
              ...(sessionId !== undefined ? { sessionId } : {}),
              titleKey: version
                ? 'clients.notice.unreadableHookTitle'
                : 'clients.notice.unreadableHookTitleUnknown',
              descriptionKey: 'clients.notice.unreadableHookDescription',
              params: { client, ...(version ? { version } : {}), tested: deps.tested }
            })
          } catch (err) {
            // Not shown (no window, or refused): a later body tries again.
            taken.delete(key)
            throw err
          }
          if (version) await write([...versions, version].slice(-NOTICED_VERSIONS_CAP))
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
