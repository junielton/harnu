// The one door that brings a shelved worktree back (autonomous cleanup U2.3a, design §4 U2
// "Restore", C3). Callers: a PTY about to start in a shelved folder (resume, new session,
// terminal, MCP `create_session` / `spawn_terminal`) and Cleanup's Restore button. The Scheduler
// never calls it: its ticks spawn `claude` directly and never reach a PTY.
//
// It wraps U2.1's `restoreWorktree` with what a caller needs around it:
//   - one restore per worktree at a time (a resume and a terminal asking together share it);
//   - the per-repository lock the shelve cycle takes, so the two never run in the same repo at once;
//   - a folder already standing at the path is never overwritten and never deleted: if it is the
//     restored worktree it is accepted, otherwise it is moved aside to `<path>.leftover-<stamp>`;
//   - one that a bot needs (`gc-bots.ts`) is never moved: its notes are in it, and the bot does not run
//     without it. A checkout of the branch made there since the shelve is the worktree, back, and the entry
//     goes, unless the archive holds more than its commits: the entry is what keeps that from being deleted;
//   - with a list of bots that cannot be read, nothing that stands there is touched, used or judged;
//   - the shelved entry is forgotten only after the folder is whole again.
// Every effect is an injected dep, so the rules are unit-tested with fakes
// (tests/gc-shelve-restore-shell.test.ts).

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { app } from 'electron'
import { leftoverPathFor, shelvedEntryFor } from './shelve-restore-core'
import type { ShelveRecord } from './shelve-core'
import {
  broughtBack,
  onlyInArchive,
  readShelveRecord,
  restoreWorktree,
  verifyPreservation,
  type RestoreFailure,
  type RestoreResult,
  type VerifyResult
} from './shelve-shell'
import {
  SHELVED_FILE,
  readShelved,
  updateShelved,
  withoutShelved,
  type ShelvedEntry,
  type ShelvedFile
} from './shelve-store'
import { withRepoLock, type RepoLockResult } from './repo-lock-shell'
import { sleep } from '../sleep'
import { botCode } from './bundle-core'
import type { ShelveRestoreAck } from './gc-wire'

export type ShelvedRestoreFailure =
  | RestoreFailure
  | 'record-missing'
  | 'repo-busy'
  | 'in-use'
  | 'move-aside-failed'
  | 'linked-folder'
  | 'bot'
  | 'bots-unread'
  | 'work-in-archive'

export type ShelvedRestoreOutcome =
  | { status: 'not-shelved' }
  /**
   * The folder was already back: whole (an earlier restore could not forget the entry), or a checkout of
   * the same branch made by hand that a bot needs, with nothing in the archive but its commits. The entry
   * is dropped.
   */
  | { status: 'present'; entry: ShelvedEntry }
  /**
   * A bot needs the folder there now, and it is a checkout: of something else (`bot`), or of the shelved
   * branch while the archive holds more than that (`work-in-archive`). It stays, what starts there may
   * start, and the entry is kept: it is what lists the rest and keeps its archive from being deleted.
   */
  | {
      status: 'occupied'
      entry: ShelvedEntry
      reason: 'bot' | 'work-in-archive'
      message: string
    }
  | {
      status: 'restored'
      entry: ShelvedEntry
      /** True when the worktree is back on its branch; false when detached at the archived HEAD. */
      attached: boolean
      /** Where a folder that was in the way went, or null when nothing was. */
      movedAside: string | null
    }
  | {
      status: 'failed'
      entry: ShelvedEntry
      reason: ShelvedRestoreFailure
      message: string
    }

export interface ShelveRestoreDeps {
  readStore(): Promise<ShelvedFile>
  forget(id: string): Promise<void>
  readRecord(repoPath: string, namespace: string): Promise<ShelveRecord | null>
  restore(record: ShelveRecord): Promise<RestoreResult>
  verifyLive(record: ShelveRecord): Promise<VerifyResult>
  exists(p: string): Promise<boolean>
  /** The link on the way to `p` that a bot can have put in place of a folder, or null. A throw stops the restore. */
  botLink(p: string): Promise<string | null>
  /** Waits, for a while at most, for a list of bots that is only not open yet. */
  botsLoaded(): Promise<void>
  /** `bots-unread` for a list that cannot be read, else why a bot needs the folder now, or null. A throw counts as unread. */
  botHold(p: string): Promise<string | null>
  /** Whether the folder is a checkout made there since the shelve, and of the shelved branch (`shelve-shell.ts`). */
  broughtBack(entry: ShelvedEntry): Promise<'same' | 'other' | null>
  /** Whether the archive holds work that the checkout there does not have (`shelve-shell.ts`). */
  onlyInArchive(record: ShelveRecord): Promise<boolean>
  /** A session is, or may be, working in the folder. A throw counts as yes. */
  inUse(p: string): Promise<boolean>
  moveAside(from: string, to: string): Promise<void>
  lock<T>(repoPath: string, work: () => Promise<T>): Promise<RepoLockResult<T>>
  sleep(ms: number): Promise<void>
  now(): number
  /** This worktree came back; tells open Cleanup screens to refresh. */
  changed(entry: ShelvedEntry): void
}

/** The repo lock is a try-lock; a restore waits a few seconds for a shelve or a clean to finish. */
const LOCK_ATTEMPTS = 5
const LOCK_WAIT_MS = 500

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export interface ShelveRestorer {
  /** Restores the shelved worktree `folder` belongs to, if any. Never throws. */
  ensure(folder: string): Promise<ShelvedRestoreOutcome>
  /** Restores the shelved entry with this id (Cleanup's button). Never throws. */
  restoreById(id: string): Promise<ShelvedRestoreOutcome>
}

export function createShelveRestorer(deps: ShelveRestoreDeps): ShelveRestorer {
  const inflight = new Map<string, Promise<ShelvedRestoreOutcome>>()

  const failed = (
    entry: ShelvedEntry,
    reason: ShelvedRestoreFailure,
    message: string
  ): ShelvedRestoreOutcome => ({ status: 'failed', entry, reason, message })

  /** Forgetting is bookkeeping: if it fails the folder is still real, and the next call sees it. */
  const forgetQuietly = async (entry: ShelvedEntry): Promise<void> => {
    try {
      await deps.forget(entry.id)
    } catch (err) {
      console.warn('[gc] could not forget a restored shelved entry', entry.id, messageOf(err))
    }
  }

  /** What becomes of a folder that stands in the way and that a bot needs: it stays. */
  async function leaveForBot(
    entry: ShelvedEntry,
    record: ShelveRecord
  ): Promise<ShelvedRestoreOutcome> {
    const back = await deps.broughtBack(entry)
    if (back === 'same') {
      if (await deps.onlyInArchive(record)) {
        return {
          status: 'occupied',
          entry,
          reason: 'work-in-archive',
          message:
            'a bot uses the folder at that path, so Harnu leaves it there; work of the shelved worktree that is not in it is still in the archive; to bring all of it back, files that git ignores too, move that folder away and press Restore'
        }
      }
      await forgetQuietly(entry)
      deps.changed(entry)
      return { status: 'present', entry }
    }
    const why =
      'a bot lives in the folder at that path, or has a routine set to run there, so Harnu leaves it where it is; move the folder yourself to restore the shelved one'
    if (back === 'other') return { status: 'occupied', entry, reason: 'bot', message: why }
    return failed(entry, 'bot', why)
  }

  async function underLock(entry: ShelvedEntry): Promise<ShelvedRestoreOutcome> {
    const record = await deps.readRecord(entry.repoPath, entry.namespace)
    if (!record) {
      return failed(
        entry,
        'record-missing',
        `the shelve record under ${entry.namespace} cannot be read`
      )
    }
    // Before anything is moved or made: a restore goes where the path leads. Git keeps the real path of a worktree.
    const link = await deps.botLink(path.dirname(entry.worktreePath))
    if (link !== null) {
      return failed(
        entry,
        'linked-folder',
        `${link} is a link that a bot can have made in place of a folder; put the folder back first`
      )
    }
    let movedAside: string | null = null
    if (await deps.exists(entry.worktreePath)) {
      await deps.botsLoaded()
      const whole = (await deps.verifyLive(record)).ok
      const busy = !whole && (await deps.inUse(entry.worktreePath).catch(() => true))
      // Asked last, with the folder about to move.
      const hold = await deps.botHold(entry.worktreePath).catch(() => 'bots-unread')
      if (hold === 'bots-unread') {
        return failed(
          entry,
          'bots-unread',
          'Harnu could not read its list of bots, so it cannot tell whether one lives in the folder at that path, and leaves it where it is; try again in a moment, or move the folder yourself'
        )
      }
      if (whole) {
        await forgetQuietly(entry)
        deps.changed(entry)
        return { status: 'present', entry }
      }
      if (hold !== null) return leaveForBot(entry, record)
      if (busy) {
        return failed(
          entry,
          'in-use',
          'a session is, or may be, working in the folder at that path'
        )
      }
      const aside = leftoverPathFor(entry.worktreePath, deps.now())
      try {
        await deps.moveAside(entry.worktreePath, aside)
      } catch (err) {
        return failed(entry, 'move-aside-failed', messageOf(err))
      }
      movedAside = aside
    }
    const result = await deps.restore(record)
    if (!result.ok) return failed(entry, result.reason, result.message)
    await forgetQuietly(entry)
    deps.changed(entry)
    return { status: 'restored', entry, attached: result.attached, movedAside }
  }

  async function run(entry: ShelvedEntry): Promise<ShelvedRestoreOutcome> {
    try {
      for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt++) {
        const locked = await deps.lock(entry.repoPath, () => underLock(entry))
        if (locked.ok) return locked.value
        if (locked.reason === 'unavailable') return failed(entry, 'repo-busy', locked.message)
        if (attempt < LOCK_ATTEMPTS - 1) await deps.sleep(LOCK_WAIT_MS)
      }
      return failed(
        entry,
        'repo-busy',
        'another Harnu job is working in this repository; try again in a moment'
      )
    } catch (err) {
      return failed(entry, 'worktree-add-failed', messageOf(err))
    }
  }

  function single(entry: ShelvedEntry): Promise<ShelvedRestoreOutcome> {
    const running = inflight.get(entry.id)
    if (running) return running
    const started = run(entry).finally(() => inflight.delete(entry.id))
    inflight.set(entry.id, started)
    return started
  }

  return {
    async ensure(folder) {
      const entry = shelvedEntryFor(await deps.readStore(), folder)
      return entry ? single(entry) : { status: 'not-shelved' }
    },
    async restoreById(id) {
      const entry = (await deps.readStore()).entries.find((e) => e.id === id)
      return entry ? single(entry) : { status: 'not-shelved' }
    }
  }
}

/** What Cleanup's Restore button is told: the outcome without the entry (it knows which row it clicked). */
export function toRestoreAck(outcome: ShelvedRestoreOutcome): ShelveRestoreAck {
  switch (outcome.status) {
    case 'not-shelved':
      return { ok: false, status: 'not-shelved' }
    case 'present':
      return { ok: true, status: 'present' }
    case 'restored':
      return {
        ok: true,
        status: 'restored',
        attached: outcome.attached,
        movedAside: outcome.movedAside
      }
    case 'occupied':
      return {
        ok: false,
        status: 'failed',
        reason: outcome.reason,
        message: outcome.message,
        usable: true
      }
    case 'failed':
      return {
        ok: false,
        status: 'failed',
        reason: outcome.reason,
        message: outcome.message
      }
  }
}

// ---- the real dependencies --------------------------------------------------------------------

const listeners = new Set<(entry: ShelvedEntry) => void>()

/** Subscribes to "a shelved worktree came back". Returns the unsubscribe. */
export function onShelvedChanged(cb: (entry: ShelvedEntry) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

const storeFile = (): string => path.join(app.getPath('userData'), SHELVED_FILE)

export function defaultShelveRestoreDeps(over: Partial<ShelveRestoreDeps> = {}): ShelveRestoreDeps {
  return {
    readStore: () => readShelved(storeFile()),
    forget: (id) => updateShelved(storeFile(), (current) => withoutShelved(current, [id])),
    readRecord: readShelveRecord,
    restore: restoreWorktree,
    verifyLive: (record) => verifyPreservation(record, { mode: 'live' }),
    exists: (p) =>
      fs.lstat(p).then(
        () => true,
        () => false
      ),
    botLink: async (p) => (await import('../bots/bot-sessions')).newLinkOn(p),
    botsLoaded: async () => (await import('./gc-bots')).botListLoaded(),
    botHold: async (p) => {
      const { bots, unread } = await (await import('./gc-bots')).botsAt(p)
      return unread ? 'bots-unread' : botCode({ bots })
    },
    broughtBack,
    onlyInArchive,
    inUse: async (p) => (await import('../reaper/scanner-shell')).isFolderInUse(p),
    moveAside: (from, to) => fs.rename(from, to),
    lock: (repoPath, work) => withRepoLock(repoPath, work),
    sleep,
    now: () => Date.now(),
    changed: (entry) => {
      for (const cb of [...listeners]) {
        try {
          cb(entry)
        } catch (err) {
          console.warn('[gc] shelved-changed listener failed', messageOf(err))
        }
      }
    },
    ...over
  }
}

let shared: ShelveRestorer | null = null
const restorer = (): ShelveRestorer => (shared ??= createShelveRestorer(defaultShelveRestoreDeps()))

/** The default restorer: what a PTY about to start in `folder` calls first. */
export const ensureShelvedRestored = (folder: string): Promise<ShelvedRestoreOutcome> =>
  restorer().ensure(folder)

export const restoreShelvedById = (id: string): Promise<ShelvedRestoreOutcome> =>
  restorer().restoreById(id)
