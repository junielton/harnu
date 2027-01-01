// @vitest-environment jsdom
/**
 * Artifacts S-2: an answer given in an artifact reaches its owner, or nobody
 * (docs/specs/2026-12-30-artifacts/spec.md, AC-64, AC-65).
 *
 * The whole route runs: the real markdown pane and its quiz, main's `lesson:deliver` handler, the shared user-turn
 * delivery, the renderer's command router, the stores and the session host. Only xterm, the font metrics, Electron's
 * IPC and the PTY are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll } from 'vitest'
import {
  bootShell,
  fakeApi,
  resetShell,
  settle,
  type ShellEnv,
  loadShell,
  SHELL_LOAD_TIMEOUT
} from './helpers/tab-shell-env'

vi.mock('@xterm/xterm', async () => ({
  Terminal: (await import('./helpers/tab-shell-env')).FakeTerminal
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: async () => {},
  measureCells: () => ({ cols: 80, rows: 24 }),
  measureXtermCells: () => ({ cols: 80, rows: 24 })
}))
vi.mock('../src/renderer/src/lib/terminal-gpu-renderer', () => ({
  acquireGpuRenderer: () => {},
  releaseGpuRenderer: () => {}
}))
vi.mock('../src/renderer/src/lib/terminal-file-links', () => ({
  registerFileLinkProvider: () => () => {}
}))
vi.mock('../src/renderer/src/lib/terminalKeymap', () => ({ installTerminalKeymap: () => {} }))

type Handler = (event: { senderFrame: { url: string } }, args: unknown) => unknown
const handlers = new Map<string, Handler>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: Handler) => void handlers.set(channel, fn),
    on: () => {}
  },
  app: { getPath: () => '/nowhere', isPackaged: false }
}))

const A = '/work/acme'
const LESSON = `${A}/.harnu/out/lesson.md`
const APP = 'app://harnu/index.html'

const lesson = (front = ''): string =>
  `${front}# Retries\n\n\`\`\`quiz\nq: Which one backs off?\n- [x] the second\n- [ ] the first\n\`\`\`\n`

type Api = Record<string, ReturnType<typeof vi.fn>>
let env: ShellEnv
let api: Api
let content = lesson()
/** session id → the PTY the app started for it. */
let ptys: Map<string, string>
let copied: string[]
let router: (command: string, payload: unknown) => unknown
/** The exit listeners of every PTY the test started. */
let exitListeners: Set<(event: { exitCode: number }) => void>

// The shell's first load can outlast a test's timeout (see `loadShell`).
beforeAll(async () => {
  await loadShell()
  await import('../src/main/artifacts/lesson-deliver')
  await import('../src/renderer/src/components/TerminalPane.vue')
  await import('../src/renderer/src/stores/command-router')
  await import('../src/renderer/src/stores/command-dispatch')
}, SHELL_LOAD_TIMEOUT)

beforeEach(async () => {
  vi.resetModules()
  handlers.clear()
  ptys = new Map()
  copied = []
  exitListeners = new Set()
  content = lesson()
  let n = 0
  api = fakeApi({
    ptyCreate: vi.fn(async (args: { sessionKey: string }) => {
      const id = `pty-${++n}`
      ptys.set(args.sessionKey, id)
      return id
    }),
    markdownRead: vi.fn(async (path: string) => ({ ok: true, path, content, kind: 'text' })),
    adaptersGates: vi.fn(async () => ({ claude: { resume: true }, fake: { resume: false } })),
    lessonDeliver: vi.fn(async (args: unknown) =>
      handlers.get('lesson:deliver')!({ senderFrame: { url: APP } }, args)
    ),
    onPtyExit: vi.fn((_id: string, listener: (event: { exitCode: number }) => void) => {
      exitListeners.add(listener)
      return () => void exitListeners.delete(listener)
    })
  }) as Api
  resetShell(api)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) }
  })

  const { defineComponent, h } = await import('vue')
  const TerminalPane = (await import('../src/renderer/src/components/TerminalPane.vue')).default
  // The app's invisible boot host, where a woken session comes up without being selected.
  const BootHost = defineComponent({
    setup: () => () =>
      h(TerminalPane, { sessionId: null, registerFocus: false, primary: false, covered: true })
  })
  env = await bootShell({ [A]: ['s1', 's2', 's3', 'fake:s9'] }, [BootHost])

  const { registerLessonDeliver } = await import('../src/main/artifacts/lesson-deliver')
  const { makeCommandRouter } = await import('../src/renderer/src/stores/command-router')
  const { buildDispatchActions } = await import('../src/renderer/src/stores/command-dispatch')
  router = makeCommandRouter(buildDispatchActions())
  registerLessonDeliver(
    {
      dispatch: async (command, payload) => router(command, payload),
      waitForSessionReady: async (sessionId) => {
        for (let i = 0; i < 100 && !ptys.has(sessionId); i++) await settle()
        return ptys.has(sessionId)
      }
    },
    (url) => url === APP
  )
})

// A pasted answer leaves its Enter, and one retry, on real timers that outlive the test and write through whatever
// `window.api` is installed by then: the next test's. Ending the PTYs cancels them, as it does in the app.
afterEach(() => {
  for (const exit of [...exitListeners]) exit({ exitCode: 0 })
  env.wrapper.unmount()
})

async function select(id: string): Promise<void> {
  env.sessions.select(id)
  await settle()
}

/** The lesson on screen, opened by an agent for `owner`, or by the operator. */
async function openLesson(owner?: string): Promise<void> {
  const id = env.helpers.addMarkdownHelper(
    A,
    LESSON,
    A,
    owner ? { origin: 'agent', ownerSessionId: owner } : undefined
  )
  await settle()
  env.sync.focusTabOf(A, id)
  await settle(30)
}

const byText = (text: string): HTMLButtonElement =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent!.trim() === text
  )!

async function submit(): Promise<void> {
  document.querySelector<HTMLInputElement>('input[type="radio"]')!.click()
  await settle()
  byText('Submit answers').click()
  await settle(60)
}

/** The sessions a lesson result was pasted into. */
function pastedInto(): string[] {
  const owner = new Map([...ptys].map(([session, pty]) => [pty, session]))
  return (api.ptyWrite?.mock.calls ?? [])
    .filter(([, data]) => String(data).includes('[harnu-lesson]'))
    .map(([pty]) => owner.get(pty)!)
}
const toasts = () => env.ui.toasts

describe('lesson goes to the owner', () => {
  it('goes to the session the frontmatter names, over the owner and the selection', async () => {
    content = lesson('---\nsession: s3\n---\n')
    await select('s3')
    await select('s2')
    await select('s1')
    await openLesson('s2')
    await submit()
    expect(pastedInto()).toEqual(['s3'])
    expect(toasts().map((t) => t.title)).toContain('Lesson result sent to Session s3')
    expect(env.sessions.selectedId).toBe('s1')
  })

  it("goes to the tab's owner when the frontmatter names nobody", async () => {
    await select('s2')
    await select('s1')
    await openLesson('s2')
    await submit()
    expect(pastedInto()).toEqual(['s2'])
    expect(toasts().map((t) => t.title)).toContain('Lesson result sent to Session s2')
  })

  it('goes to the selected session when the tab has no owner', async () => {
    await select('s1')
    await openLesson()
    await submit()
    expect(pastedInto()).toEqual(['s1'])
  })

  it('stays with a lost frontmatter session: neither the owner nor the selected one gets it', async () => {
    content = lesson('---\nsession: gone-session\n---\n')
    await select('s2')
    await select('s1')
    await openLesson('s2')
    await submit()
    expect(pastedInto()).toEqual([])
  })

  it('reads a qualified Claude id in the frontmatter as the session', async () => {
    content = lesson('---\nsession: claude:s2\n---\n')
    await select('s2')
    await select('s1')
    await openLesson()
    await submit()
    expect(pastedInto()).toEqual(['s2'])
  })

  it('refuses a caller that is not the app', async () => {
    const out = await handlers.get('lesson:deliver')!(
      { senderFrame: { url: 'https://example.test/' } },
      { sessionId: 's1', folder: A, text: 'x' }
    )
    expect(out).toMatchObject({ status: 'failed' })
    expect(api.ptyWrite?.mock.calls.length ?? 0).toBe(0)
  })
})

describe('a lost owner holds the turn', () => {
  it('wakes a parked owner and then pastes, without selecting it', async () => {
    await select('s1')
    env.sessions.findSessionById('s2')!.hibernated = true
    await openLesson('s2')
    expect(ptys.has('s2')).toBe(false)
    await submit()
    await settle(100)
    expect(pastedInto()).toEqual(['s2'])
    expect(env.sessions.selectedId).toBe('s1')
  })

  it('wakes a closed owner whose provider resumes, and then pastes', async () => {
    await select('s1')
    await openLesson('s3')
    await submit()
    await settle(100)
    expect(pastedInto()).toEqual(['s3'])
    expect(env.sessions.selectedId).toBe('s1')
  })

  async function held(owner: string): Promise<void> {
    await select('s1')
    await openLesson(owner)
    await submit()
    await settle(100)

    expect(pastedInto()).toEqual([])
    expect(ptys.has(owner)).toBe(false)
    // The grade stays on the page.
    expect(document.body.textContent).toContain('1/1 correct')
    const toast = toasts().find((t) => t.action?.label === 'Copy result')!
    expect(toast.title).toBe('The result was not delivered.')
    expect(toast.kind).toBe('warning')
    await toast.action!.handler()
    expect(copied).toHaveLength(1)
    expect(copied[0]).toContain('[harnu-lesson] lesson.md — 1/1')
  }

  it('holds for an owner Harnu no longer lists, and offers the result to copy', async () => {
    await held('gone-session')
  })

  it('holds for an owner its provider cannot resume', async () => {
    await held('fake:s9')
  })

  for (const source of ['page-event', 'overlay', 'walk'] as const) {
    it(`holds a ${source} turn of a lost owner instead of the selected session`, async () => {
      await select('s1')
      for (const sessionId of ['gone-session', 'fake:s9']) {
        const out = await router('session.userTurn', {
          sessionId,
          folder: A,
          text: 'answer',
          source
        })
        expect(out).toEqual({ held: true })
      }
      expect(api.ptyWrite?.mock.calls ?? []).toEqual([])
      expect(toasts().some((t) => t.title.startsWith('A page panel sent an event'))).toBe(
        source === 'page-event'
      )
    })
  }

  it('still sends a turn with no known owner to the selected session', async () => {
    await select('s1')
    const out = await router('session.userTurn', {
      sessionId: null,
      folder: A,
      text: 'answer',
      source: 'page-event'
    })
    expect(out).toEqual({ delivered: true, sessionId: 's1' })
  })
})
