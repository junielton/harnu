// @vitest-environment jsdom
/**
 * The kept-sessions row of the Memory pane (design.md §6, AC-11): it shows only when something is
 * kept, Forget asks once, inline, and the two calls behind it reach the real prompt index. Invented
 * transcripts, real git repositories, a fake home.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

const host = vi.hoisted(() => ({
  userData: '',
  roots: [] as string[],
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>()
}))
vi.mock('electron', () => ({
  app: { getPath: () => host.userData },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: {
    handle: (channel: string, work: (event: unknown, args: unknown) => unknown): void => {
      host.handlers.set(channel, work)
    },
    on: (): void => {}
  },
  ipcRenderer: {
    invoke: async (channel: string, args: unknown) => host.handlers.get(channel)!({}, args),
    on: (): void => {},
    send: (): void => {}
  },
  contextBridge: { exposeInMainWorld: (): void => {} },
  webUtils: {},
  webFrame: {}
}))
vi.mock('@electron-toolkit/preload', () => ({ electronAPI: {} }))
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async () => []
}))
vi.mock('../src/main/user-projects', async (original) => ({
  ...(await original<object>()),
  readUserProjects: async () => ({
    projects: host.roots.map((root) => ({ path: root })),
    hiddenPaths: []
  })
}))

import { i18n } from '@renderer/i18n'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import MemoryKeptStrip from '../src/renderer/src/components/MemoryKeptStrip.vue'
import type { PromptIndex } from '../src/main/mcp/prompt-index'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const FOLDER = '/w/org-a/api-gateway'
const OTHER = '/w/org-a/example-web'

type Count = { ok: true; count: number | 'forgetting' } | { ok: false; code: string }
type Forgot = { ok: true; count: number | null } | { ok: false; code: string }

let count: ReturnType<typeof vi.fn<(folder: string, untilEnd?: boolean) => Promise<Count>>>
let forget: ReturnType<typeof vi.fn<(folder: string) => Promise<Forgot>>>
let wrapper: VueWrapper | null = null
let around: HTMLElement

beforeEach(() => {
  i18n.global.locale.value = 'en'
  count = vi.fn(async () => ({ ok: true as const, count: 3 }))
  forget = vi.fn(async () => ({ ok: true as const, count: 3 }))
  ;(window as unknown as { api: unknown }).api = {
    // Forwarded as given: a call with one argument is one for the test too.
    memoryKeptCount: (...args: [string, boolean?]) => count(...args),
    memoryKeptForget: (folder: string) => forget(folder)
  }
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  around?.remove()
})

/** Mounted as the pane's foot has it: a button of the list above, the import strip below. */
async function open(folder = FOLDER): Promise<VueWrapper> {
  around = document.createElement('div')
  around.innerHTML =
    '<div tabindex="-1"><button>a row of the list</button></div>' +
    '<div><div></div><div><button>Import older sessions</button></div></div>'
  document.body.append(around)
  wrapper = mount(MemoryKeptStrip, {
    props: { folder },
    global: { plugins: [i18n] },
    attachTo: around.lastElementChild!.firstElementChild as HTMLElement
  })
  await flushPromises()
  return wrapper
}

const row = (): boolean => wrapper!.find('[data-testid="memory-kept"]').exists()
const buttons = (): string[] => wrapper!.findAll('button').map((b) => b.text())
const button = (text: string) => wrapper!.findAll('button').find((b) => b.text() === text)!
const focused = (): string => (document.activeElement as HTMLElement).textContent!.trim()

async function press(text: string, detail = 1): Promise<void> {
  const found = button(text)
  ;(found.element as HTMLElement).focus()
  await found.trigger('click', { detail })
  await flushPromises()
}

/** The seconds the row says "Forgotten." before it goes. */
async function saidIt(): Promise<void> {
  await vi.advanceTimersByTimeAsync(4_000)
  await flushPromises()
}

/** A call that answers when the test says so. */
function held<T>(): { promise: Promise<T>; answer: (value: T) => void } {
  let answer!: (value: T) => void
  const promise = new Promise<T>((resolve) => (answer = resolve))
  return { promise, answer }
}

describe('the kept-sessions row', () => {
  it('shows only when something is kept', async () => {
    await open()
    expect(count).toHaveBeenCalledWith(FOLDER)
    expect(wrapper!.text()).toContain('Deleted text from 3 sessions is still searchable')
    expect(buttons()).toEqual(['Forget'])
    expect(button('Forget').attributes('title')).toBe('Erase the deleted text Harnu kept')

    count.mockResolvedValue({ ok: true, count: 0 })
    await wrapper!.setProps({ folder: OTHER })
    await flushPromises()
    expect(row()).toBe(false)
    expect(wrapper!.text()).toBe('')
  })

  it('counts one in the singular, in both languages', async () => {
    count.mockResolvedValue({ ok: true, count: 1 })
    await open()
    expect(wrapper!.text()).toContain('Deleted text from 1 session is still searchable')
    i18n.global.locale.value = 'pt-BR'
    await flushPromises()
    const one = ptBR.memoryPane.kept.row.split(' | ')[0]!.replace('{count}', '1')
    expect(wrapper!.text()).toContain(one)
  })

  it('shows nothing while it counts, nor when the count fails or is refused', async () => {
    const slow = held<Count>()
    count.mockReturnValueOnce(slow.promise)
    await open()
    expect(row()).toBe(false)
    slow.answer({ ok: true, count: 2 })
    await flushPromises()
    expect(row()).toBe(true)

    count.mockRejectedValueOnce(new Error('the switch cannot be read'))
    await wrapper!.setProps({ folder: OTHER })
    await flushPromises()
    expect(row()).toBe(false)

    count.mockResolvedValueOnce({ ok: false, code: 'outside-roots' })
    await wrapper!.setProps({ folder: FOLDER })
    await flushPromises()
    expect(row()).toBe(false)
  })

  it('drops a count that arrives for a folder the person has left', async () => {
    const slow = held<Count>()
    count.mockReturnValueOnce(slow.promise)
    await open()
    count.mockResolvedValue({ ok: true, count: 0 })
    await wrapper!.setProps({ folder: OTHER })
    await flushPromises()
    slow.answer({ ok: true, count: 7 })
    await flushPromises()
    expect(row()).toBe(false)
  })

  it('takes no second Forget for another folder: the row is its own again', async () => {
    await open()
    await press('Forget')
    await wrapper!.setProps({ folder: OTHER })
    await flushPromises()
    expect(buttons()).toEqual(['Forget'])
    expect(wrapper!.text()).toContain('still searchable')
    expect(forget).not.toHaveBeenCalled()
  })
})

describe('the word of a Forget', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

  const word = () => wrapper!.find('[data-testid="memory-kept-done"]')

  it('stands in the row in the place of the question, then the row goes', async () => {
    await open()
    await press('Forget')
    await press('Forget')
    expect(row()).toBe(true)
    expect(word().text()).toBe('Forgotten.')
    // Held, so nothing moves and nothing under it can be pressed.
    expect(wrapper!.find('[data-testid="memory-kept-ask"]').classes()).toContain('invisible')
    // The live region says it: the word on screen is not said twice.
    expect(word().attributes('aria-hidden')).toBe('true')
    expect(wrapper!.find('[aria-live="polite"]').text()).toBe('Forgotten.')
    expect(focused()).toBe('Import older sessions')
    await vi.advanceTimersByTimeAsync(3_900)
    expect(row()).toBe(true)
    await saidIt()
    expect(row()).toBe(false)
  })

  it('is not carried to another folder', async () => {
    await open()
    await press('Forget')
    await press('Forget')
    await wrapper!.setProps({ folder: OTHER })
    await flushPromises()
    expect(word().exists()).toBe(false)
    await press('Forget')
    await saidIt()
    expect(row()).toBe(true)
  })
})

describe('Forget on the row', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

  it('asks once, inline, before it calls, and says what is erased', async () => {
    await open()
    await press('Forget')
    expect(forget).not.toHaveBeenCalled()
    // Only what was deleted: a session that lost one prompt keeps its others.
    expect(wrapper!.text()).toContain(
      "Forget it? The deleted prompts, Claude's replies and command output from these sessions are erased for good. Session summaries and “Where we left off” stay, and can quote a reply."
    )
    expect(buttons()).toEqual(['Forget', 'Cancel'])
    expect(focused()).toBe('Cancel')
    // Each button is described by the question it answers.
    for (const b of wrapper!.findAll('button')) {
      const described = document.getElementById(b.attributes('aria-describedby')!)!
      expect(described.textContent).toContain('erased for good')
    }
    i18n.global.locale.value = 'pt-BR'
    await flushPromises()
    expect(wrapper!.text()).toContain(ptBR.memoryPane.kept.confirm.split(' | ')[1]!)
  })

  it('asks about one session in the singular', async () => {
    count.mockResolvedValue({ ok: true, count: 1 })
    await open()
    await press('Forget')
    expect(wrapper!.text()).toContain('from this session are erased')
  })

  // The region is there before the row and stays after it: success is the one thing no row says.
  it('tells a screen reader what happens, success included', async () => {
    const slow = held<Count>()
    count.mockReturnValueOnce(slow.promise)
    await open()
    const region = wrapper!.find('[aria-live="polite"]').element
    expect(region.textContent).toBe('')
    slow.answer({ ok: true, count: 3 })
    await flushPromises()
    forget.mockResolvedValueOnce({ ok: false, code: 'outside-roots' })
    await press('Forget')
    await press('Forget')
    expect(region.textContent).toBe("Couldn't forget. Try again.")
    await press('Forget')
    await press('Forget')
    await saidIt()
    expect(row()).toBe(false)
    expect(region.isConnected).toBe(true)
    expect(region.textContent).toBe('Forgotten.')
    expect(wrapper!.findAll('[aria-live]')).toHaveLength(1)

    await wrapper!.setProps({ folder: OTHER })
    await flushPromises()
    expect(region.textContent).toBe('')
  })

  it('moves the focus without scrolling to it', async () => {
    await open()
    const next = around.lastElementChild!.lastElementChild!.querySelector('button')!
    const focus = vi.spyOn(next, 'focus')
    await press('Forget')
    await press('Forget')
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('goes back on Cancel and on Esc, with the focus on Forget, and calls nothing', async () => {
    await open()
    await press('Forget')
    await press('Cancel')
    expect(buttons()).toEqual(['Forget'])
    expect(focused()).toBe('Forget')

    await press('Forget')
    const outside = vi.fn()
    document.addEventListener('keydown', outside)
    await button('Cancel').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(buttons()).toEqual(['Forget'])
    expect(focused()).toBe('Forget')
    // Esc answered the question, so nothing around the row takes it as its own.
    expect(outside).not.toHaveBeenCalled()
    await button('Forget').trigger('keydown', { key: 'Escape' })
    expect(outside).toHaveBeenCalledTimes(1)
    document.removeEventListener('keydown', outside)
    expect(forget).not.toHaveBeenCalled()
  })

  it('forgets once, holds both buttons, then the row goes and the focus stays in the foot', async () => {
    const slow = held<Forgot>()
    forget.mockReturnValue(slow.promise)
    await open()
    await press('Forget')
    await press('Forget')
    expect(forget).toHaveBeenCalledTimes(1)
    expect(forget).toHaveBeenCalledWith(FOLDER)
    expect(wrapper!.text()).toContain('Forgetting…')
    expect(buttons()).toEqual(['Forget', 'Cancel'])
    for (const b of wrapper!.findAll('button')) {
      expect(b.attributes('aria-disabled')).toBe('true')
      expect(b.attributes('disabled')).toBeUndefined()
    }
    expect(focused()).toBe('Forget')
    await press('Forget')
    await press('Cancel')
    await button('Cancel').trigger('keydown', { key: 'Escape' })
    expect(forget).toHaveBeenCalledTimes(1)
    expect(wrapper!.text()).toContain('Forgetting…')

    slow.answer({ ok: true, count: 3 })
    await flushPromises()
    await saidIt()
    expect(row()).toBe(false)
    expect(focused()).toBe('Import older sessions')
  })

  // A button far up the list would scroll it: the pane's own fallback is its scroll body.
  it('leaves the focus on the scroll body when no button follows the row', async () => {
    await open()
    around.lastElementChild!.lastElementChild!.remove()
    await press('Forget')
    await press('Forget')
    expect(document.activeElement).toBe(around.firstElementChild)
  })

  it('takes no focus it did not have when the row goes', async () => {
    const slow = held<Forgot>()
    forget.mockReturnValue(slow.promise)
    await open()
    await press('Forget')
    await press('Forget')
    ;(document.activeElement as HTMLElement).blur()
    slow.answer({ ok: true, count: 3 })
    await flushPromises()
    expect(document.activeElement).toBe(document.body)
  })

  it('takes no second click of a double-click', async () => {
    await open()
    await press('Forget')
    await press('Cancel', 2)
    expect(buttons()).toEqual(['Forget', 'Cancel'])
    await press('Forget', 2)
    expect(forget).not.toHaveBeenCalled()
  })

  it('says a failure and keeps the row, and can be pressed again', async () => {
    await open()
    for (const failure of [
      () => forget.mockRejectedValueOnce(new Error('the index keeps changing')),
      () => forget.mockResolvedValueOnce({ ok: false, code: 'outside-roots' })
    ]) {
      failure()
      await press('Forget')
      await press('Forget')
      expect(wrapper!.text()).toContain("Couldn't forget. Try again.")
      expect(buttons()).toEqual(['Forget'])
      expect(focused()).toBe('Forget')
    }
    await press('Forget')
    expect(wrapper!.text()).toContain('erased for good')
    await press('Forget')
    expect(forget).toHaveBeenCalledTimes(3)
    await saidIt()
    expect(row()).toBe(false)
  })

  // `null`: something could not be read, so Harnu cannot say all of it is gone.
  it('says that some text may remain when not every file could be read', async () => {
    forget.mockResolvedValueOnce({ ok: true, count: null })
    await open()
    await press('Forget')
    await press('Forget')
    expect(wrapper!.find('[data-testid="memory-kept"]').text()).toBe(
      "Harnu couldn't read every file, so some text may remain. Try again.Forget"
    )
    expect(focused()).toBe('Forget')
    i18n.global.locale.value = 'pt-BR'
    await flushPromises()
    expect(wrapper!.text()).toContain(ptBR.memoryPane.kept.partial)
    i18n.global.locale.value = 'en'
    await flushPromises()
    await press('Forget')
    await press('Forget')
    await saidIt()
    expect(row()).toBe(false)
  })

  it('drops the answer to a Forget of a folder the person has left', async () => {
    const slow = held<Forgot>()
    forget.mockReturnValue(slow.promise)
    await open()
    await press('Forget')
    await press('Forget')
    count.mockResolvedValue({ ok: true, count: 2 })
    await wrapper!.setProps({ folder: OTHER })
    await flushPromises()
    slow.answer({ ok: true, count: 3 })
    await flushPromises()
    expect(wrapper!.text()).toContain('Deleted text from 2 sessions is still searchable')
    expect(buttons()).toEqual(['Forget'])
  })
})

describe('a Forget that has not answered', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

  async function waiting(): Promise<(value: Forgot) => void> {
    const slow = held<Forgot>()
    forget.mockReturnValue(slow.promise)
    await open()
    await press('Forget')
    await press('Forget')
    return slow.answer
  }

  async function pass(ms: number): Promise<void> {
    vi.advanceTimersByTime(ms)
    await flushPromises()
  }

  it('says after 30 s that it is still working, and lets the person leave', async () => {
    await waiting()
    await pass(29_999)
    expect(wrapper!.text()).toContain('Forgetting…')
    await pass(1)
    expect(wrapper!.text()).toContain('Still forgetting. You can close this; it goes on by itself.')
    expect(buttons()).toEqual(['Forget', 'Close'])
    expect(button('Forget').attributes('aria-disabled')).toBe('true')
    expect(button('Close').attributes('aria-disabled')).toBeUndefined()
    await press('Forget')
    expect(forget).toHaveBeenCalledTimes(1)
    await press('Close')
    expect(row()).toBe(false)
    expect(focused()).toBe('Import older sessions')
    expect(forget).toHaveBeenCalledTimes(1)
  })

  it('leaves on Esc too, and says when it is done', async () => {
    const answer = await waiting()
    await pass(30_000)
    await button('Close').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(row()).toBe(false)
    answer({ ok: true, count: 3 })
    await flushPromises()
    expect(row()).toBe(false)
    expect(wrapper!.find('[aria-live="polite"]').text()).toBe('Forgotten.')
  })

  it('brings the row back when the Forget that was left fails', async () => {
    const answer = await waiting()
    await pass(30_000)
    await press('Close')
    answer({ ok: false, code: 'outside-roots' })
    await flushPromises()
    expect(wrapper!.text()).toContain("Couldn't forget. Try again.")
    expect(buttons()).toEqual(['Forget'])
    expect(focused()).toBe('Import older sessions')
  })

  it('says nothing of it on another folder', async () => {
    await waiting()
    await wrapper!.setProps({ folder: OTHER })
    await flushPromises()
    await pass(60_000)
    expect(wrapper!.text()).toContain('Deleted text from 3 sessions is still searchable')
    expect(buttons()).toEqual(['Forget'])
  })
})

describe('a row mounted over a Forget that has run too long', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

  /** The first answer is "still forgetting"; the second is held until the Forget ends. */
  async function mounted(): Promise<(value: Count) => void> {
    const end = held<Count>()
    count.mockImplementation((_folder, untilEnd) =>
      untilEnd ? end.promise : Promise.resolve({ ok: true, count: 'forgetting' })
    )
    await open()
    return end.answer
  }

  it('comes back still forgetting, with Close, and starts no second Forget', async () => {
    await mounted()
    expect(wrapper!.text()).toContain('Still forgetting. You can close this; it goes on by itself.')
    expect(buttons()).toEqual(['Forget', 'Close'])
    expect(button('Forget').attributes('aria-disabled')).toBe('true')
    await press('Forget')
    expect(forget).not.toHaveBeenCalled()
    expect(count.mock.calls).toEqual([[FOLDER], [FOLDER, true]])
  })

  it('goes, and says so, when the Forget has erased everything', async () => {
    const end = await mounted()
    ;(button('Close').element as HTMLElement).focus()
    end({ ok: true, count: 0 })
    await flushPromises()
    await saidIt()
    expect(row()).toBe(false)
    expect(focused()).toBe('Import older sessions')
    expect(wrapper!.find('[aria-live="polite"]').text()).toBe('Forgotten.')
  })

  it('gives the real number when something is left, the focus on Forget', async () => {
    const end = await mounted()
    ;(button('Close').element as HTMLElement).focus()
    end({ ok: true, count: 2 })
    await flushPromises()
    expect(wrapper!.text()).toContain('Deleted text from 2 sessions is still searchable')
    expect(buttons()).toEqual(['Forget'])
    expect(focused()).toBe('Forget')
  })

  it('brings back a closed row when something is left, taking no focus', async () => {
    const end = await mounted()
    await press('Close')
    expect(row()).toBe(false)
    end({ ok: true, count: 3 })
    await flushPromises()
    expect(wrapper!.text()).toContain('Deleted text from 3 sessions is still searchable')
    expect(focused()).toBe('Import older sessions')
  })

  it('shows no row when the number cannot be read, and claims nothing', async () => {
    const end = await mounted()
    end({ ok: false, code: 'outside-roots' })
    await flushPromises()
    expect(row()).toBe(false)
    expect(wrapper!.find('[aria-live="polite"]').text()).toBe('')
  })
})

// jsdom lays nothing out: this holds the two labels in one cell; the widths were measured live.
describe('the button that is Cancel and then Close', () => {
  it('keeps room for the wider of the two, so the red button does not move', async () => {
    forget.mockReturnValue(held<Forgot>().promise)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await open()
      await press('Forget')
      const room = (): string | undefined =>
        wrapper!.find('[data-act="no"] [data-room]').attributes('data-room')
      expect(room()).toBe('Close')
      await press('Forget')
      vi.advanceTimersByTime(30_000)
      await flushPromises()
      expect(room()).toBe('Cancel')
      expect(wrapper!.find('[data-act="no"]').text()).toBe('Close')
    } finally {
      vi.useRealTimers()
    }
  })
})

/** Main and preload as the app wires them, over an index that erases when the test says so. */
describe('a count asked while a Forget runs', () => {
  let tmp: string
  let repo: string
  let second: string
  let erased: boolean
  let end: { done: () => void; fail: () => void }
  let asked: string[]

  beforeEach(async () => {
    tmp = mkRealTmp('kept-running-')
    host.userData = path.join(tmp, 'userData')
    repo = path.join(tmp, 'example-web')
    second = path.join(tmp, 'api-gateway')
    for (const dir of [host.userData, repo, second]) await fs.mkdir(dir)
    host.roots = [repo, second]
    erased = false
    asked = []
    const { setPromptIndex } = await import('../src/main/mcp/prompt-index')
    setPromptIndex({
      keptSessions: async (checkout: string) => {
        asked.push(checkout)
        return checkout === repo && erased ? 0 : 3
      },
      forget: () =>
        new Promise<number>((resolve, reject) => {
          end = {
            done: () => {
              erased = true
              resolve(3)
            },
            fail: () => reject(new Error('the index keeps changing'))
          }
        })
    } as unknown as PromptIndex)
    const { registerMemoryReadHandlers } = await import('../src/main/memory-ipc')
    registerMemoryReadHandlers()
    vi.resetModules()
    delete (window as unknown as { api?: unknown }).api
    await import('../src/preload')
  })

  /** Two whole counts of another repository: one that does not wait would have answered. */
  async function others(): Promise<void> {
    for (let i = 0; i < 2; i++)
      await expect(window.api.memoryKeptCount(second)).resolves.toEqual({ ok: true, count: 3 })
  }

  afterEach(async () => {
    const { setPromptIndex } = await import('../src/main/mcp/prompt-index')
    setPromptIndex(null)
    host.roots = []
    await fs.rm(tmp, { recursive: true, force: true })
  })

  for (const [how, leaveAndReturn] of [
    [
      'the row left and shown again',
      async (): Promise<void> => {
        wrapper!.unmount()
        around.remove()
        await open(repo)
      }
    ],
    [
      'another folder and back',
      async (): Promise<void> => {
        await wrapper!.setProps({ folder: second })
        await wrapper!.setProps({ folder: repo })
      }
    ]
  ] as const) {
    it(`never says what is being erased is searchable: ${how}`, async () => {
      await open(repo)
      await vi.waitFor(() => expect(row()).toBe(true))
      await press('Forget')
      await press('Forget')
      await vi.waitFor(() => expect(end).toBeDefined())
      await leaveAndReturn()
      // Another repository's count is not held back.
      await others()
      expect(row()).toBe(false)
      end.done()
      await window.api.memoryKeptCount(repo)
      await flushPromises()
      expect(row()).toBe(false)
    })
  }

  // The index never answers here: only the clock moves.
  describe('after 30 s', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
    afterEach(() => vi.useRealTimers())

    it('a held count answers that it is still forgetting, and the next gives the number', async () => {
      const forgetting = window.api.memoryKeptForget(repo)
      let answered: unknown
      void window.api.memoryKeptCount(repo).then((a) => (answered = a))
      await others()
      await vi.advanceTimersByTimeAsync(29_999)
      await others()
      expect(answered).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      await others()
      expect(answered).toEqual({ ok: true, count: 'forgetting' })
      // One asked now waits no further; one that asks to see the end does.
      await expect(window.api.memoryKeptCount(repo)).resolves.toEqual({
        ok: true,
        count: 'forgetting'
      })
      let last: unknown
      void window.api.memoryKeptCount(repo, true).then((a) => (last = a))
      await vi.advanceTimersByTimeAsync(600_000)
      await others()
      expect(last).toBeUndefined()
      expect(asked).not.toContain(repo)
      end.done()
      await forgetting
      await others()
      expect(last).toEqual({ ok: true, count: 0 })
    })

    it('brings the row back still forgetting, then takes it away when it ends', async () => {
      await open(repo)
      await vi.waitFor(() => expect(row()).toBe(true))
      await press('Forget')
      await press('Forget')
      await vi.waitFor(() => expect(end).toBeDefined())
      wrapper!.unmount()
      around.remove()
      await vi.advanceTimersByTimeAsync(30_000)
      await open(repo)
      await vi.waitFor(() => expect(row()).toBe(true))
      expect(wrapper!.text()).toContain('Still forgetting.')
      expect(buttons()).toEqual(['Forget', 'Close'])
      end.done()
      await vi.waitFor(() => expect(wrapper!.text()).toContain('Forgotten.'))
      await saidIt()
      await vi.waitFor(() => expect(row()).toBe(false))
    })
  })

  it('gives what is really left when the Forget fails', async () => {
    const forgetting = window.api.memoryKeptForget(repo)
    const counting = window.api.memoryKeptCount(repo)
    await others()
    expect(asked).toEqual([second, second])
    end.fail()
    await expect(forgetting).rejects.toThrow()
    await expect(counting).resolves.toEqual({ ok: true, count: 3 })
    expect(asked).toEqual([second, second, repo])
  })
})

describe('the two calls behind the row', () => {
  let tmp: string
  let repo: string
  let worktree: string

  const git = (cwd: string, ...args: string[]): void => {
    execFileSync(
      'git',
      ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args],
      { stdio: 'ignore' }
    )
  }

  beforeEach(async () => {
    vi.resetModules() // the preload puts window.api up only when it is loaded
    tmp = mkRealTmp('kept-strip-')
    host.userData = path.join(tmp, 'userData')
    await fs.mkdir(host.userData, { recursive: true })
    repo = path.join(tmp, 'example-web')
    worktree = path.join(tmp, 'example-web-search')
    await fs.mkdir(repo)
    git(repo, 'init', '-q')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
    git(repo, 'worktree', 'add', '-q', '-b', 'search', worktree)
    // Forget looks here for the transcripts that are left.
    await fs.mkdir(path.join(os.homedir(), '.claude', 'projects'), { recursive: true })
    host.roots = [repo, worktree]
  })

  afterEach(async () => {
    host.roots = []
    await fs.rm(tmp, { recursive: true, force: true })
  })

  it('counts and erases the checkout’s kept sessions, from a worktree of it', async () => {
    const { createPromptIndex, setPromptIndex } = await import('../src/main/mcp/prompt-index')
    const { digestRefusal, sessionDigestsStamp } = await import('../src/main/session-digests')
    const { registerMemoryReadHandlers } = await import('../src/main/memory-ipc')
    registerMemoryReadHandlers()
    const wired = window as unknown as { api: unknown }
    delete (wired as { api?: unknown }).api
    await import('../src/preload')

    const sessionId = '00000001-0000-4000-8000-000000000000'
    const transcriptPath = path.join(tmp, 'projects', 'slug', `${sessionId}.jsonl`)
    await fs.mkdir(path.dirname(transcriptPath), { recursive: true })
    const prompt = {
      uuid: 'u-1',
      type: 'user',
      timestamp: '2026-12-20T10:00:00.000Z',
      message: { role: 'user', content: 'walrus in the search box' },
      origin: { kind: 'human' },
      turnOrigin: 'human'
    }
    await fs.writeFile(transcriptPath, `${JSON.stringify(prompt)}\n`)
    let sessions = [{ sessionId, transcriptPath, folder: repo }]
    const index = createPromptIndex({
      dir: () => path.join(host.userData, 'prompt-index'),
      sessions: async () => sessions,
      refusal: digestRefusal,
      switchStamp: sessionDigestsStamp
    })
    setPromptIndex(index)
    try {
      await index.refresh()
      await fs.rm(transcriptPath)
      sessions = []
      expect((await index.search(repo, 'walrus', { build: false })).prompts).toHaveLength(1)

      await open(worktree)
      await vi.waitFor(() =>
        expect(wrapper!.text()).toContain('Deleted text from 1 session is still searchable')
      )
      await press('Forget')
      await press('Forget')
      // The row says "Forgotten." for a moment first.
      await vi.waitFor(() => expect(row()).toBe(false), { timeout: 8_000 })
      expect((await index.search(repo, 'walrus', { build: false })).prompts).toBeUndefined()

      const api = window.api
      await expect(api.memoryKeptCount(path.join(tmp, 'elsewhere'))).resolves.toEqual({
        ok: false,
        code: 'outside-roots'
      })
      await expect(api.memoryKeptForget(path.join(tmp, 'elsewhere'))).resolves.toEqual({
        ok: false,
        code: 'outside-roots'
      })
    } finally {
      index.close()
      await index.settled()
      setPromptIndex(null)
    }
  })

  it('answers that text may remain when a copy under userData cannot be erased', async () => {
    const { createPromptIndex, setPromptIndex } = await import('../src/main/mcp/prompt-index')
    const { registerMemoryReadHandlers } = await import('../src/main/memory-ipc')
    registerMemoryReadHandlers()
    const index = createPromptIndex({
      dir: () => path.join(host.userData, 'prompt-index'),
      sessions: async () => [],
      refusal: async () => null,
      switchStamp: async () => ''
    })
    setPromptIndex(index)
    // Cards that no open store can rewrite.
    await fs.writeFile(path.join(host.userData, 'your-move.json'), '{}')
    try {
      const ask = host.handlers.get('memory:kept:forget')!
      await expect(Promise.resolve(ask({}, { folder: repo }))).resolves.toEqual({
        ok: true,
        count: null
      })
    } finally {
      index.close()
      await index.settled()
      setPromptIndex(null)
    }
  })
})
