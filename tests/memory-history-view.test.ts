// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'

/**
 * Memory safe store S-4: the history in the Memory pane (AC-10). The calls are faked with the
 * shapes the history handlers answer with; every page name and time is invented.
 */

const REPO = '/home/user/example-web'
const OTHER = '/home/user/web-api'

/** 2026-11-12, 10:00 local. */
const NOW = new Date(2026, 10, 12, 10, 0)
const today = (h: number, m: number): number => new Date(2026, 10, 12, h, m).getTime()
const yesterday = (h: number, m: number): number => new Date(2026, 10, 11, h, m).getTime()

type Obj = Record<string, unknown>

const row = (page: string, change = 'changed', at = today(9, 41), over: Obj = {}): Obj => ({
  commit: `c-${page}-${at}`,
  at,
  page,
  change,
  ...over
})

const statusOf = (over: Obj = {}): Obj => ({
  enabled: true,
  folderMissing: false,
  lastSnapshotAt: today(9, 41),
  lastFailure: null,
  pages: 42,
  held: [],
  leftOut: [],
  notFollowed: null,
  projectKnown: true,
  setAside: null,
  ...over
})

const held = (path: string, why = 'missing'): Obj => ({ path, why, commit: 'c0' })

const source = (over: Obj = {}): Obj => ({
  projectKnown: true,
  setAside: null,
  checkout: REPO,
  ...over
})

let status: Obj
let rows: Obj[]
let next: string | null
let hot: string
let exists: boolean
let api: Record<string, ReturnType<typeof vi.fn>>
let wrappers: VueWrapper[] = []

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  i18n.global.locale.value = 'en'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  status = statusOf()
  rows = [row('hot.md')]
  next = null
  hot = '# Old note'
  exists = true
  const off = (): (() => void) => () => undefined
  api = {
    memoryRead: vi.fn(async () => ({
      ok: true,
      data: exists
        ? { exists: true, hot, decisions: '# Decisions', timeline: [], index: null }
        : { exists: false, hot: null, decisions: null, timeline: [], index: null }
    })),
    memoryHistoryStatus: vi.fn(async () => ({ ok: true, status: structuredClone(status) })),
    memoryHistoryList: vi.fn(async (_: Obj, opts: Obj = {}) => ({
      ok: true,
      rows: structuredClone(
        opts.cursor
          ? [row('older.md', 'changed', yesterday(8, 0))]
          : rows.filter((r) => !opts.page || r.page === opts.page)
      ),
      next: opts.cursor ? null : next
    })),
    memoryHistoryRestorePage: vi.fn(async () => {
      hot = '# Restored note'
      return { ok: true, written: true }
    }),
    memoryHistoryRestoreMemory: vi.fn(async () => {
      exists = true
      status = statusOf()
      return { ok: true, written: [{ path: 'hot.md' }], left: [] }
    }),
    memoryHistoryAcceptRemoval: vi.fn(async () => {
      status = statusOf()
      return { ok: true, outcome: 'committed' }
    }),
    memoryProposals: vi.fn(async () => ({ ok: true, data: { parked: [], applied: [] } })),
    onMemoryProposalsChanged: vi.fn(off),
    memoryGlobalList: vi.fn(async () => ({ ok: true, data: { pending: [], accepted: [] } })),
    onMemoryGlobalChanged: vi.fn(off),
    memoryConsolidationView: vi.fn(async () => ({ ok: false, code: 'outside-roots' })),
    memoryImport: vi.fn(async () => ({ ok: true, checkout: REPO, state: { phase: 'idle' } })),
    memoryKeptCount: vi.fn(async () => ({ ok: true, count: 0 })),
    onMemoryImportChanged: vi.fn(off),
    foldersLoad: vi.fn(async () => []),
    userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] }))
  }
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(() => {
  wrappers.forEach((w) => w.unmount())
  wrappers = []
  document.body.innerHTML = ''
  vi.useRealTimers()
})

async function pane(folder = REPO): Promise<VueWrapper> {
  const wrapper = mount(MemoryPane, {
    props: { pane: { id: 'h1', type: 'memory', folder }, worktreePath: folder } as never,
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}

/**
 * Vue drops an event that is not later than its listener, and a listener above the button stamps
 * it first: with the clock held, a press has to move it.
 */
const tick = (): void => void vi.setSystemTime(Date.now() + 1)

const press = async (el: Element | null | undefined): Promise<void> => {
  expect(el, 'the button to press').toBeTruthy()
  tick()
  ;(el as HTMLElement).click()
  await flushPromises()
}

/** The dialog is teleported to the body, so everything is looked for in the document. */
const q = (sel: string): HTMLElement | null => document.body.querySelector(sel)
const all = (sel: string): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>(sel)]
const text = (sel: string): string => (q(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const button = (): HTMLElement => q('[data-testid="memory-history-button"]')!
const view = (): HTMLElement | null => q('[data-testid="memory-history"]')
const historyRows = (): HTMLElement[] => all('[data-testid="history-row"]')
const restoreOf = (i = 0): HTMLElement | null =>
  historyRows()[i]?.querySelector('[data-act="restore"]') ?? null
const said = (): string => text('[data-testid="memory-restore-said"]')
const asked = (): string => text('[data-testid="memory-restore-ask"]')
const inAsk = (act: string): HTMLElement | null =>
  q(`[data-testid="memory-restore-ask"] [data-act="${act}"]`)
const selectedTabs = (w: VueWrapper): number =>
  w.findAll('[role="tab"][aria-selected="true"]').length

async function history(folder = REPO): Promise<VueWrapper> {
  const w = await pane(folder)
  await press(button())
  return w
}

async function scopeGlobal(): Promise<void> {
  await press(all('[data-testid="history-scope"] button')[1])
}

/** A call that answers when the test says so. */
function deferred<T>(): { promise: Promise<T>; answer: (value: T) => void } {
  let answer!: (value: T) => void
  const promise = new Promise<T>((resolve) => (answer = resolve))
  return { promise, answer }
}

describe('the way into the history (AC-15)', () => {
  it('opens from the header in place of the tab, and Back returns to the tab at its scroll', async () => {
    const w = await pane()
    await w.findAll('[role="tab"]')[1].trigger('click')
    const body = q('[data-testid="memory-body"]')!
    body.scrollTop = 120

    await press(button())
    expect(view()).not.toBeNull()
    expect(w.findAll('[role="tab"]')).toHaveLength(5)
    expect(selectedTabs(w)).toBe(0)
    expect(button().getAttribute('aria-pressed')).toBe('true')
    body.scrollTop = 0

    await press(q('[data-testid="memory-history"] [data-act="back"]'))
    expect(view()).toBeNull()
    expect(w.findAll('[role="tab"]')[1].attributes('aria-selected')).toBe('true')
    expect(body.scrollTop).toBe(120)
    expect(document.activeElement).toBe(button())
  })

  it('a tab pressed while the history is open shows that tab', async () => {
    const w = await history()
    await w.findAll('[role="tab"]')[2].trigger('click')
    await flushPromises()
    expect(view()).toBeNull()
    expect(selectedTabs(w)).toBe(1)
  })

  it('held pages colour the history button and its tooltip says why (AC-16)', async () => {
    await pane()
    expect(button().getAttribute('title')).toBe('History')
    expect(button().className).not.toContain('text-warning')
    wrappers.pop()!.unmount()

    status = statusOf({ held: [held('a.md'), held('b.md')], lastFailure: { at: 1, message: 'x' } })
    await pane()
    expect(button().getAttribute('title')).toBe('History: 2 pages disappeared')
    expect(button().getAttribute('aria-label')).toBe('History: 2 pages disappeared')
    expect(button().className).toContain('text-warning')
    wrappers.pop()!.unmount()

    status = statusOf({ held: [held('decisions.md', 'emptied')] })
    await pane()
    expect(button().getAttribute('title')).toBe(
      'History: 1 page disappeared or lost most of its text'
    )
  })

  it('a snapshot failure is shown', async () => {
    status = statusOf({ lastFailure: { at: today(9, 50), message: 'no space left on device' } })
    await pane()
    expect(button().getAttribute('title')).toBe('History: the last save failed')
    expect(button().className).toContain('text-warning')

    await press(button())
    expect(text('[data-testid="history-state"]')).toContain(
      'The last save failed: the disk is full.'
    )
    const reads = api.memoryHistoryList.mock.calls.length
    status = statusOf()
    await press(q('[data-testid="history-state"] [data-act="try-again"]'))
    expect(api.memoryHistoryList.mock.calls.length).toBe(reads + 1)
    expect(text('[data-testid="history-state"]')).toBe('Last saved today at 09:41.')
    // The button follows what the view has just read.
    expect(button().getAttribute('title')).toBe('History')
  })
})

describe('the list of changes', () => {
  it('shows time, page and change, under the day', async () => {
    rows = [
      row('hot.md'),
      row('decisions.md', 'changed', yesterday(18, 2)),
      row('pages/gotcha-search.md', 'removed', yesterday(11, 15)),
      row('pages/old.md', 'added', new Date(2026, 10, 3, 8, 5).getTime())
    ]
    await history()
    expect(all('[data-testid="history-day"]').map((h) => h.textContent?.trim())).toEqual([
      'Today',
      'Yesterday',
      new Date(2026, 10, 3).toLocaleDateString('en', { dateStyle: 'medium' })
    ])
    expect(historyRows().map((r) => r.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringContaining('09:41 hot.md changed'),
      expect.stringContaining('18:02 decisions.md changed'),
      expect.stringContaining('11:15 pages/gotcha-search.md removed'),
      expect.stringContaining('08:05 pages/old.md added')
    ])
  })

  it('hovering or loading a row shifts nothing: every row keeps the same columns', async () => {
    rows = [
      row('hot.md'),
      row('new.md', 'added'),
      row('linked.md', 'changed', today(9, 0), { link: true })
    ]
    const answer = deferred<Obj>()
    api.memoryHistoryRestorePage.mockReturnValueOnce(answer.promise)
    await history()
    // An added page and what replaced a link have no earlier version to bring back.
    expect(historyRows().map((r) => !!r.querySelector('[data-act="restore"]'))).toEqual([
      true,
      false,
      false
    ])
    for (const r of historyRows().slice(1)) {
      const space = r.querySelector<HTMLElement>('[data-testid="history-restore-space"]')!
      expect(space.textContent?.trim()).toContain('Restore previous')
      expect(space.getAttribute('aria-hidden')).toBe('true')
      expect(space.className).toContain('invisible')
    }
    const shape = (): string[] =>
      historyRows().map((r) => [...r.children].map((c) => c.tagName).join(','))
    const before = shape()
    expect(new Set(before).size).toBe(1)
    await press(restoreOf())
    // Both labels stay in the button, one of them unseen: its width does not change.
    expect(restoreOf()!.textContent).toContain('Restoring…')
    expect(restoreOf()!.textContent).toContain('Restore previous')
    expect(shape()).toEqual(before)
    answer.answer({ ok: true, written: true })
    await flushPromises()
  })

  it('takes the next hundred with the cursor, after the rows it has', async () => {
    rows = [row('hot.md')]
    next = 'abc:100'
    await history()
    await press(q('[data-act="more"]'))
    expect(api.memoryHistoryList).toHaveBeenLastCalledWith(
      { folder: REPO },
      { page: undefined, cursor: 'abc:100' }
    )
    expect(historyRows()).toHaveLength(2)
    expect(q('[data-act="more"]')).toBeNull()
  })

  it('a page name asks main for that page only, and Show all pages comes back', async () => {
    rows = [row('hot.md'), row('decisions.md', 'changed', today(9, 0))]
    await history()
    await press(historyRows()[1].querySelector('[data-act="filter"]'))
    expect(api.memoryHistoryList).toHaveBeenLastCalledWith(
      { folder: REPO },
      { page: 'decisions.md', cursor: undefined }
    )
    expect(historyRows()).toHaveLength(1)
    expect(view()!.textContent).toContain('Showing decisions.md only.')
    await press(q('[data-act="clear-filter"]'))
    expect(historyRows()).toHaveLength(2)
  })

  it('says when there is nothing, and when it cannot be read', async () => {
    rows = []
    await history()
    expect(view()!.textContent).toContain('No changes recorded yet.')
    wrappers.pop()!.unmount()

    api.memoryHistoryList.mockRejectedValueOnce(new Error('MemoryNotFollowedError'))
    rows = [row('hot.md')]
    await history()
    expect(view()!.textContent).toContain("Couldn't read the history.")
    await press(view()!.querySelector('[data-act="try-again"]'))
    expect(historyRows()).toHaveLength(1)
  })
})

describe('the state line', () => {
  it('is off without git, with no list', async () => {
    status = statusOf({ enabled: false })
    await history()
    expect(view()!.textContent).toContain('History is off: git is not installed on this computer.')
    expect(historyRows()).toHaveLength(0)
  })

  it('names what is left out, with the reason of each', async () => {
    status = statusOf({
      leftOut: [
        { path: 'assets/big.png', why: 'too-big' },
        { path: 'vendor', why: 'nested-repo' }
      ]
    })
    await history()
    const line = text('[data-testid="history-state"]')
    expect(line).toContain('Not kept in history: assets/big.png (over 20 MB), vendor (')
  })

  it('says a tracked link is not followed, and offers to try again for one unchecked', async () => {
    status = statusOf({ notFollowed: { link: '.harnu/memory', why: 'tracked' } })
    await history()
    expect(text('[data-testid="history-state"]')).toContain(
      'The memory stays inside its project; a tracked link is not followed: .harnu/memory.'
    )
    wrappers.pop()!.unmount()

    status = statusOf({ notFollowed: { link: '.harnu', why: 'unknown' } })
    await history()
    expect(text('[data-testid="history-state"]')).toContain("Couldn't check the link .harnu.")
    expect(q('[data-testid="history-state"] [data-act="try-again"]')).not.toBeNull()
  })
})

describe('restore previous', () => {
  it('a changed page is restored with one click and the pane shows the new text', async () => {
    const w = await history()
    await press(restoreOf())
    expect(api.memoryHistoryRestorePage).toHaveBeenCalledTimes(1)
    expect(api.memoryHistoryRestorePage).toHaveBeenCalledWith(
      { folder: REPO },
      { commit: rows[0].commit, page: 'hot.md', confirm: undefined }
    )
    expect(q('[data-testid="memory-restore-ask"]')).toBeNull()
    expect(said()).toContain('Restored hot.md')
    await press(q('[data-testid="memory-history"] [data-act="back"]'))
    expect(w.text()).toContain('Restored note')
  })

  it('two presses do one restore', async () => {
    const answer = deferred<Obj>()
    api.memoryHistoryRestorePage.mockReturnValue(answer.promise)
    rows = [row('hot.md'), row('decisions.md', 'changed', today(9, 0))]
    await history()
    tick()
    restoreOf()!.click()
    restoreOf()!.click()
    restoreOf(1)!.click()
    await flushPromises()
    expect(api.memoryHistoryRestorePage).toHaveBeenCalledTimes(1)
    expect(restoreOf(1)!.getAttribute('aria-disabled')).toBe('true')
    answer.answer({ ok: true, written: true })
    await flushPromises()
    expect(restoreOf(1)!.getAttribute('aria-disabled')).toBeNull()
  })

  it('an older row says what would be lost, and asks again when the token is refused', async () => {
    api.memoryHistoryRestorePage
      .mockResolvedValueOnce({
        ok: false,
        why: 'confirm',
        token: 't1',
        newest: false,
        linesLost: 3,
        source: source()
      })
      .mockResolvedValueOnce({
        ok: false,
        why: 'confirm',
        token: 't2',
        newest: false,
        linesLost: 5,
        source: source()
      })
      .mockResolvedValueOnce({ ok: true, written: true })
    await history()
    await press(restoreOf())
    expect(asked()).toContain('Restore an older version?')
    expect(asked()).toContain('3 lines of the current hot.md would go.')
    expect(asked()).not.toContain('another project')

    await press(inAsk('confirm'))
    expect(api.memoryHistoryRestorePage.mock.calls[1][1]).toMatchObject({ confirm: 't1' })
    // The page changed meanwhile: it asks again, with the new numbers.
    expect(asked()).toContain('5 lines of the current hot.md would go.')
    expect(asked()).toContain('changed since you were asked')
    expect(said()).toBe('')

    await press(inAsk('confirm'))
    expect(api.memoryHistoryRestorePage.mock.calls[2][1]).toMatchObject({ confirm: 't2' })
    expect(said()).toContain('Restored hot.md')
  })

  it('Cancel writes nothing', async () => {
    api.memoryHistoryRestorePage.mockResolvedValueOnce({
      ok: false,
      why: 'confirm',
      token: 't1',
      newest: false,
      linesLost: 0,
      source: source()
    })
    await history()
    await press(restoreOf())
    expect(asked()).toContain('Nothing of the current hot.md would go.')
    await press(inAsk('cancel'))
    expect(q('[data-testid="memory-restore-ask"]')).toBeNull()
    expect(api.memoryHistoryRestorePage).toHaveBeenCalledTimes(1)
    expect(said()).toBe('')
  })

  it("says a history that cannot name its project may be another project's", async () => {
    api.memoryHistoryRestorePage.mockResolvedValueOnce({
      ok: false,
      why: 'confirm',
      token: 't1',
      newest: true,
      linesLost: 2,
      source: source({ projectKnown: false })
    })
    await history()
    await press(restoreOf())
    expect(asked()).toContain('Check before restoring')
    expect(asked()).toContain("may be another project's")
    expect(asked()).toContain('example-web')
  })

  const WHYS: [string, string, boolean][] = [
    ['no-history', 'Nothing is recorded yet', true],
    ['no-git', 'git is not installed', true],
    ['snapshot-failed', "couldn't save the current text first", true],
    ['busy', 'up to 5 minutes', true],
    ['unknown-change', 'no longer in the history', false],
    ['no-earlier-version', 'no earlier version', false],
    ['left-out', 'not kept in history', true],
    ['link', 'a link is not followed', true],
    ['in-the-way', 'not a file', true],
    ['changed', 'changed while it was being restored', true],
    ['write-failed', 'Nothing was written. Check the disk, then try again.', true],
    ['unreadable', "couldn't be read", true],
    ['outside-roots', "doesn't know this folder", false],
    ['invalid-path', "doesn't know this folder", false]
  ]

  it.each(WHYS)('%s has words and a next step', async (why, words, again) => {
    api.memoryHistoryRestorePage.mockResolvedValueOnce({ ok: false, why })
    await history()
    await press(restoreOf())
    expect(said()).toContain(words)
    expect(q('[data-testid="memory-restore-said"]')!.getAttribute('role')).toBe('alert')
    const retry = q('[data-testid="memory-restore-said"] [data-act="try-again"]')
    expect(!!retry).toBe(again)
    if (retry) {
      await press(retry)
      expect(api.memoryHistoryRestorePage).toHaveBeenCalledTimes(2)
    }
  })

  it('a link that is not followed says the rule, and one not checked says so', async () => {
    api.memoryHistoryRestorePage
      .mockResolvedValueOnce({ ok: false, why: 'not-followed', link: '.harnu' })
      .mockResolvedValueOnce({ ok: false, why: 'not-followed', link: '.harnu', unchecked: true })
    await history()
    await press(restoreOf())
    expect(said()).toContain('a tracked link is not followed: .harnu.')
    await press(restoreOf())
    expect(said()).toContain("Couldn't check the link .harnu.")
  })

  it('a call that never answers is a failure that can be tried again', async () => {
    api.memoryHistoryRestorePage.mockRejectedValueOnce(new Error('gone'))
    await history()
    await press(restoreOf())
    expect(said()).toContain("Couldn't finish restoring.")
    expect(q('[data-testid="memory-restore-said"] [data-act="try-again"]')).not.toBeNull()
  })
})

describe('restore memory', () => {
  beforeEach(() => {
    status = statusOf({ held: [held('a.md'), held('b.md')] })
  })

  it('brings back a lost memory with one click from the held line', async () => {
    await history()
    expect(text('[data-testid="history-held"]')).toContain('2 pages disappeared.')
    await press(q('[data-testid="history-held"] [data-act="restore-all"]'))
    expect(api.memoryHistoryRestoreMemory).toHaveBeenCalledTimes(1)
    expect(api.memoryHistoryRestoreMemory).toHaveBeenCalledWith({ folder: REPO }, undefined)
    expect(said()).toContain('1 page restored')
    expect(q('[data-testid="history-held"]')).toBeNull()
  })

  it('a restore that could not write says nothing was written, or which page stands', async () => {
    api.memoryHistoryRestoreMemory
      .mockResolvedValueOnce({ ok: false, why: 'write-failed' })
      .mockResolvedValueOnce({
        ok: true,
        written: [],
        left: [{ path: 'a.md', why: 'write-failed' }]
      })
    await history()
    const button = '[data-testid="history-held"] [data-act="restore-all"]'
    await press(q(button))
    expect(said()).toContain('Nothing was written.')
    await press(q(button))
    expect(said()).toContain("a.md couldn't be written, so it stands as it was.")
  })

  it('says how many entries came back, and each page left with its reason', async () => {
    api.memoryHistoryRestoreMemory.mockResolvedValueOnce({
      ok: true,
      written: [
        { path: 'decisions.md', broughtBack: 12 },
        { path: 'sessions/2026-11-01-abc.md', broughtBack: 1 },
        { path: 'hot.md' }
      ],
      left: [
        { path: 'pages/a.md', why: 'in-the-way' },
        { path: 'pages/b.md', why: 'unreadable' },
        { path: 'learning.md', why: 'too-many-versions' }
      ]
    })
    await history()
    await press(q('[data-testid="history-held"] [data-act="restore-all"]'))
    expect(said()).toContain('3 pages restored')
    expect(said()).toContain('decisions.md: 12 decisions came back')
    expect(said()).toContain('sessions/2026-11-01-abc.md: 1 entry came back')
    expect(said()).toContain('hot.md')
    expect(said()).toMatch(/pages\/a\.md.*not a file/)
    expect(said()).toMatch(/pages\/b\.md.*couldn't be read/)
    expect(said()).toMatch(/learning\.md.*500/)
    expect(q('[data-testid="memory-restore-said"] [data-act="try-again"]')).not.toBeNull()
  })

  it('tells first what would come back when the project is not known', async () => {
    api.memoryHistoryRestoreMemory.mockResolvedValueOnce({
      ok: false,
      why: 'confirm',
      token: 't9',
      would: [
        { path: 'hot.md', what: 'bring-back' },
        { path: 'decisions.md', what: 'join' }
      ],
      source: source({ setAside: { at: 1, name: 'x' } })
    })
    await history()
    await press(q('[data-testid="history-held"] [data-act="restore-all"]'))
    expect(asked()).toContain("may be another project's")
    expect(asked()).toContain('hot.md')
    expect(asked()).toContain('decisions.md')
    expect(api.memoryHistoryRestoreMemory).toHaveBeenCalledTimes(1)
    await press(inAsk('confirm'))
    expect(api.memoryHistoryRestoreMemory).toHaveBeenLastCalledWith({ folder: REPO }, 't9')
  })

  it('says what was written before it stopped at a link', async () => {
    api.memoryHistoryRestoreMemory.mockResolvedValueOnce({
      ok: false,
      why: 'not-followed',
      link: '.harnu',
      written: [{ path: 'hot.md' }]
    })
    await history()
    await press(q('[data-testid="history-held"] [data-act="restore-all"]'))
    expect(said()).toContain('a tracked link is not followed')
    expect(said()).toContain('hot.md')
  })

  it('Accept removal records it and the line goes', async () => {
    await history()
    expect(q('[data-act="accept-removal"]')!.getAttribute('title')).toContain(
      'Older versions stay.'
    )
    await press(q('[data-act="accept-removal"]'))
    expect(api.memoryHistoryAcceptRemoval).toHaveBeenCalledWith(
      { folder: REPO },
      expect.any(String)
    )
    expect(q('[data-testid="history-held"]')).toBeNull()
  })

  it('says when the removal was not accepted', async () => {
    api.memoryHistoryAcceptRemoval.mockResolvedValueOnce({ ok: true, outcome: 'failed' })
    await history()
    await press(q('[data-act="accept-removal"]'))
    expect(said()).toContain("Couldn't accept the removal. Try again.")
    await press(q('[data-testid="memory-restore-said"] [data-act="try-again"]'))
    expect(api.memoryHistoryAcceptRemoval).toHaveBeenCalledTimes(2)
  })
})

/** A memory that is gone: every page its history holds is held. */
const lost = (count: number): Obj[] =>
  Array.from({ length: count }, (_, i) => held(`pages/p${i}.md`))

describe('the empty pane', () => {
  beforeEach(() => {
    exists = false
    status = statusOf({ lastSnapshotAt: yesterday(18, 2), held: lost(42) })
  })

  it('offers Restore memory with the page count and the date, and one press restores', async () => {
    const w = await pane()
    expect(w.text()).toContain('The history holds 42 pages, last saved yesterday at 18:02.')
    await press(q('[data-act="restore-all"]'))
    expect(api.memoryHistoryRestoreMemory).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('Old note')
    expect(said()).toContain('1 page restored')
  })

  it('stays as it was when the history holds nothing', async () => {
    status = statusOf({ pages: 0 })
    const w = await pane()
    expect(w.text()).toContain('No project memory yet')
    expect(q('[data-act="restore-all"]')).toBeNull()
  })
})

describe('the global memory', () => {
  it('lists, restores and reads it again', async () => {
    await history()
    await scopeGlobal()
    expect(api.memoryHistoryList).toHaveBeenLastCalledWith(
      { global: true },
      { page: undefined, cursor: undefined }
    )
    const reads = api.memoryGlobalList.mock.calls.length
    await press(restoreOf())
    expect(api.memoryHistoryRestorePage.mock.calls[0][0]).toEqual({ global: true })
    expect(api.memoryGlobalList.mock.calls.length).toBeGreaterThan(reads)
  })
})

describe('an answer that is late lands nowhere else', () => {
  const late = async (leave: (w: VueWrapper) => Promise<void>): Promise<void> => {
    const answer = deferred<Obj>()
    api.memoryHistoryRestorePage.mockReturnValueOnce(answer.promise)
    const w = await history()
    await press(restoreOf())
    await leave(w)
    answer.answer({
      ok: false,
      why: 'confirm',
      token: 't',
      newest: false,
      linesLost: 1,
      source: source()
    })
    await flushPromises()
    expect(q('[data-testid="memory-restore-ask"]')).toBeNull()
    expect(said()).toBe('')
  }

  it('after Back', async () => {
    await late(async () => press(q('[data-testid="memory-history"] [data-act="back"]')))
  })

  it('after the folder changes', async () => {
    await late(async (w) => {
      await w.setProps({ pane: { id: 'h1', type: 'memory', folder: OTHER } } as never)
      await flushPromises()
    })
  })

  it('after the scope changes', async () => {
    await late(scopeGlobal)
  })

  it('after the pane closes', async () => {
    await late(async (w) => {
      w.unmount()
      wrappers = []
    })
  })

  it('but the pane still reads what was written after Back', async () => {
    const answer = deferred<Obj>()
    api.memoryHistoryRestorePage.mockReturnValueOnce(answer.promise)
    const w = await history()
    await press(restoreOf())
    await press(q('[data-testid="memory-history"] [data-act="back"]'))
    hot = '# Restored late'
    answer.answer({ ok: true, written: true })
    await flushPromises()
    expect(w.text()).toContain('Restored late')
    expect(said()).toBe('')
  })

  it('a list that is late does not replace the one of the scope on screen', async () => {
    const answer = deferred<Obj>()
    api.memoryHistoryList.mockReturnValueOnce(answer.promise)
    await history()
    rows = [row('gotchas/shared.md')]
    await scopeGlobal()
    answer.answer({ ok: true, rows: [row('hot.md')], next: null })
    await flushPromises()
    expect(historyRows()).toHaveLength(1)
    expect(historyRows()[0].textContent).toContain('gotchas/shared.md')
  })
})

describe('what the first pass missed', () => {
  it('a page written from its newest versions is not counted as left', async () => {
    status = statusOf({ held: [held('a.md')] })
    api.memoryHistoryRestoreMemory.mockResolvedValueOnce({
      ok: true,
      written: [{ path: 'learning.md', broughtBack: 4 }],
      left: [{ path: 'learning.md', why: 'too-many-versions' }]
    })
    await history()
    await press(q('[data-testid="history-held"] [data-act="restore-all"]'))
    expect(said()).toContain('1 page restored')
    expect(said()).not.toContain('left as')
    expect(said()).toContain('500')
  })

  it('opening the history does not drop a question on its way', async () => {
    exists = false
    status = statusOf({ held: lost(1) })
    const answer = deferred<Obj>()
    api.memoryHistoryRestoreMemory.mockReturnValueOnce(answer.promise)
    await pane()
    await press(q('[data-act="restore-all"]'))
    await press(button())
    answer.answer({
      ok: false,
      why: 'confirm',
      token: 't',
      would: [{ path: 'hot.md', what: 'bring-back' }],
      source: source({ projectKnown: false })
    })
    await flushPromises()
    expect(asked()).toContain('hot.md')
  })

  it('keeps the hundreds already on screen after a restore', async () => {
    next = 'abc:100'
    await history()
    await press(q('[data-act="more"]'))
    expect(historyRows()).toHaveLength(2)
    const pressed = restoreOf(1)!
    pressed.focus()
    await press(pressed)
    expect(historyRows()).toHaveLength(2)
    // The row is the same one still, so the keyboard has not moved.
    expect(document.activeElement).toBe(pressed)
  })

  it('the keyboard stays in the pane when the button it is on goes', async () => {
    status = statusOf({ held: [held('a.md')] })
    next = 'abc:100'
    const w = await history()
    const inPane = (): boolean => w.element.contains(document.activeElement)
    const from = async (sel: string): Promise<void> => {
      ;(q(sel) as HTMLElement).focus()
      await press(q(sel))
    }
    await from('[data-act="more"]')
    expect(inPane()).toBe(true)
    await from('[data-act="accept-removal"]')
    expect(q('[data-act="accept-removal"]')).toBeNull()
    expect(inPane()).toBe(true)
    await from('[data-testid="memory-restore-said"] button[aria-label="Dismiss"]')
    expect(inPane()).toBe(true)
  })

  it('does not wait for the history to show a memory that is there', async () => {
    api.memoryHistoryStatus.mockReturnValueOnce(new Promise(() => undefined))
    const w = await pane()
    expect(w.text()).toContain('Old note')
  })
})

describe('what the running app showed', () => {
  it('names the pages written before it says what was left', async () => {
    status = statusOf({ held: [held('pages/a.md')] })
    api.memoryHistoryRestoreMemory.mockResolvedValueOnce({
      ok: true,
      written: [{ path: 'pages/written.md' }],
      left: [{ path: 'pages/blocked.md', why: 'in-the-way' }]
    })
    await history()
    await press(q('[data-testid="history-held"] [data-act="restore-all"]'))
    const text = said()
    expect(text.indexOf('pages/written.md')).toBeGreaterThan(text.indexOf('1 page restored'))
    expect(text.indexOf('pages/written.md')).toBeLessThan(text.indexOf('left as it is'))
    expect(text.indexOf('left as it is')).toBeLessThan(text.indexOf('pages/blocked.md'))
  })

  it('says why a save failed without the path the system error carries', async () => {
    status = statusOf({
      lastFailure: {
        at: NOW,
        message: "EACCES: permission denied, open '/home/example/.harnu/history/a.git/x.tmp'"
      }
    })
    await history()
    const line = q('[data-testid="history-state"]')!.textContent!
    expect(line).toContain('The last save failed: no permission to write the history.')
    expect(line).not.toContain('/home/')
  })
})

// ---- Delta 1 ----------------------------------------------------------------------

/** A mouse press: `detail` is 2 for the second click of a double-click, 0 for a key. */
async function click(el: Element | null | undefined, detail = 1, [x, y] = [0, 0]): Promise<void> {
  expect(el, 'the button to press').toBeTruthy()
  tick()
  el!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail, clientX: x, clientY: y }))
  await flushPromises()
}

const restoreRow = (page = 'hot.md', over: Obj = {}): Obj =>
  row(page, 'changed', today(10, 0), { restored: true, commit: 'r1', ...over })

/** A restore of `hot.md` puts its own row on top, as the core's history does. */
function restoreAddsItsRow(): void {
  api.memoryHistoryRestorePage.mockImplementation(async (_: Obj, req: Obj) => {
    rows = [restoreRow(req.page as string), ...rows]
    return { ok: true, written: true }
  })
}

const calls = (): number => api.memoryHistoryRestorePage.mock.calls.length

describe('a second click does not undo a restore (M1)', () => {
  it('no button that writes takes the second click of a double-click', async () => {
    status = statusOf({ held: [held('a.md')] })
    api.memoryHistoryRestorePage.mockResolvedValue({
      ok: false,
      why: 'confirm',
      token: 't',
      newest: false,
      linesLost: 1,
      source: source()
    })
    await history()
    await click(restoreOf(), 2)
    await click(q('[data-testid="history-held"] [data-act="restore-all"]'), 2)
    await click(q('[data-testid="history-held"] [data-act="accept-removal"]'), 2)
    expect(calls()).toBe(0)
    expect(api.memoryHistoryRestoreMemory).not.toHaveBeenCalled()
    expect(api.memoryHistoryAcceptRemoval).not.toHaveBeenCalled()

    await click(restoreOf())
    await click(inAsk('confirm'), 2)
    expect(calls()).toBe(1)
  })

  it('nor do the empty pane offer and Try again', async () => {
    exists = false
    status = statusOf({ held: [held('a.md')] })
    api.memoryHistoryRestoreMemory.mockResolvedValue({ ok: false, why: 'busy' })
    await pane()
    await click(q('[data-act="restore-all"]'), 2)
    expect(api.memoryHistoryRestoreMemory).not.toHaveBeenCalled()
    await click(q('[data-act="restore-all"]'))
    await click(q('[data-testid="memory-restore-said"] [data-act="try-again"]'), 2)
    expect(api.memoryHistoryRestoreMemory).toHaveBeenCalledTimes(1)
  })

  it('the restore is a row of its own, and says restored', async () => {
    restoreAddsItsRow()
    await history()
    await click(restoreOf())
    expect(historyRows()[0].textContent).toContain('restored')
    expect(historyRows()[0].textContent).not.toContain('changed')
    i18n.global.locale.value = 'pt-BR'
    await flushPromises()
    expect(historyRows()[0].textContent).toContain('restaurada')
  })

  it('at 250, 600 and 2,100 ms on the same spot, nothing is undone without asking', async () => {
    restoreAddsItsRow()
    await history()
    await click(restoreOf(0))
    for (const [after, detail] of [
      [250, 2],
      [600, 1],
      [2100, 1]
    ]) {
      vi.setSystemTime(NOW.getTime() + after)
      await click(restoreOf(0), detail)
      expect(calls(), `a press after ${after} ms`).toBe(1)
    }
    expect(asked()).toContain('Undo the restore?')
    expect(asked()).toContain(
      'hot.md goes back to how it was before the change made today at 10:00.'
    )
    await click(inAsk('cancel'))
    expect(calls()).toBe(1)
    await click(restoreOf(0))
    await click(inAsk('confirm'))
    expect(calls()).toBe(2)
    expect(api.memoryHistoryRestorePage.mock.calls[1][1]).toMatchObject({ commit: 'r1' })
  })

  const twoRows = (): void => {
    rows = [row('a.md'), row('b.md', 'changed', today(9, 30))]
    restoreAddsItsRow()
  }

  it('the same spot takes no pointer press for two seconds after a restore', async () => {
    twoRows()
    await history()
    await click(restoreOf(1), 1, [300, 120])
    // Where b was, a is now.
    vi.setSystemTime(NOW.getTime() + 1200)
    await click(restoreOf(1), 1, [303, 118])
    expect(calls()).toBe(1)
    vi.setSystemTime(NOW.getTime() + 2500)
    await click(restoreOf(1), 1, [300, 120])
    expect(calls()).toBe(2)
  })

  it('a press anywhere else counts at once', async () => {
    twoRows()
    await history()
    await click(restoreOf(1), 1, [300, 120])
    vi.setSystemTime(NOW.getTime() + 100)
    await click(restoreOf(2), 1, [300, 160])
    expect(calls()).toBe(2)
  })

  it('a press that only asked guards no spot', async () => {
    api.memoryHistoryRestorePage.mockResolvedValue({
      ok: false,
      why: 'confirm',
      token: 't',
      newest: false,
      linesLost: 1,
      source: source()
    })
    await history()
    await click(restoreOf(), 1, [300, 120])
    await click(inAsk('cancel'), 1, [500, 400])
    await click(restoreOf(), 1, [300, 120])
    expect(calls()).toBe(2)
  })

  it('the spot of a yes, of Try again and of Accept removal is guarded as a row one is', async () => {
    // Each on a spot of its own: what one notes must not stand in for another.
    const after = async (ms: number, spot: number[]): Promise<void> => {
      vi.setSystemTime(Date.now() + ms)
      await click(restoreOf(), 1, spot)
    }
    status = statusOf({ held: [held('a.md')] })
    api.memoryHistoryRestorePage
      .mockResolvedValueOnce({
        ok: false,
        why: 'confirm',
        token: 't',
        newest: false,
        linesLost: 1,
        source: source()
      })
      .mockResolvedValueOnce({ ok: true, written: true })
      .mockResolvedValueOnce({ ok: false, why: 'busy' })
    await history()

    await click(restoreOf(), 1, [10, 10])
    await click(inAsk('confirm'), 1, [300, 120])
    await after(500, [300, 120])
    expect(calls(), 'after a yes').toBe(2)

    await after(2500, [40, 40])
    expect(calls()).toBe(3)
    await click(q('[data-testid="memory-restore-said"] [data-act="try-again"]'), 1, [300, 200])
    await after(500, [300, 200])
    expect(calls(), 'after Try again').toBe(4)

    vi.setSystemTime(Date.now() + 2500)
    await click(q('[data-testid="history-held"] [data-act="accept-removal"]'), 1, [500, 90])
    await after(500, [500, 90])
    expect(api.memoryHistoryAcceptRemoval).toHaveBeenCalledTimes(1)
    expect(calls(), 'after Accept removal').toBe(4)
  })

  it('a key acts on the button it is on, however the rows moved', async () => {
    rows = [row('a.md'), row('b.md', 'changed', today(9, 30))]
    restoreAddsItsRow()
    await history()
    await click(restoreOf(1))
    await click(restoreOf(2), 0)
    expect(calls()).toBe(2)
  })
})

describe('the empty pane offers only what a press brings back (M2)', () => {
  beforeEach(() => {
    exists = false
  })

  it('counts the held pages, not every page of the history', async () => {
    status = statusOf({ pages: 5, held: [held('hot.md'), held('decisions.md')] })
    const w = await pane()
    expect(w.text()).toContain('The history holds 2 pages')
  })

  it('says removed pages are in the history, with one button that opens it', async () => {
    status = statusOf({ pages: 4, held: [] })
    rows = [row('hot.md', 'removed'), row('decisions.md', 'removed')]
    const w = await pane()
    expect(q('[data-act="restore-all"]')).toBeNull()
    expect(w.text()).toContain('The history has pages that were removed.')
    await click(q('[data-act="open-history"]'))
    expect(view()).not.toBeNull()
  })

  it('says neither for cards, or for a page that came back', async () => {
    status = statusOf({ pages: 5, held: [] })
    rows = [
      row('roadmap/T1-card.md', 'removed'),
      row('hot.md', 'added', today(9, 50)),
      row('hot.md', 'removed', today(9, 41))
    ]
    const w = await pane()
    expect(q('[data-act="restore-all"]')).toBeNull()
    expect(q('[data-act="open-history"]')).toBeNull()
    expect(w.text()).not.toContain('history')
  })
})

describe('why a save failed, in words (M3)', () => {
  const git = (last: string): string =>
    'Command failed: git --git-dir=/home/example/.harnu/history/a.git -c core.hooksPath=/dev/null hash-object -w --stdin-paths\n' +
    last +
    '\n'

  async function line(message: string): Promise<string> {
    status = statusOf({ lastFailure: { at: NOW.getTime(), message } })
    await history()
    const said = text('[data-testid="history-state"]')
    expect(said).not.toContain('Command failed')
    expect(said).not.toContain('--git-dir')
    expect(said).not.toContain('/home/')
    expect(said).not.toContain('Users')
    return said
  }

  it.each([
    [
      'no permission',
      git(
        'error: insufficient permission for adding an object to repository database /home/example/.harnu/history/a.git/objects\nfatal: Unable to add pages/a.md to database'
      ),
      'no permission to write the history. Check who may write to .harnu in your home folder'
    ],
    [
      'a full disk',
      git('fatal: unable to write file: No space left on device'),
      'the disk is full. Free some space'
    ],
    [
      'a lock left behind',
      git("fatal: Unable to create '/home/example/.harnu/history/a.git/index.lock': File exists."),
      'a lock was left behind. Wait a few minutes'
    ],
    ['git not found', 'spawn git ENOENT', 'git was not found. Install it'],
    [
      "a full disk, in git's other words",
      git("fatal: sha1 file '<stdout>' write error. Out of diskspace"),
      'the disk is full. Free some space'
    ],
    [
      'another reason, as git says it',
      git("fatal: bad object 'HEAD' in /home/example/.harnu/history/a.git"),
      "bad object 'HEAD' in a.git"
    ],
    [
      'a Windows path',
      "fatal: cannot open 'C:\\Users\\example\\.harnu\\history\\a.git\\HEAD'",
      "cannot open 'HEAD'"
    ],
    ['nothing but the command', git(''), 'the history could not be written']
  ])('%s', async (_, message, words) => {
    expect(await line(message)).toContain(words)
  })
})

describe('which version comes back is said (S2)', () => {
  it('names the date and time in the question and in the button', async () => {
    rows = [row('hot.md', 'changed', new Date(2026, 10, 3, 14, 2).getTime())]
    api.memoryHistoryRestorePage.mockResolvedValue({
      ok: false,
      why: 'confirm',
      token: 't',
      newest: false,
      linesLost: 2,
      source: source()
    })
    await history()
    const day = new Date(2026, 10, 3).toLocaleDateString('en', { dateStyle: 'medium' })
    expect(restoreOf()!.getAttribute('aria-label')).toBe(
      `Restore previous: hot.md, ${day} at 14:02`
    )
    await click(restoreOf())
    expect(asked()).toContain(`before the change made ${day} at 14:02.`)
    expect(asked()).toContain('2 lines of the current hot.md would go.')
  })
})

describe('what the planted faults got past (S3)', () => {
  it('Restore memory and Accept removal of every project act on every project', async () => {
    status = statusOf({ held: [held('a.md')] })
    api.memoryHistoryRestoreMemory.mockResolvedValue({ ok: true, written: [], left: [] })
    api.memoryHistoryAcceptRemoval.mockResolvedValue({ ok: true, outcome: 'committed' })
    await history()
    await scopeGlobal()
    await click(q('[data-testid="history-held"] [data-act="restore-all"]'))
    expect(api.memoryHistoryRestoreMemory.mock.calls[0][0]).toEqual({ global: true })
    await click(q('[data-testid="history-held"] [data-act="accept-removal"]'), 1, [200, 0])
    expect(api.memoryHistoryAcceptRemoval.mock.calls[0][0]).toEqual({ global: true })
  })

  it('Show older changes keeps the page filter', async () => {
    next = 'abc:100'
    await history()
    await click(q('[data-testid="history-row"] [data-act="filter"]'))
    await click(q('[data-act="more"]'))
    expect(api.memoryHistoryList.mock.calls.at(-1)![1]).toEqual({
      page: 'hot.md',
      cursor: 'abc:100'
    })
  })

  it('another folder closes the history', async () => {
    const w = await history()
    await w.setProps({ pane: { id: 'h1', type: 'memory', folder: '/work/other' } } as never)
    await flushPromises()
    expect(view()).toBeNull()
  })

  it('a tracked link colours the header button', async () => {
    status = statusOf({ notFollowed: { link: '.harnu', why: 'tracked' } })
    await pane()
    expect(button().className).toContain('text-warning')
  })

  it('without git the empty pane offers nothing', async () => {
    exists = false
    status = statusOf({ enabled: false, held: [held('a.md')] })
    await pane()
    expect(q('[data-act="restore-all"]')).toBeNull()
  })

  it('Accept removal with the folder gone does not say it was accepted', async () => {
    status = statusOf({ held: [held('a.md')] })
    api.memoryHistoryAcceptRemoval.mockResolvedValueOnce({ ok: true, outcome: 'missing' })
    await history()
    await click(q('[data-testid="history-held"] [data-act="accept-removal"]'))
    expect(said()).not.toContain('Removal accepted')
    expect(said()).toContain('The memory folder is missing')
  })
})

describe('the smaller findings', () => {
  it('day headings are eyebrows', async () => {
    await history()
    expect(q('[data-testid="history-day"]')!.classList).toContain('eyebrow')
  })

  it('the list is read again when a question comes, so what caused it shows', async () => {
    api.memoryHistoryRestorePage.mockResolvedValue({
      ok: false,
      why: 'confirm',
      token: 't',
      newest: false,
      linesLost: 1,
      source: source()
    })
    await history()
    const before = api.memoryHistoryList.mock.calls.length
    await click(restoreOf())
    expect(api.memoryHistoryList.mock.calls.length).toBeGreaterThan(before)
    expect(asked()).not.toBe('')
  })

  it('the header button warns for pages held in the memory of every project', async () => {
    api.memoryHistoryStatus.mockImplementation(async (scope: Obj) => ({
      ok: true,
      status: statusOf(scope.global ? { held: [held('rule-a.md')] } : {})
    }))
    await pane()
    expect(button().className).toContain('text-warning')
    expect(button().getAttribute('title')).toBe('History: 1 page of every project disappeared')
  })

  it('the place a restore is told in is there before it speaks', async () => {
    await history()
    const live = q('[data-testid="memory-restore-live"]')!
    expect(live.getAttribute('role')).toBe('status')
    await click(restoreOf())
    expect(q('[data-testid="memory-restore-live"]')).toBe(live)
    expect(live.textContent).toContain('Restored hot.md')
  })
})

describe('Accept removal accepts what was shown (S1)', () => {
  const accept = (): HTMLElement | null =>
    q('[data-testid="history-held"] [data-act="accept-removal"]')

  it('says how many pages, and sends the token of what is shown', async () => {
    status = statusOf({ held: [held('a.md'), held('b.md')], heldToken: 'seen-2' })
    await history()
    expect(accept()!.textContent).toContain('Accept removal of 2 pages')
    await click(accept())
    expect(api.memoryHistoryAcceptRemoval.mock.calls[0]).toEqual([{ folder: REPO }, 'seen-2'])
  })

  it('when more went, shows the new number and waits for a new press', async () => {
    status = statusOf({ held: [held('a.md')], heldToken: 'seen-1' })
    api.memoryHistoryAcceptRemoval.mockImplementationOnce(async () => {
      status = statusOf({
        held: [held('a.md'), held('b.md'), held('c.md')],
        heldToken: 'seen-3'
      })
      return { ok: false, why: 'confirm', token: 'seen-3', would: [] }
    })
    await history()
    await click(accept())
    expect(api.memoryHistoryAcceptRemoval).toHaveBeenCalledTimes(1)
    expect(said()).toContain('What is held changed, so nothing was accepted.')
    expect(said()).not.toContain('Removal accepted')
    expect(asked()).toBe('')
    expect(accept()!.textContent).toContain('Accept removal of 3 pages')
    await click(accept())
    expect(api.memoryHistoryAcceptRemoval.mock.calls[1][1]).toBe('seen-3')
  })
})
