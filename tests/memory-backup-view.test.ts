// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'

/**
 * Memory safe store S-5: Save backup, Restore from backup and Clear history in the Memory pane. The
 * calls are faked with the shapes the history handlers answer with; every name is invented.
 */

const REPO = '/home/user/example-web'

type Obj = Record<string, unknown>

const statusOf = (over: Obj = {}): Obj => ({
  enabled: true,
  folderMissing: false,
  lastSnapshotAt: Date.now(),
  lastFailure: null,
  pages: 3,
  held: [],
  leftOut: [],
  notFollowed: null,
  projectKnown: true,
  setAside: null,
  ...over
})

let status: Obj
let exists: boolean
let api: Record<string, ReturnType<typeof vi.fn>>
let wrappers: VueWrapper[] = []

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  i18n.global.locale.value = 'en'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 12, 10, 0))
  status = statusOf()
  exists = true
  const off = (): (() => void) => () => undefined
  api = {
    memoryRead: vi.fn(async () => ({
      ok: true,
      data: exists
        ? { exists: true, hot: '# Note', decisions: '# Decisions', timeline: [], index: null }
        : { exists: false, hot: null, decisions: null, timeline: [], index: null }
    })),
    memoryHistoryStatus: vi.fn(async () => ({ ok: true, status: structuredClone(status) })),
    memoryHistoryList: vi.fn(async () => ({ ok: true, rows: [], next: null })),
    memoryHistoryRestoreMemory: vi.fn(async () => ({ ok: true, written: [], left: [] })),
    memoryBackupSave: vi.fn(async () => ({ ok: true, leftOut: [] })),
    memoryBackupLoad: vi.fn(async () => ({ ok: true, written: ['hot.md'], left: [] })),
    memoryHistoryClear: vi.fn(async (_: Obj, token?: string) =>
      token
        ? { ok: true }
        : {
            ok: false,
            why: 'confirm',
            token: 't-1',
            versions: 12,
            since: new Date(2026, 10, 1, 9, 30).getTime()
          }
    ),
    memoryProposals: vi.fn(async () => ({ ok: true, data: { parked: [], applied: [] } })),
    onMemoryProposalsChanged: vi.fn(off),
    memoryGlobalList: vi.fn(async () => ({ ok: true, data: { pending: [], accepted: [] } })),
    onMemoryGlobalChanged: vi.fn(off),
    memoryConsolidationView: vi.fn(async () => ({ ok: false, code: 'outside-roots' })),
    memoryImport: vi.fn(async () => ({ ok: true, checkout: REPO, state: { phase: 'idle' } })),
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

async function pane(): Promise<void> {
  wrappers.push(
    mount(MemoryPane, {
      props: { pane: { id: 'h1', type: 'memory', folder: REPO }, worktreePath: REPO } as never,
      global: { plugins: [i18n] },
      attachTo: document.body
    })
  )
  await flushPromises()
}

const press = async (el: Element | null | undefined, detail = 0): Promise<void> => {
  expect(el, 'the button to press').toBeTruthy()
  vi.setSystemTime(Date.now() + 1)
  el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }))
  await flushPromises()
}

const q = (sel: string): HTMLElement | null => document.body.querySelector(sel)
const text = (sel: string): string => (q(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const act = (name: string): HTMLElement | null => q(`[data-act="backup-${name}"]`)
const said = (): string => text('[data-testid="memory-restore-said"]')
const asked = (): string => text('[data-testid="memory-restore-ask"]')
const inAsk = (name: string): HTMLElement | null =>
  q(`[data-testid="memory-restore-ask"] [data-act="${name}"]`)

async function history(): Promise<void> {
  await pane()
  await press(q('[data-testid="memory-history-button"]'))
}

/** The words on a button, without the label that is hidden while it is not working. */
const label = (name: string): string =>
  [...act(name)!.querySelectorAll('span.col-start-1:not(.invisible)')]
    .map((s) => s.textContent?.trim())
    .join('')

describe('the foot of the history', () => {
  it('has the three buttons, in the pane foot, each in words', async () => {
    await history()
    expect([label('save'), label('load'), label('clear')]).toEqual([
      'Save backup…',
      'Restore from backup…',
      'Clear history…'
    ])
    expect(q('[data-testid="memory-history"] [data-testid="memory-backup"]')).toBeNull()
    expect(act('save')!.getAttribute('title')).toContain('every kept version')
    await press(q('[data-testid="memory-history-button"]'))
    expect(q('[data-testid="memory-backup"]')).toBeNull()
  })

  it('has none without git', async () => {
    status = statusOf({ enabled: false })
    await history()
    expect(q('[data-testid="memory-backup"]')).toBeNull()
  })

  it('acts on the scope the list is of', async () => {
    await history()
    await press(act('save'))
    expect(api.memoryBackupSave).toHaveBeenLastCalledWith({ folder: REPO }, 'Save memory backup')
    await press(document.body.querySelectorAll('[data-testid="history-scope"] button')[1])
    await press(act('load'))
    expect(api.memoryBackupLoad).toHaveBeenLastCalledWith(
      { global: true },
      'Choose a memory backup',
      undefined
    )
  })

  it('says it is saving, takes no second press, and says how it ended', async () => {
    let answer!: (value: Obj) => void
    api.memoryBackupSave.mockImplementation(() => new Promise((r) => (answer = r)))
    await history()
    await press(act('save'))
    expect(label('save')).toBe('Saving backup…')
    for (const name of ['save', 'load', 'clear']) {
      expect(act(name)!.getAttribute('aria-disabled'), name).toBe('true')
      await press(act(name))
    }
    expect(api.memoryBackupSave).toHaveBeenCalledTimes(1)
    expect(api.memoryBackupLoad).not.toHaveBeenCalled()
    answer({ ok: true, leftOut: [{ path: 'pages/huge.md', why: 'too-big' }] })
    await flushPromises()
    expect(said()).toContain('Backup saved')
    expect(said()).toContain('Left out of the backup: pages/huge.md (over 20 MB).')
    expect(label('save')).toBe('Save backup…')
  })

  it('says nothing when the file dialog is closed', async () => {
    api.memoryBackupSave.mockResolvedValue({ ok: true, canceled: true })
    api.memoryBackupLoad.mockResolvedValue({ ok: true, canceled: true })
    await history()
    await press(act('save'))
    expect(said()).toBe('')
    await press(act('load'))
    expect(said()).toBe('')
  })

  const pointer = async (el: Element, x: number, y: number): Promise<void> => {
    vi.setSystemTime(Date.now() + 1)
    const init = { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y }
    el.dispatchEvent(new MouseEvent('click', init))
    await flushPromises()
  }

  it('takes no pointer press on the spot where a write has just been pressed', async () => {
    await history()
    await press(act('clear'))
    await pointer(inAsk('confirm')!, 40, 600)
    await pointer(act('save')!, 40, 600)
    expect(api.memoryBackupSave).not.toHaveBeenCalled()
    await pointer(act('save')!, 140, 600)
    expect(api.memoryBackupSave).toHaveBeenCalledTimes(1)
  })

  it('takes the same spot again after a file dialog that was only closed', async () => {
    api.memoryBackupSave.mockResolvedValue({ ok: true, canceled: true })
    await history()
    await pointer(act('save')!, 40, 600)
    await pointer(act('save')!, 40, 600)
    expect(api.memoryBackupSave).toHaveBeenCalledTimes(2)
  })

  it('does not take the second click of a double-click', async () => {
    await history()
    await press(act('save'), 2)
    expect(api.memoryBackupSave).not.toHaveBeenCalled()
  })

  it('says in the Clear question where an older history kept apart stays, only then', async () => {
    const asks = (apart: Obj | null): void => {
      api.memoryHistoryClear.mockResolvedValue({
        ok: false,
        why: 'confirm',
        token: 't-1',
        versions: 2,
        since: new Date(2026, 10, 1, 9, 30).getTime(),
        apart
      })
    }
    asks(null)
    await history()
    await press(act('clear'))
    expect(asked()).not.toContain('kept apart')
    await press(inAsk('cancel'))

    asks({ count: 1, path: '~/.harnu/history/example-web.aside-1.git' })
    await press(act('clear'))
    expect(asked()).toContain(
      'An older history kept apart stays on disk, in ~/.harnu/history/example-web.aside-1.git.'
    )
    await press(inAsk('cancel'))

    asks({ count: 2, path: '~/.harnu/history' })
    await press(act('clear'))
    expect(asked()).toContain('2 older histories kept apart stay on disk, in ~/.harnu/history.')
  })

  it('asks before it clears, naming what is lost, and keeps to a no', async () => {
    await history()
    await press(act('clear'))
    expect(asked()).toContain("Clear this project's history?")
    expect(asked()).toContain('A backup file you saved before still holds the old text.')
    expect(asked()).toContain('12 saved versions, the oldest from Nov 1, 2026 at 09:30')
    await press(inAsk('cancel'))
    expect(api.memoryHistoryClear).toHaveBeenCalledTimes(1)

    await press(act('clear'))
    await press(inAsk('confirm'))
    expect(api.memoryHistoryClear).toHaveBeenLastCalledWith({ folder: REPO }, 't-1')
    expect(said()).toContain('History cleared')
  })

  it.each([
    ['a page is held', { held: [{ path: 'hot.md', why: 'missing', commit: 'c0' }] }],
    ['the folder is missing', { folderMissing: true }]
  ])('does not clear while %s, and says why on the button', async (_, over) => {
    status = statusOf(over)
    await history()
    expect(act('clear')!.getAttribute('aria-disabled')).toBe('true')
    expect(act('clear')!.getAttribute('title')).toContain("You can't clear it while")
    // Not `disabled`: the keyboard reaches it, and hears why.
    expect(act('clear')!.hasAttribute('disabled')).toBe(false)
    await press(act('clear'))
    expect(api.memoryHistoryClear).not.toHaveBeenCalled()
    expect(act('save')!.getAttribute('aria-disabled')).toBeNull()
  })

  it('asks before it loads another project’s backup', async () => {
    api.memoryBackupLoad.mockImplementation(async (_: Obj, __: string, token?: string) =>
      token
        ? { ok: true, written: ['hot.md'], left: [{ path: 'decisions.md', why: 'there' }] }
        : {
            ok: false,
            why: 'confirm',
            token: 't-2',
            would: [{ path: 'hot.md', what: 'bring-back' }],
            source: { projectKnown: false, setAside: null, checkout: REPO }
          }
    )
    await history()
    await press(act('load'))
    expect(asked()).toContain("may be another project's")
    expect(asked()).toContain('These pages would come back:')
    // One wording: the head says it, and the lines are the names.
    const names = [...document.body.querySelectorAll('[data-testid="memory-restore-ask"] li')]
    expect(names.map((li) => li.textContent?.trim())).toEqual(['hot.md'])
    await press(inAsk('confirm'))
    expect(api.memoryBackupLoad).toHaveBeenLastCalledWith(
      { folder: REPO },
      'Choose a memory backup',
      't-2'
    )
    expect(said()).toContain('1 page brought back from the backup')
    expect(said()).toContain('1 page was left as it is:')
    expect(said()).toContain('decisions.md: a page with other text stands there.')
  })

  it.each([
    ['not-backup', 'That file is not a memory backup.'],
    ['newer', 'Update Harnu'],
    ['damaged', 'cut short or damaged'],
    ['too-big', 'That backup is too big to restore.'],
    ['file-unreadable', "couldn't be read"],
    ['disk-full', 'The disk is full'],
    ['write-failed', "Couldn't finish restoring."],
    ['no-git', 'git is not installed'],
    ['busy', 'busy with another save or restore']
  ])('says in words why a file was not loaded: %s', async (why, words) => {
    api.memoryBackupLoad.mockResolvedValue({ ok: false, why })
    await history()
    await press(act('load'))
    expect(said()).toContain(words)
    expect(q('[data-testid="memory-restore-said"]')!.getAttribute('role')).toBe('alert')
    expect(q('[data-testid="memory-restore-said"] [data-act="try-again"]')).toBeTruthy()
  })

  it('says why a backup in another git format cannot be joined, with no Try again', async () => {
    api.memoryBackupLoad.mockResolvedValue({ ok: false, why: 'other-format' })
    await history()
    await press(act('load'))
    expect(said()).toContain(
      'This backup was made with another git format and cannot be joined with this history.'
    )
    expect(said()).toContain('no history yet')
    expect(q('[data-testid="memory-restore-said"] [data-act="try-again"]')).toBeNull()
  })

  it.each([
    [0, null],
    [1, '1 page cannot be read now and will not be in the new history.'],
    [2, '2 pages cannot be read now and will not be in the new history.']
  ])('says in the Clear question how many pages cannot be read: %s', async (count, sentence) => {
    api.memoryHistoryClear.mockResolvedValue({
      ok: false,
      why: 'confirm',
      token: 't-1',
      versions: 3,
      since: Date.now(),
      unreadable: count
    })
    await history()
    await press(act('clear'))
    if (sentence) expect(asked()).toContain(sentence)
    else expect(asked()).not.toContain('cannot be read')
  })

  it('turns Clear history off once a refusal told the pane the folder is gone', async () => {
    await history()
    api.memoryHistoryClear.mockImplementation(async () => {
      status = statusOf({ folderMissing: true })
      return { ok: false, why: 'held' }
    })
    expect(act('clear')!.getAttribute('aria-disabled')).toBeNull()
    await press(act('clear'))
    expect(act('clear')!.getAttribute('aria-disabled')).toBe('true')
  })

  it.each([
    [
      'too-big',
      'No backup was saved: this memory is too big to restore, so copy its folder to keep it.'
    ],
    [
      'history-too-big',
      'No backup was saved: the earlier versions make it over 1 GB, and Clear history removes them.'
    ]
  ])('says in one sentence why a backup too big to load was not saved: %s', async (why, words) => {
    api.memoryBackupSave.mockResolvedValue({ ok: false, why })
    await history()
    await press(act('save'))
    expect(said()).toContain(words.replace('’', "'"))
    expect(q('[data-testid="memory-restore-said"] [data-act="try-again"]')).toBeNull()
  })

  it.each([
    ['inside-memory', 'inside the memory'],
    ['disk-full', 'The disk is full'],
    ['save-failed', 'choose another place'],
    ['snapshot-failed', "couldn't save the current text first"]
  ])('says in words why a backup was not saved: %s', async (why, words) => {
    api.memoryBackupSave.mockResolvedValue({ ok: false, why })
    await history()
    await press(act('save'))
    expect(said()).toContain("Couldn't save the backup.")
    expect(said()).toContain(words)
  })
})

describe('the empty pane', () => {
  const load = (): HTMLElement | null => q('[data-testid="memory-body"] [data-act="backup-load"]')

  beforeEach(() => {
    exists = false
  })

  it('offers Restore from backup with no history at all', async () => {
    status = statusOf({ lastSnapshotAt: null, pages: 0 })
    await pane()
    await press(load())
    expect(api.memoryBackupLoad).toHaveBeenCalledWith(
      { folder: REPO },
      'Choose a memory backup',
      undefined
    )
    expect(q('[data-testid="memory-body"] [data-act="backup-save"]')).toBeNull()
  })

  it('offers it beside Restore memory when the history holds pages', async () => {
    status = statusOf({ held: [{ path: 'hot.md', why: 'missing', commit: 'c0' }] })
    await pane()
    const row = load()!.parentElement!
    expect(row.querySelector('[data-act="restore-all"]')).toBeTruthy()
  })

  it('takes no pointer press for Restore memory on a spot that has just written', async () => {
    status = statusOf({ held: [{ path: 'hot.md', why: 'missing', commit: 'c0' }] })
    await pane()
    const restore = (): Element => q('[data-testid="memory-body"] [data-act="restore-all"]')!
    const at = async (el: Element, x: number): Promise<void> => {
      vi.setSystemTime(Date.now() + 1)
      const init = { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: 300 }
      el.dispatchEvent(new MouseEvent('click', init))
      await flushPromises()
    }
    await at(load()!, 40)
    await at(restore(), 40)
    expect(api.memoryHistoryRestoreMemory).not.toHaveBeenCalled()
    await at(restore(), 140)
    expect(api.memoryHistoryRestoreMemory).toHaveBeenCalledTimes(1)
  })

  it('does not offer it without git', async () => {
    status = statusOf({ enabled: false })
    await pane()
    expect(load()).toBeNull()
  })
})
