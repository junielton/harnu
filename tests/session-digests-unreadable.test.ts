// @vitest-environment jsdom
/**
 * A switch file that cannot be read stops capture everywhere (never "on": a folder may have said
 * no). It is said where the person is: the failure notice, the Memory pane line and the menu click
 * name the file and what to do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {} }
}))
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<object>()),
  scanFolders: async () => []
}))

import {
  digestRefusal,
  sessionDigestSetting,
  SESSION_DIGESTS_FILE
} from '../src/main/session-digests'
import { readSessionDigests, writeSessionDigests } from '../src/main/memory-ipc'
import { setUserProjectHandoffInjection } from '../src/main/user-projects'
import { createDigestEngine } from '../src/main/mcp/digest-engine'
import { emptyFacts } from '../src/main/mcp/digest-transcript'
import { deriveTranscriptTruth } from '../src/main/transcript-truth'
import FolderMenu from '../src/renderer/src/components/FolderMenu.vue'
import MemoryPane from '../src/renderer/src/components/MemoryPane.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { AnyHelperPane } from '../src/renderer/src/stores/helpers'

const NOW = Date.parse('2026-12-23T12:00:00.000Z')

let tmp: string
let repo: string
let file: string

beforeEach(() => {
  tmp = mkRealTmp('digest-unreadable-')
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'example-web')
  file = join(userData.dir, SESSION_DIGESTS_FILE)
  mkdirSync(repo, { recursive: true })
  mkdirSync(userData.dir, { recursive: true })
})

afterEach(() => rmSync(tmp, { recursive: true, force: true }))

const corrupt = (body = '{ not json'): void => writeFileSync(file, body)

/** What the notice must say: which file, that every folder is stopped, and the way out. */
/** `word` is what the text calls them: the screen says summaries, main's error still digests. */
function expectTheReason(said: string, word: 'digests' | 'summaries' = 'digests'): void {
  expect(said).toContain(file)
  expect(said).toContain('every folder')
  // Removing the file also reaches back, and Cleanup has no age limit: no number is promised.
  expect(said).toContain('Fix the file if you can')
  expect(said).toContain(
    `removing it turns ${word} on everywhere, also for sessions that already ran.`
  )
}

describe('a switch file that cannot be read', () => {
  it.each([
    ['not JSON', '{ not json'],
    ['another version', '{"version":2,"folders":{}}'],
    ['folders that are a list', '{"version":1,"folders":[]}'],
    ['a folder written as a bare value', '{"version":1,"folders":{"/work/api":false}}'],
    ['a folder with no on or off', '{"version":1,"folders":{"/work/api":{"enabled":"no"}}}']
  ])('is never read as on (%s), and the error says what to do', async (_name, body) => {
    corrupt(body)
    const said = await sessionDigestSetting(repo).then(
      () => 'read as a value',
      (err: Error) => err.message
    )
    expectTheReason(said)
  })

  it('is told to the renderer with the file, on read and on write', async () => {
    await setUserProjectHandoffInjection(repo, true) // pins the folder
    corrupt()
    const stopped = { ok: false, code: 'switch-unreadable', file }
    await expect(readSessionDigests(repo)).resolves.toEqual(stopped)
    await expect(writeSessionDigests(repo, true)).resolves.toEqual(stopped)
  })
})

function engine() {
  const facts = { ...emptyFacts(), userTurns: 3, lastAt: '2026-12-23T11:00:00.000Z' }
  const written: string[] = []
  const notices: Array<[string, string]> = []
  const e = createDigestEngine({
    resolveSession: async (id) => ({ transcriptPath: `/t/${id}.jsonl`, folder: repo }),
    readFacts: async () => ({ facts, offset: 1 }),
    readTruth: async () => deriveTranscriptTruth([]),
    gatherGit: async () => ({ kind: 'no-git' }),
    writeDigest: async (_folder, _page, _entry, id) => {
      written.push(id)
      return { ok: true }
    },
    writeHandoff: async () => undefined,
    memoryCheckout: async (folder) => folder,
    captureRefusal: digestRefusal,
    notify: (folder, reason) => void notices.push([folder, reason]),
    now: () => NOW,
    setTimer: () => 0,
    clearTimer: () => undefined
  })
  return { e, written, notices }
}

describe('the failure notice while the file cannot be read', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => undefined))
  afterEach(() => vi.restoreAllMocks())

  it('is raised by a session that ends', async () => {
    corrupt()
    const { e, written, notices } = engine()
    await e.digestNow('one', 'ended')
    expect(written).toEqual([])
    expect(notices).toHaveLength(1)
    expectTheReason(notices[0]![1])
  })

  // With the hook bridge off the sweep is the only path, and it must not fail in silence.
  it('is raised once by the catch-up sweep', async () => {
    corrupt()
    const { e, written, notices } = engine()
    const candidate = (sessionId: string) => ({
      sessionId,
      folder: repo,
      transcriptPath: `/t/${sessionId}.jsonl`,
      mtimeMs: NOW - 3_600_000
    })
    await e.catchUp([candidate('one'), candidate('two')])
    expect(written).toEqual([])
    expect(notices).toHaveLength(1)
    expectTheReason(notices[0]![1])
  })
})

describe('the renderer while the file cannot be read', () => {
  const FOLDER = '/work/example-web'
  const FILE = '/home/dev/.config/harnu/session-digests.json'
  let readable: boolean
  let pinia: Pinia
  let wrapper: VueWrapper | null = null
  let exists: boolean

  beforeEach(() => {
    readable = false
    exists = true
    const stopped = { ok: false, code: 'switch-unreadable', file: FILE }
    const api: Record<string, unknown> = {
      memorySessionDigestsGet: async () => (readable ? { ok: true, enabled: true } : stopped),
      memorySessionDigestsSet: async (_f: string, enabled: boolean) =>
        readable ? { ok: true, enabled } : stopped,
      memoryHandoffInjectionGet: async () => ({ ok: true, enabled: true }),
      memoryLastInjection: async () => ({ ok: true, last: null }),
      hooksStatus: async () => ({ enabled: true, injectPerSession: true }),
      memoryRead: async () => ({
        ok: true,
        data: { exists, hot: null, decisions: null, timeline: [] }
      })
    }
    ;(window as unknown as { api: unknown }).api = new Proxy(api, {
      get: (t, p: string) => t[p] ?? vi.fn(async () => undefined)
    })
    pinia = createPinia()
    setActivePinia(pinia)
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    document.body.innerHTML = ''
  })

  async function pane(): Promise<VueWrapper> {
    wrapper = mount(MemoryPane, {
      props: {
        pane: { id: 'h-memory', type: 'memory', folder: FOLDER } as AnyHelperPane,
        worktreePath: FOLDER
      },
      global: { plugins: [pinia, i18n] }
    })
    await flushPromises()
    return wrapper
  }

  const reason = (): string => en.memoryPane.injection.digestsUnreadable.replace('{file}', FILE)

  it('says in both languages that removing the file reaches back, and promises no number', () => {
    expectTheReason(en.memoryPane.injection.digestsUnreadable.replace('{file}', file), 'summaries')
    expect(ptBR.memoryPane.injection.digestsUnreadable).not.toMatch(/\d/)
    expect(en.memoryPane.injection.digestsUnreadable).not.toMatch(/\d/)
  })

  it('says so in the Memory pane line, whole', async () => {
    const line = (await pane()).get('[data-testid="memory-injection-line"]')
    expect(line.text()).toContain(reason())
    expect(line.classes()).not.toContain('truncate')
  })

  it('stops saying it once the file can be read again', async () => {
    expect((await pane()).text()).toContain(reason())
    wrapper!.unmount()
    readable = true
    expect((await pane()).text()).not.toContain(reason())
  })

  it('says so for a folder that has no memory yet', async () => {
    exists = false
    expect((await pane()).text()).toContain(reason())
  })

  it('shows the same reason on a menu click, and never a stale On', async () => {
    readable = true
    wrapper = mount(FolderMenu, { attachTo: document.body, global: { plugins: [pinia, i18n] } })
    const ui = useUiStore()
    const row = async (): Promise<HTMLElement> => {
      ui.openFolderMenu({ projectPath: FOLDER, x: 10, y: 10 } as never)
      await flushPromises()
      document
        .querySelector<HTMLElement>('[role="menu"] > [data-menu-item="folder-settings"]')!
        .dispatchEvent(new MouseEvent('mouseenter'))
      await flushPromises()
      return document.querySelector<HTMLElement>('[data-menu-item="session-digests"]')!
    }
    expect((await row()).querySelector('[data-menu-state]')).not.toBeNull()
    ui.closeFolderMenu()
    await flushPromises()

    readable = false
    const stopped = await row()
    expect(stopped.querySelector('[data-menu-state]')).toBeNull()
    stopped.click()
    await flushPromises()
    expect(ui.toasts).toHaveLength(1)
    expect(ui.toasts[0]).toMatchObject({
      kind: 'warning',
      title: en.folderMenu.sessionDigestsStopped,
      description: reason()
    })
  })
})
