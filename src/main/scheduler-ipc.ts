/**
 * Automations phase 2, S-5: the electron shell of the old-watchdog review.
 *
 * Wires `your-move/source-watchdogs.ts` to the real Scheduler (the stored automations, run history
 * and its own delete), the Your move store and prefs, and each folder's missions. Serves the
 * review dialog: `scheduler:watchdogs:rows`, `scheduler:watchdogs:keep`,
 * `scheduler:watchdogs:remove`. Every decision lives in the pure module.
 */

import { app, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { refreshNeeds, setWatchdogNeeds } from './automations/ipc'
import { atomicWriteFile } from './mcp/atomic-write'
import { listMissionRecords } from './missions/record-store'
import { missionRoot } from './missions/store'
import { deleteAutomation, readAutomations, whenSchedulerLoaded } from './scheduler-shell'
import { loadRuns } from './scheduler-store'
import { effectiveMode, readYourMovePrefs } from './your-move/prefs'
import { getYourMoveStore } from './your-move/store'
import {
  createWatchdogReview,
  oldWatchdogs,
  type WatchdogOffer,
  type WatchdogRow,
  type WatchdogWorker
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

/** The stored automations as the review reads them: one per automation, with every project. */
async function storedWorkers(): Promise<WatchdogWorker[]> {
  const { automations } = await readAutomations()
  return automations.flatMap((a): WatchdogWorker[] => {
    if (a.do.kind !== 'prompt') return []
    const interval = a.triggers.find((t) => t.kind === 'interval')
    return [
      {
        id: a.id,
        name: a.name,
        folder: a.folders[0] ?? '',
        folders: a.folders,
        prompt: a.do.prompt,
        everyMinutes: interval?.kind === 'interval' ? interval.everyMinutes : 0,
        enabled: a.enabled
      }
    ]
  })
}

/** Answers the check, so a caller can run one without waiting for the timer. */
export function registerWatchdogReview(): { check: () => Promise<void> } {
  const userData = app.getPath('userData')
  const offerPath = path.join(userData, OFFER_FILE)
  const prefsPath = path.join(userData, PREFS_FILE)
  let live = false

  const r = createWatchdogReview({
    workers: storedWorkers,
    remove: deleteAutomation,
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
    refreshNeeds()
  }

  // Automations P4 S-3: the offer is a Needs you row while it is open, whatever Your move's mode.
  // Its `since` is when the card was filed, or else when this run of Harnu first saw a watchdog.
  let firstSeen: number | undefined
  setWatchdogNeeds({
    need: async () => {
      const found = oldWatchdogs(await storedWorkers())
      if (found.length === 0) return null
      const offer = await readOffer(offerPath)
      if (offer.answer !== undefined) return null
      firstSeen ??= Date.now()
      return { n: found.length, since: offer.filedAt ?? firstSeen }
    },
    keep: () => r.keep()
  })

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
  ipcMain.handle('scheduler:watchdogs:keep', async (): Promise<void> => {
    await r.keep()
    refreshNeeds()
  })
  ipcMain.handle(
    'scheduler:watchdogs:remove',
    async (_e, ids: unknown): Promise<{ removed: string[] }> => {
      const out = await r.remove(
        Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
      )
      refreshNeeds()
      return out
    }
  )

  return { check }
}

/** Test/quit hook. */
export function stopWatchdogReview(): void {
  if (timer) clearInterval(timer)
  timer = null
}
