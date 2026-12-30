/**
 * The words for how something done to a memory's history ended (memory safe store S-4 and S-5):
 * what stands in the pane's foot, and what a backup or a Clear history asks first. Every refusal
 * has its sentence and, where something can be done, its next step.
 */

import type { ClearHistoryResult, LoadBackupResult, SaveBackupResult } from '../../../preload'
import type { RestoreAnswer, RestoreRequest } from '../composables/useMemoryRestore'

export interface Said {
  /** A failure is an alert, the rest a status. */
  failed: boolean
  lines: string[]
  came: string[]
  /** Pages written whose entries are not counted. */
  pages: string[]
  /** What says that pages were left, over their reasons. */
  leftHead: string
  left: string[]
  retry: boolean
}

type Translate = (key: string, values?: Record<string, unknown>, count?: number) => string

/** Refusals that pressing the same again cannot change. */
export const FINAL = ['unknown-change', 'no-earlier-version', 'outside-roots', 'invalid-path']
const FOLDER = ['outside-roots', 'invalid-path']

export const NONE = { came: [], pages: [], leftHead: '', left: [], retry: false }

export const whyText = (t: Translate, why: string, page: string): string =>
  t(`memoryPane.history.why.${FOLDER.includes(why) ? 'folder' : why}`, { page })

export const notFollowedText = (t: Translate, link: string, unchecked?: boolean): string =>
  t(`memoryPane.history.${unchecked ? 'notChecked' : 'notFollowed'}`, { link })

type BackupAnswer = SaveBackupResult | LoadBackupResult | ClearHistoryResult
type Refused = Extract<BackupAnswer, { ok: false }>
type BackupKind = 'save' | 'load' | 'clear'

export const isBackupRequest = (
  request: RestoreRequest
): request is Extract<RestoreRequest, { kind: BackupKind }> =>
  request.kind === 'save' || request.kind === 'load' || request.kind === 'clear'

/** A refusal every one of the three can meet, in the history's words. */
function refusal(t: Translate, answer: Refused): string {
  if (answer.why === 'not-followed') return notFollowedText(t, answer.link, answer.unchecked)
  return whyText(t, answer.why, '')
}

/** The sentences for why a backup was not saved, loaded or cleared. */
function refused(t: Translate, kind: BackupKind, answer: Refused): string[] {
  const b = (key: string): string => t(`memoryPane.backup.${key}`)
  const own: Record<BackupKind, Record<string, () => string[]>> = {
    save: {
      'inside-memory': () => [b('saveFailed'), b('saveInside')],
      'disk-full': () => [b('saveFailed'), b('saveFull')],
      'save-failed': () => [b('saveFailed'), b('saveElsewhere')],
      'too-big': () => [b('saveTooBig')],
      'history-too-big': () => [b('saveHistoryTooBig')]
    },
    load: {
      'not-backup': () => [b('badFile'), b('badFileNext')],
      newer: () => [b('newer')],
      'other-format': () => [b('otherFormat'), b('otherFormatNext')],
      damaged: () => [b('damaged')],
      'too-big': () => [b('tooBig')],
      'file-unreadable': () => [b('unreadable')],
      'disk-full': () => [b('loadFull')],
      'write-failed': () => [b('restoreFailed')]
    },
    clear: {
      held: () => [b('clearBlocked')],
      'write-failed': () => [b('clearFailed'), b('clearNext')]
    }
  }
  const known = own[kind][answer.why]
  if (known) return known()
  const head = { save: 'saveFailed', load: null, clear: 'clearFailed' }[kind]
  return [...(head ? [b(head)] : []), refusal(t, answer)]
}

/** Null while there is a question instead: that is the dialog's. */
export function backupSaid(
  t: Translate,
  kind: BackupKind,
  answer: RestoreAnswer | null
): Said | null {
  const b = (key: string): string => t(`memoryPane.backup.${key}`)
  const failure = (lines: string[], retry = true): Said => ({
    ...NONE,
    failed: true,
    lines,
    retry
  })
  if (!answer) {
    const lines = {
      save: [b('saveFailed'), b('saveElsewhere')],
      load: [b('restoreFailed')],
      clear: [b('clearFailed'), b('clearNext')]
    }[kind]
    return failure(lines)
  }
  const result = answer as BackupAnswer
  if (!result.ok) {
    if (result.why === 'confirm') return null
    // Pressing the same again cannot change any of these.
    const same = [
      'held',
      'other-format',
      'history-too-big',
      ...(kind === 'save' ? ['too-big'] : [])
    ]
    const retry = !FINAL.includes(result.why) && !same.includes(result.why)
    return failure(refused(t, kind, result), retry)
  }
  const done = (lines: string[]): Said => ({ ...NONE, failed: false, lines })
  if (kind === 'clear') return done([b('cleared')])
  if (kind === 'save') {
    const files = 'leftOut' in result ? result.leftOut : []
    if (!files.length) return done([b('saved')])
    const named = files.map((f) => `${f.path} (${t(`memoryPane.history.leftOutWhy.${f.why}`)})`)
    return done([b('saved'), t('memoryPane.backup.leftOut', { files: named.join(', ') })])
  }
  if (!('written' in result) || !Array.isArray(result.written)) return null
  const written = result.written as string[]
  const left = 'left' in result ? (result.left as { path: string; why: string }[]) : []
  const lines = written.length
    ? [t('memoryPane.backup.restored', { count: written.length }, written.length)]
    : left.length
      ? []
      : [b('restoredNone')]
  // The history's reasons, and the ones only a file has.
  const reason = (why: string, page: string): string =>
    ['there', 'link', 'name', 'disk-full'].includes(why)
      ? t(`memoryPane.backup.why.${why}`, { page })
      : whyText(t, why, page)
  return {
    ...NONE,
    failed: left.length > 0,
    lines,
    pages: written,
    leftHead: left.length
      ? t('memoryPane.history.leftSome', { count: left.length }, left.length)
      : '',
    left: left.map((l) => reason(l.why, l.path)),
    retry: left.some((l) => l.why !== 'name')
  }
}
