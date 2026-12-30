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

useFakeHome()

const FOLDER = '/w/org-a/api-gateway'
const OTHER = '/w/org-a/example-web'

type Count = { ok: true; count: number } | { ok: false; code: string }
type Forgot = { ok: true; count: number | null } | { ok: false; code: string }

let count: ReturnType<typeof vi.fn<(folder: string) => Promise<Count>>>
let forget: ReturnType<typeof vi.fn<(folder: string) => Promise<Forgot>>>
let wrapper: VueWrapper | null = null
let around: HTMLElement

beforeEach(() => {
  i18n.global.locale.value = 'en'
  count = vi.fn(async () => ({ ok: true as const, count: 3 }))
  forget = vi.fn(async () => ({ ok: true as const, count: 3 }))
  ;(window as unknown as { api: unknown }).api = {
    memoryKeptCount: (folder: string) => count(folder),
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
    expect(wrapper!.text()).toContain('3 deleted sessions are still searchable')
    expect(buttons()).toEqual(['Forget'])
    expect(button('Forget').attributes('title')).toBe('Erase what was kept from deleted sessions')

    count.mockResolvedValue({ ok: true, count: 0 })
    await wrapper!.setProps({ folder: OTHER })
    await flushPromises()
    expect(row()).toBe(false)
    expect(wrapper!.text()).toBe('')
  })

  it('counts one in the singular, in both languages', async () => {
    count.mockResolvedValue({ ok: true, count: 1 })
    await open()
    expect(wrapper!.text()).toContain('1 deleted session is still searchable')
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

describe('Forget on the row', () => {
  it('asks once, inline, before it calls, and says what is erased', async () => {
    await open()
    await press('Forget')
    expect(forget).not.toHaveBeenCalled()
    expect(wrapper!.text()).toContain(
      "Forget them? Their prompts, Claude's replies and command output are erased for good."
    )
    // Also what a transcript that is still there has lost: Forget takes that too.
    expect(wrapper!.text()).toContain(
      'So are prompts and replies that a transcript no longer holds.'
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
    expect(wrapper!.text()).toContain(ptBR.memoryPane.kept.alsoGone)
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
    expect(row()).toBe(false)
  })

  // `null`: something could not be read, so Harnu cannot say all of it is gone.
  it('says that some text may remain when not every file could be read', async () => {
    forget.mockResolvedValueOnce({ ok: true, count: null })
    await open()
    await press('Forget')
    await press('Forget')
    expect(wrapper!.text()).toBe(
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
    expect(wrapper!.text()).toContain('2 deleted sessions are still searchable')
    expect(buttons()).toEqual(['Forget'])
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
    tmp = mkRealTmp('kept-strip-')
    host.userData = path.join(tmp, 'userData')
    await fs.mkdir(host.userData, { recursive: true })
    repo = path.join(tmp, 'example-web')
    worktree = path.join(tmp, 'example-web-search')
    await fs.mkdir(repo)
    git(repo, 'init', '-q')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
    git(repo, 'worktree', 'add', '-q', '-b', 'search', worktree)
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
        expect(wrapper!.text()).toContain('1 deleted session is still searchable')
      )
      await press('Forget')
      await press('Forget')
      await vi.waitFor(() => expect(row()).toBe(false))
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
})
