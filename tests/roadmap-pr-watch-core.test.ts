import { describe, it, expect } from 'vitest'
import {
  POLL_LOW_MS,
  POLL_NORMAL_MS,
  candidateCards,
  cardForSession,
  isPrCreateCommand,
  openPrsForCard,
  pollDelayMs,
  prEvidence,
  prUrlFromHook,
  type WatchPr
} from '../src/main/roadmap-pr-watch-core'

/** T5 — the pure decisions of the PR poll and the `gh pr create` hook. */
describe('roadmap PR watch core', () => {
  const pr = (
    number: number,
    branch: string,
    state: WatchPr['state'],
    isDraft = false
  ): WatchPr => ({
    number,
    branch,
    state,
    isDraft
  })

  it('candidates are In Progress cards with an executedIn branch', () => {
    const cards = [
      { slug: 'a', status: 'in-progress', executedIn: 'card/a' },
      { slug: 'b', status: 'in-progress' },
      { slug: 'c', status: 'review', executedIn: 'card/c' }
    ]
    expect(candidateCards(cards).map((c) => c.slug)).toEqual(['a'])
  })

  it('open PRs on the branch count, drafts included, lowest number first (A-2, A-8)', () => {
    const card = { slug: 'a', status: 'in-progress', executedIn: 'card/a' }
    const prs = [
      pr(52, 'card/a', 'OPEN', true),
      pr(48, 'card/a', 'OPEN'),
      pr(40, 'card/a', 'CLOSED'),
      pr(41, 'card/a', 'MERGED'),
      pr(9, 'other', 'OPEN')
    ]
    expect(openPrsForCard(card, prs)).toEqual([48, 52])
    expect(prEvidence([48, 52])).toEqual(['pr:#48', 'pr:#52'])
    expect(openPrsForCard(card, [pr(40, 'card/a', 'CLOSED')])).toEqual([])
  })

  it('cadence follows the budget; exhausted or paused means no call', () => {
    expect(pollDelayMs('normal', false)).toBe(POLL_NORMAL_MS)
    expect(pollDelayMs('low', false)).toBe(POLL_LOW_MS)
    expect(pollDelayMs('exhausted', false)).toBeNull()
    expect(pollDelayMs('normal', true)).toBeNull()
  })

  it.each([
    'gh pr create --fill',
    'cd /x && gh pr create --title t --body b',
    'rtk gh pr create --draft',
    'GH_PAGER= gh pr create'
  ])('recognizes %s', (cmd) => {
    expect(isPrCreateCommand(cmd)).toBe(true)
  })

  it.each(['gh pr view 48', 'echo "gh pr create"', 'git push', 'gh pr createx'])(
    'ignores %s',
    (cmd) => {
      expect(isPrCreateCommand(cmd)).toBe(false)
    }
  )

  it('reads the PR URL from the tool response, object or string', () => {
    const input = { command: 'gh pr create --fill' }
    const url = 'https://github.com/acme/web/pull/48'
    expect(prUrlFromHook(input, { stdout: `${url}\n`, stderr: '' })).toBe(url)
    expect(prUrlFromHook(input, `Creating pull request\n${url}\n`)).toBe(url)
    expect(prUrlFromHook(input, { stdout: '', stderr: 'error' })).toBeNull()
    expect(prUrlFromHook({ command: 'gh pr view 48' }, url)).toBeNull()
    expect(prUrlFromHook(undefined, url)).toBeNull()
  })

  it('finds the card bound to a session, following the synthetic re-key', () => {
    const cards = [
      { slug: 'a', status: 'in-progress', session: 'synthetic-1' },
      { slug: 'b', status: 'in-progress', session: 'real-2' }
    ]
    const alias = (k: string): string => (k === 'synthetic-1' ? 'real-1' : k)
    expect(cardForSession(cards, 'real-1', alias)?.slug).toBe('a')
    expect(cardForSession(cards, 'real-2', alias)?.slug).toBe('b')
    expect(cardForSession(cards, 'real-9', alias)).toBeNull()
    expect(cardForSession(cards, '', alias)).toBeNull()
  })
})
