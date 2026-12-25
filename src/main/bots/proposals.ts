/**
 * Automations P8 S-5: what a bot suggests about its own rules (spec "Suggested changes").
 *
 * The bot writes the files, so everything in them is data. A valid one is copied into the store the first
 * time it is read; from then on only the copy is shown, and only the copy is applied. Whether a change
 * still fits is judged on what it would change as it is at that moment, and when it is not what the
 * operator saw, nothing is applied.
 */

import { createHash, randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { mergeAutomation } from '../automations/ipc'
import type { StoredAutomation } from '../automations/store'
import type { Bot, BotProposal, Change } from '../automations/types'
import { readBots, transactBots } from '../scheduler-shell'
import {
  botHome,
  parseProposal,
  PROPOSAL_LIMIT,
  PROPOSALS_READ,
  WHO_LIMIT,
  type ProposalFile
} from './bots-core'
import { deleteProposalFile, readBotHome, readInHome, replaceRules } from './files'

/** How long a No is remembered, and an answered suggestion stays in the store. */
const ANSWER_KEPT_MS = 30 * 24 * 60 * 60_000
/** The most Harnu reads of a `bot.md` to change it. */
const RULES_READ = 2 * 1024 * 1024

export const isWaiting = (p: BotProposal): boolean =>
  p.state === 'open' || p.state === 'moved' || p.state === 'unfit'

// ---- What the operator can see ------------------------------------------------------------------

/** What a screen shows as nothing, or as something else than it is. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/u
const EVERY_HIDDEN = new RegExp(HIDDEN, 'gu')
/** One joiner or emoji selector after a visible character that takes one, as emoji and some scripts need. */
const JOINERS =
  /(?<=[^\sa-zA-Z\p{Default_Ignorable_Code_Point}])(?:[\ufe0e\ufe0f]\u200d?|[\u200c\u200d])(?!\p{Default_Ignorable_Code_Point})/gu

const hidesText = (s: string): boolean =>
  HIDDEN.test(s.replace(JOINERS, '').replace(/\r\n|[\n\t]/g, ' '))

/** The bot's words on one line. */
const oneLine = (s: string): string => {
  const kept = s.replace(JOINERS, (j) => (j.includes('\u200d') ? '\u200d' : ''))
  return kept
    .replace(EVERY_HIDDEN, (c) => (c === '\u200d' ? c : ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

/** A file of `proposals/` that keeps every rule its text alone can keep, or null. */
function readSuggestion(text: string | null): ProposalFile | null {
  if (text === null || Buffer.byteLength(text) > PROPOSAL_LIMIT) return null
  const file = parseProposal(text)
  if (!file) return null
  const { change } = file
  const texts =
    change.target === 'bot.md' ? [change.find, change.replace] : [change.set.prompt ?? '']
  if (texts.some(hidesText)) return null
  const title = oneLine(file.title)
  const reason = oneLine(file.reason)
  return title && reason ? { title, reason, change } : null
}

// ---- Whether a change fits, and what it makes ----------------------------------------------------

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')

/** What a change makes of its target, and the hash of that target as it is; null when it does not fit. */
type Judged<T> = { hash: string; next: T } | null

function judgeRules(change: Change, who: string): Judged<string> {
  if (change.target !== 'bot.md') return null
  // More than is read, or bytes that are no text: writing it back would lose them.
  if (Buffer.byteLength(who) > RULES_READ || who.includes('\ufffd')) return null
  const at = who.indexOf(change.find)
  if (at < 0 || at !== who.lastIndexOf(change.find)) return null
  const next = who.slice(0, at) + change.replace + who.slice(at + change.find.length)
  // The rules of the operator's own save.
  if (next.trim() === '' || Buffer.byteLength(next) > WHO_LIMIT) return null
  return { hash: sha256(who), next }
}

function judgeRoutine(
  change: Change,
  bot: Bot,
  automations: readonly StoredAutomation[]
): Judged<StoredAutomation> {
  if (change.target !== 'routine') return null
  const a = automations.find((x) => x.id === change.routineId && x.ownerBot === bot.id)
  if (!a) return null
  const { days, at, everyMinutes, prompt, enabled } = change.set
  const now: unknown[] = [a.mode, a.allowNetwork === true, a.folders]
  const draft: Record<string, unknown> = {}

  const kind = days || at ? 'times' : everyMinutes !== undefined ? 'interval' : undefined
  if (kind) {
    const [trigger, second] = a.triggers.filter((t) => t.kind === kind)
    if (!trigger || second) return null
    if (trigger.kind === 'times') now.push(days && trigger.days, at && trigger.at)
    if (trigger.kind === 'interval') now.push(trigger.everyMinutes)
    const over = { ...(days ? { days } : {}), ...(at ? { at } : {}) }
    draft.triggers = a.triggers.map((t) =>
      t !== trigger ? t : { ...t, ...(kind === 'times' ? over : { everyMinutes }) }
    )
  }
  if (prompt !== undefined) {
    if (a.do.kind !== 'prompt' || prompt.trim() === '') return null
    now.push(a.do.prompt)
    draft.do = { ...a.do, prompt }
  }
  if (enabled !== undefined) {
    now.push(a.enabled)
    draft.enabled = enabled
  }
  try {
    return { hash: sha256(JSON.stringify(now)), next: mergeAutomation(a, draft, a.id) }
  } catch {
    // The operator's own save would refuse it.
    return null
  }
}

/** Equal for two changes that do the same, however their file was written. */
function sameness(change: Change): string {
  if (change.target === 'bot.md') return JSON.stringify([change.find, change.replace])
  const { days, at, everyMinutes, prompt, enabled } = change.set
  const sorted = (list?: readonly (string | number)[]): unknown => list && [...new Set(list)].sort()
  return JSON.stringify([
    change.routineId,
    { days: sorted(days), at: sorted(at), everyMinutes, prompt, enabled }
  ])
}

// ---- Reading and answering -----------------------------------------------------------------------

/** One at a time: two reads of one file would make two suggestions of it. */
let queue: Promise<unknown> = Promise.resolve()
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job)
  queue = run.catch(() => undefined)
  return run
}

const readRules = (home: string): Promise<string | null> =>
  readInHome(home, path.join(home, 'bot.md'), RULES_READ + 1).catch(() => null)

async function readFolder(bot: Bot): Promise<number> {
  const home = botHome(bot)
  const found = await readBotHome(bot)
  if (!found.ok) return 0
  const { botProposals, automations, readOnly } = await readBots()
  const now = Date.now()
  const old = (p: BotProposal): boolean =>
    !isWaiting(p) && (p.answeredAt ?? 0) <= now - ANSWER_KEPT_MS
  const mine = botProposals.filter((p) => p.botId === bot.id && !old(p))
  const waiting = mine.filter(isWaiting)
  const answered = mine.filter((p) => !isWaiting(p))
  const who = await readRules(home)

  const fresh: BotProposal[] = []
  // One at a time: a bot can leave any number of files there. What is not read counts as ignored.
  let ignored = Math.max(found.proposals.length - PROPOSALS_READ, 0)
  for (const { name, at } of found.proposals.slice(0, PROPOSALS_READ)) {
    if (waiting.some((p) => p.file === name)) continue
    const before = (p: BotProposal): boolean => at <= (p.answeredAt ?? 0)
    // An answer deletes its file. One that is still there from before the answer is deleted now.
    if (answered.some((p) => p.file === name && before(p))) {
      if (!readOnly) await deleteProposalFile(home, name)
      continue
    }
    const text = await readInHome(
      home,
      path.join(home, 'proposals', name),
      PROPOSAL_LIMIT + 1
    ).catch(() => null)
    const file = readSuggestion(text)
    if (!file) {
      ignored++
      continue
    }
    const same = sameness(file.change)
    const equal = (p: BotProposal): boolean => sameness(p.change) === same
    if (waiting.some(equal) || fresh.some(equal)) continue
    if (answered.some((p) => equal(p) && (p.state === 'refused' || before(p)))) {
      if (!readOnly) await deleteProposalFile(home, name)
      continue
    }
    const judged =
      file.change.target === 'bot.md'
        ? who === null
          ? null
          : judgeRules(file.change, who)
        : judgeRoutine(file.change, bot, automations)
    if (!judged || waiting.length + fresh.length >= PROPOSALS_READ) {
      ignored++
      continue
    }
    fresh.push({
      id: randomUUID(),
      botId: bot.id,
      file: name,
      ...file,
      targetHash: judged.hash,
      state: 'open',
      readAt: now
    })
  }
  if (!readOnly && (fresh.length > 0 || botProposals.some(old))) {
    await transactBots((s) => {
      const kept = (s.botProposals ?? []).filter((p) => !old(p))
      // Removed meanwhile, with its suggestions.
      const there = s.bots?.some((b) => b.id === bot.id)
      return { next: { ...s, botProposals: [...kept, ...(there ? fresh : [])] }, result: null }
    })
  }
  return ignored
}

/**
 * Copy the new suggestions in the bot's `proposals/` into the store. Answers how many files there are
 * ignored: they break a rule, or are more than Harnu reads.
 */
export const readProposals = (bot: Bot): Promise<number> => inTurn(() => readFolder(bot))

export type ProposalAnswer =
  { ok: true; proposal: BotProposal } | { ok: false; error: 'gone' | 'storeUnread' | HomeProblem }
type HomeProblem = 'badHome' | 'homeGone' | 'homeFailed'

const withProposal = (all: readonly BotProposal[] | undefined, p: BotProposal): BotProposal[] =>
  (all ?? []).map((x) => (x.id === p.id ? p : x))

/** Write what became of `p`. */
const commit = (p: BotProposal): Promise<ProposalAnswer> =>
  transactBots((s) => ({
    next: { ...s, botProposals: withProposal(s.botProposals, p) },
    result: { ok: true, proposal: p }
  }))

/** `p` as it is when its target is not what the operator saw; undefined when it may be applied. */
function notAsSeen(p: BotProposal, judged: Judged<unknown>): BotProposal | undefined {
  if (!judged) return { ...p, state: 'unfit' }
  return judged.hash === p.targetHash
    ? undefined
    : { ...p, state: 'moved', targetHash: judged.hash }
}

const accepted = (p: BotProposal): BotProposal => ({
  ...p,
  state: 'accepted',
  answeredAt: Date.now()
})

async function acceptRules(p: BotProposal, home: string): Promise<ProposalAnswer> {
  const who = await readRules(home)
  if (who === null) return { ok: false, error: 'homeFailed' }
  const judged = judgeRules(p.change, who)
  const other = notAsSeen(p, judged)
  if (other || !judged) return commit(other ?? p)
  const wrote = await replaceRules(home, who, judged.next)
  // Changed by someone between the look and the write: nothing was written, and the next look says so.
  if (wrote === 'changed') return { ok: true, proposal: p }
  if (wrote !== 'written') return { ok: false, error: wrote }
  try {
    return await commit(accepted(p))
  } catch (e) {
    await replaceRules(home, judged.next, who)
    throw e
  }
}

/** Judged and written in one step of the store, so no other save comes in between. */
function acceptRoutine(p: BotProposal, bot: Bot): Promise<ProposalAnswer> {
  return transactBots((s) => {
    const judged = judgeRoutine(p.change, bot, s.automations)
    const proposal = notAsSeen(p, judged) ?? accepted(p)
    const a = proposal.state === 'accepted' ? judged?.next : undefined
    return {
      next: {
        ...s,
        botProposals: withProposal(s.botProposals, proposal),
        automations: a ? s.automations.map((x) => (x.id === a.id ? a : x)) : s.automations
      },
      result: { ok: true, proposal }
    }
  })
}

async function answerNow(d: Record<string, unknown>): Promise<ProposalAnswer> {
  const { bots, botProposals, readOnly } = await readBots()
  if (readOnly) return { ok: false, error: 'storeUnread' }
  const p = botProposals.find((x) => x.id === d.id)
  const bot = p && bots.find((b) => b.id === p.botId)
  if (!p || !bot) return { ok: false, error: 'gone' }
  if (!isWaiting(p)) return { ok: true, proposal: p }
  const home = botHome(bot)

  let said: ProposalAnswer
  if (d.answer === 'refuse') {
    said = await commit({ ...p, state: 'refused', answeredAt: Date.now() })
  } else {
    // Anything but a clear yes to what is shown now applies nothing, and shows it again.
    if (d.answer !== 'accept' || d.seenHash !== p.targetHash || p.state === 'unfit') {
      return { ok: true, proposal: p }
    }
    const found = await readBotHome(bot)
    if (!found.ok) return { ok: false, error: found.error }
    said = p.change.target === 'bot.md' ? await acceptRules(p, home) : await acceptRoutine(p, bot)
  }
  if (said.ok && !isWaiting(said.proposal)) await deleteProposalFile(home, p.file)
  return said
}

/** The operator's answer to one suggestion. Only the window's own request may come here. */
export const answerProposal = (raw: unknown): Promise<ProposalAnswer> =>
  inTurn(() =>
    answerNow(typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {})
  )
