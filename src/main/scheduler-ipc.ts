/**
 * Automations phase 2, S-5: the electron shell of the old-watchdog review.
 *
 * Wires `your-move/source-watchdogs.ts` to the real Scheduler (its stored workers, its run history
 * and its own delete), the Your move store and prefs, and each folder's missions. Serves the
 * review dialog: `scheduler:watchdogs:rows`, `scheduler:watchdogs:keep`,
 * `scheduler:watchdogs:remove`. Every decision lives in the pure module.
 */

import { app, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { atomicWriteFile } from './mcp/atomic-write'
import { listMissionRecords } from './missions/record-store'
import { missionRoot } from './missions/store'
import { deleteWorkerForAgent, whenSchedulerLoaded } from './scheduler-shell'
import { loadRuns, loadWorkers } from './scheduler-store'
import { effectiveMode, readYourMovePrefs } from './your-move/prefs'
import { getYourMoveStore } from './your-move/store'
import {
  createWatchdogReview,
  type WatchdogOffer,
  type WatchdogRow
} from './your-move/source-watchdogs'

const OFFER_FILE = 'watchdog-review.json'
const PREFS_FILE = 'your-move-prefs.json'
/** How often the offer is checked again: it files at most once, and closes when none is left. */
const CHECK_EVERY_MS = 10 * 60_000
/** The Your move store opens on its own schedule; the first check waits for it this long. */
const STORE_WAIT_TRIES = 60

let timer: ReturnType<typeof setInterval> | null = null

async function readOffer(file: string): Promise<WatchdogOffer> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<WatchdogOffer>
    return {
      version: 1,
      ...(typeof parsed.filedAt === 'number' ? { filedAt: parsed.filedAt } : {}),
      ...(parsed.answer === 'keep' || parsed.answer === 'removed' ? { answer: parsed.answer } : {}),
      ...(typeof parsed.answeredAt === 'number' ? { answeredAt: parsed.answeredAt } : {})
    }
  } catch {
    return { version: 1 }
  }
}

/** Is the folder's repo holding an open mission? null when its missions could not be read. */
async function hasOpenMission(folder: string): Promise<boolean | null> {
  try {
    const { records } = await listMissionRecords(missionRoot(folder))
    return records.some((r) => r.record.status === 'open')
  } catch {
    return null
  }
}

export function registerWatchdogReview(): void {
  const userData = app.getPath('userData')
  const offerPath = path.join(userData, OFFER_FILE)
  const prefsPath = path.join(userData, PREFS_FILE)
  let live = false

  const r = createWatchdogReview({
    workers: async () => {
      await whenSchedulerLoaded()
      return loadWorkers()
    },
    remove: async (id) => {
      await deleteWorkerForAgent(id)
    },
    store: () => getYourMoveStore(),
    readOffer: () => readOffer(offerPath),
    writeOffer: (o) => atomicWriteFile(offerPath, JSON.stringify(o, null, 2) + '\n', 0o600),
    live: () => live,
    runsSince: async (id, since) => (await loadRuns(id)).filter((x) => x.startedAt >= since).length,
    openMission: hasOpenMission,
    now: () => Date.now(),
    mintId: () => randomUUID()
  })

  const check = async (): Promise<void> => {
    try {
      live = effectiveMode(await readYourMovePrefs(prefsPath)) === 'live'
      await r.check()
    } catch (e) {
      console.error(`[watchdog-review] check failed: ${(e as Error).message}`)
    }
  }

  void (async () => {
    await whenSchedulerLoaded()
    for (let i = 0; i < STORE_WAIT_TRIES && getYourMoveStore() === null; i++) {
      await new Promise((res) => setTimeout(res, 1_000))
    }
    await check()
    timer = setInterval(() => void check(), CHECK_EVERY_MS)
    timer.unref()
  })()

  ipcMain.handle('scheduler:watchdogs:rows', async (): Promise<WatchdogRow[]> => r.rows())
  ipcMain.handle('scheduler:watchdogs:keep', async (): Promise<void> => r.keep())
  ipcMain.handle(
    'scheduler:watchdogs:remove',
    async (_e, ids: unknown): Promise<{ removed: string[] }> =>
      r.remove(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [])
  )
}

/** Test/quit hook. */
export function stopWatchdogReview(): void {
  if (timer) clearInterval(timer)
  timer = null
}
