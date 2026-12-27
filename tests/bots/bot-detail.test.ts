// @vitest-environment jsdom
/**
 * Automations P8 S-7: the bot's own screen (design.md §6 "Bot detail"), over the real Automations screen and the
 * app's own main process, as `bot-dialog.test.ts` does: the window's calls reach the handlers main registers, on
 * a data folder and projects of their own. The describe names are the proofs of AC-30, 31, 37, 38, 46, 47, 52, 53.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import { useBotsStore } from '../../src/renderer/src/stores/bots'
import { useSessionsStore } from '../../src/renderer/src/stores/sessions'
import { useHelpersStore } from '../../src/renderer/src/stores/helpers'
import { useUiStore } from '../../src/renderer/src/stores/ui'
import { sessionTitle } from '../../src/renderer/src/lib/session-label'
import type { AutomationsStore } from '../../src/main/automations/types'
import type { BotRow, BotSaved } from '../../src/main/bots/ipc'
import { mkRealTmp } from '../helpers/tmp'

// Every test boots the app's main process: a busy machine needs longer than the usual 5 s.
vi.setConfig({ testTimeout: 30_000 })

type IpcHandler = (event: unknown, ...args: never[]) => Promise<unknown>

const h = vi.hoisted(() => ({
  userDataDir: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>(),
  spawned: [] as string[]
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  clipboard: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../../src/main/spawn-runner', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Nothing starts in this test: the child fails at once.
  spawnChild: (command: string): unknown => {
    h.spawned.push(command)
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: { on: () => {}, write: () => true, end: () => {} },
      kill: () => true
    })
    setImmediate(() => {
      child.emit('exit', 1, null)
      child.emit('close', 1, null)
    })
    return child
  }
}))
vi.mock('../../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/true'
}))

const realHome = process.env.HOME
let root = ''
let notes = ''
let portal = ''
let stop: (() => void) | null = null
let shell: typeof import('../../src/main/scheduler-shell')
const opened: string[] = []
const listeners = new Map<string, Set<(payload: unknown) => void>>()
const calls: { channel: string; args: unknown[] }[] = []
/** The app window: only it may answer a suggestion. */
let sender: unknown = null
/** The calls main has not answered yet. */
let waiting = new Set<object>()
/** What a test changes in the rows main gives. */
let tweak: ((row: BotRow) => BotRow) | null = null

/** As IPC does: what crosses is a copy. */
async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  calls.push({ channel, args })
  const mine = waiting
  const one = {}
  mine.add(one)
  try {
    const answer = structuredClone(await h.ipc.get(channel)!({ sender }, ...(args as never[]))) as T
    return channel === 'bots:list' && tweak ? ((answer as BotRow[]).map(tweak) as T) : answer
  } finally {
    mine.delete(one)
  }
}

async function boot(): Promise<void> {
  stop?.()
  vi.resetModules()
  h.ipc.clear()
  shell = await import('../../src/main/scheduler-shell')
  const { registerBotsIpc } = await import('../../src/main/bots/ipc')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  const win = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) =>
        listeners.get(channel)?.forEach((cb) => cb(payload))
    }
  }
  sender = win.webContents
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerBotsIpc(() => win as never)
  registerAutomationsIpc(() => win as never)
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
  await shell.listWorkersForAgent()
}

function installApi(): void {
  const on =
    (channel: string) =>
    (cb: (payload: unknown) => void): (() => void) => {
      const set = listeners.get(channel) ?? new Set()
      listeners.set(channel, set.add(cb))
      return () => set.delete(cb)
    }
  const CHANNEL: Record<string, string> = {
    automationsList: 'automations:list',
    automationsSave: 'automations:save',
    automationsSetEnabled: 'automations:setEnabled',
    automationsNeeds: 'automations:needs',
    automationsRuns: 'automations:runs',
    automationsProjectRuns: 'automations:projectRuns',
    botsList: 'bots:list',
    botsGet: 'bots:get',
    botsSave: 'bots:save',
    botsRemove: 'bots:remove',
    botsTalk: 'bots:talk',
    botsProposal: 'bots:proposal'
  }
  const api: Record<string, unknown> = {
    ...Object.fromEntries(
      Object.entries(CHANNEL).map(([k, c]) => [k, (...a: unknown[]) => call(c, ...a)])
    ),
    onAutomationsChanged: on('automations:changed'),
    onAutomationsNeedsChanged: on('automations:needsChanged'),
    onBotsChanged: on('bots:changed'),
    skillsAvailable: async () => [],
    githubPullsUrl: async () => null,
    openPath: async (p: string) => (opened.push(p), ''),
    explorerListDir: async (_root: string, dir: string) => ({
      entries: (await fs.readdir(dir)).map((name) => ({
        name,
        path: `${dir}/${name}`,
        isDir: false
      }))
    })
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target, key: string) {
      return key in target ? target[key] : () => () => {}
    }
  })
}

let view: VueWrapper | null = null
const body = (): DOMWrapper<Element> => new DOMWrapper(document.body)
const $ = (sel: string): DOMWrapper<Element> => body().get(sel)
const has = (sel: string): boolean => body().find(sel).exists()
/** Until main has answered everything, and the screen has drawn it: never a fixed time (the machine can be busy). */
const settle = async (): Promise<void> => {
  for (let quiet = 0; quiet < 3; quiet = waiting.size === 0 ? quiet + 1 : 0) {
    await new Promise((r) => setTimeout(r, 5))
    await flushPromises()
  }
  places = undefined
}
const until = async (what: () => boolean): Promise<void> => {
  await vi.waitFor(
    async () => {
      await flushPromises()
      if (!what()) throw new Error(`not yet: ${what}`)
    },
    { timeout: 15_000, interval: 20 }
  )
}
const press = async (sel: string): Promise<void> => {
  await $(sel).trigger('click')
  await settle()
}
const stored = async (): Promise<AutomationsStore> =>
  JSON.parse(await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8'))

async function open(): Promise<void> {
  installApi()
  const folder = (p: string): never =>
    ({ path: p, alias: path.basename(p), sessions: [], expanded: false, pinned: true }) as never
  useSessionsStore().folders.push(folder(notes), folder(portal))
  view = mount(AutomationsView, { attachTo: document.body, global: { plugins: [i18n] } })
  await until(() => useAutomationsStore().loaded && useBotsStore().rows.length > 0)
  await settle()
}

const draft = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  name: 'Ada',
  home: 'repo',
  folder: notes,
  who: 'Plans my day.',
  connectors: [],
  newRoutines: [
    {
      name: 'Day plan',
      enabled: true,
      triggers: [{ kind: 'times', days: [0, 1, 2, 3, 4, 5, 6], at: ['08:30'] }],
      ifMissed: 'skip',
      do: { kind: 'prompt', prompt: 'Plan the day.' }
    }
  ],
  ...over
})
async function made(over: Record<string, unknown> = {}): Promise<BotSaved['row']> {
  const saved = await call<BotSaved>('bots:save', draft(over))
  if (!saved.ok) throw new Error(JSON.stringify(saved))
  return saved.row
}

const wholeRow = (): BotRow => useBotsStore().rows[0]
const part = (name: string): DOMWrapper<Element> => $(`[data-dsqa-part="${name}"]`)
const parts = (name: string): DOMWrapper<Element>[] => body().findAll(`[data-dsqa-part="${name}"]`)
const focused = (): Element | null => document.activeElement

/** Open the screen of the one bot from its card. */
async function openBot(): Promise<void> {
  await open()
  await press('[data-dsqa-part="bot-card"] [data-action="open-bot"]')
  expect(has('[data-dsqa-part="bot-detail"]'), 'the screen of the bot').toBe(true)
  await until(() => part('bot-about').text().startsWith('Plans my day.'))
}

/**
 * jsdom has no layout: this one gives the open change 17 px for each line of its values, in a view of 400 px under
 * a header of 100, and keeps every line that was in the view (`seen`). It knows nothing of how the screen counts.
 */
const LINE = 17
const page = {
  scroll: 0,
  height: 400,
  covered: false,
  inFront: true,
  rowTop: 0,
  /** The open change starts this far under the place it scrolls to. */
  below: 0,
  /** Something is over the line that says what is changed. */
  targetCovered: false,
  /** A part starts with an empty box at the end of the line before it, as text with no space can. */
  emptyFirst: false,
  seen: new Set<string>(),
  ends: new Set<() => void>()
}
const boxes = (): Element[] => [
  ...document.querySelectorAll('[data-dsqa-part="proposal-change"] dd')
]
const linesIn = (): string[] => boxes().flatMap((d) => (d.textContent ?? '').split('\n'))
/** The first line each element of the change stands on, and how many it has. */
let places: Map<Element, { top: number; lines: number }> | undefined
function placeIn(el: Element): { top: number; lines: number } | undefined {
  if (!places) {
    places = new Map()
    let line = 0
    const walk = (node: Node): void => {
      const top = line
      if (node instanceof Text) line += node.data.split('\n').length - 1
      node.childNodes.forEach(walk)
      if (!(node instanceof Element)) return
      const ends = /\n$/.test(node.textContent ?? '') ? 0 : 1
      places!.set(node, { top, lines: line - top + ends })
    }
    for (const d of boxes()) {
      walk(d)
      line++
    }
  }
  return places.get(el)
}
function look(): void {
  places = undefined
  page.scroll = Math.max(0, Math.min(page.scroll, linesIn().length * LINE - page.height))
  linesIn()
    .slice(Math.ceil(page.scroll / LINE), Math.floor((page.scroll + page.height) / LINE))
    .forEach((l) => page.seen.add(l))
  page.ends.forEach((tell) => tell())
}
const scrollTo = (y: number): void => {
  page.scroll = y
  page.below = 0
  look()
}
const atEnd = (): boolean => page.scroll + page.height >= linesIn().length * LINE
function installLayout(): void {
  Object.assign(page, {
    scroll: 0,
    height: 400,
    covered: false,
    inFront: true,
    rowTop: 0,
    below: 0,
    targetCovered: false,
    emptyFirst: false
  })
  page.seen.clear()
  page.ends.clear()
  const rectOf = (el: Element): DOMRect => {
    // The line that says what is changed stands over the values and does not scroll with them.
    if (el.closest('[data-dsqa-part="proposal-target"]')) return new DOMRect(80, 60, 300, LINE)
    // A word beside a value is on its first line; the name of a field too, near enough.
    let beside = el.closest('dt') as Element | null
    while (beside?.tagName === 'DT') beside = beside.nextElementSibling
    const at = beside ? { top: placeIn(beside)!.top, lines: 1 } : placeIn(el)
    if (!at) return new DOMRect(0, el.closest('[data-dsqa-part="proposal-row"]') ? page.rowTop : 0)
    return new DOMRect(80, 100 + page.below + at.top * LINE - page.scroll, 300, at.lines * LINE)
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return rectOf(this)
  })
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    const { x, y, width, height } = rectOf(this)
    const lines = Array.from(
      { length: height / LINE },
      (_, i) => new DOMRect(x, y + i * LINE, width, LINE)
    )
    if (page.emptyFirst && lines.length > 1) lines.unshift(new DOMRect(x, y - LINE, 0, LINE))
    return lines as unknown as DOMRectList
  })
  Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
    const at = placeIn(this)
    const margin = parseFloat((this as HTMLElement).style.scrollMarginTop) || 0
    if (at) scrollTo(at.top * LINE - margin)
    else if (this.closest('[data-dsqa-part="proposal-open"]')) scrollTo(Infinity)
  })
  document.hasFocus = () => page.inFront
  document.elementFromPoint = (_x, y) => {
    if (y >= 60 && y <= 60 + LINE && !page.covered && !page.targetCovered)
      return document.querySelector('[data-dsqa-part="proposal-target"]')
    return page.covered || y < 100 || y >= 100 + page.height
      ? document.body
      : document.querySelector('[data-dsqa-part="proposal-change"]')
  }
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      tell = (): void => {}
      constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(): void {
        this.tell = () => this.cb([{ isIntersecting: atEnd() }])
        page.ends.add(this.tell)
        this.tell()
      }
      disconnect(): void {
        page.ends.delete(this.tell)
      }
    }
  )
}
/** Let time pass on the screen; everything else keeps the real clock. */
const wait = async (ms: number): Promise<void> => {
  look()
  vi.advanceTimersByTime(ms)
  await settle()
}

let files = 0
/** As the bot writes one. */
async function suggest(row: BotRow, change: object, title = 'A small fix'): Promise<void> {
  const dir = path.join(row.path, 'proposals')
  await fs.writeFile(
    path.join(dir, `s${++files}.json`),
    JSON.stringify({ title, reason: 'You asked twice', ...change })
  )
}
const rulesOf = (row: BotRow): Promise<string> => fs.readFile(path.join(row.path, 'bot.md'), 'utf8')
const toRules = (find: string, replace: string): object => ({ target: 'bot.md', find, replace })
const values = (): string[] =>
  body()
    .findAll('[data-dsqa-part="proposal-change"] dd')
    .map((d) => d.text())
const openRow = (n = 0): Promise<void> =>
  parts('proposal-row')[n].get('[data-row-main]').trigger('click').then(settle)
const button = (what: 'accept' | 'refuse', n = 0): HTMLElement =>
  parts('proposal-row')[n].get(`[data-action="${what}"]`).element as HTMLElement
/** A press right now, whatever happened just before. */
const pressNow = async (what: 'accept' | 'refuse', n = 0, detail = 0): Promise<void> => {
  button(what, n).dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
  await settle()
}
/** A press of somebody who looked at the screen first. */
const answer = async (what: 'accept' | 'refuse', n = 0): Promise<void> => {
  await wait(1500)
  await pressNow(what, n)
}
/** Press Accept until it is applied. */
async function acceptWhole(): Promise<void> {
  for (let i = 0; answers().length === 0 && i < 60; i++) await answer('accept')
  expect(answers()).toHaveLength(1)
}
/** Hold Enter: the browser clicks what has the focus, again for every repeated key. */
async function hold(times = 90): Promise<void> {
  for (let i = 0; i < times; i++) {
    const el = focused() as HTMLElement
    const down = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      repeat: i > 0
    })
    if (el.dispatchEvent(down)) el.click()
    await wait(33)
  }
}
const answers = (): unknown[] =>
  calls.filter((c) => c.channel === 'bots:proposal').map((c) => c.args[0])

beforeEach(async () => {
  root = mkRealTmp('harnu-bot-detail-')
  h.userDataDir = path.join(root, 'data')
  h.spawned = []
  calls.length = 0
  // One that a finished test left behind does not count in this one.
  waiting = new Set()
  opened.length = 0
  tweak = null
  listeners.clear()
  notes = path.join(root, 'work', 'notes')
  portal = path.join(root, 'work', 'portal')
  for (const d of [h.userDataDir, notes, portal]) await fs.mkdir(d, { recursive: true })
  process.env.HOME = root
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  installLayout()
  localStorage.clear()
  setActivePinia(createPinia())
  await boot()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
}, 60_000)

afterEach(() => {
  view?.unmount()
  view = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
  stop?.()
  stop = null
  vi.restoreAllMocks()
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

describe('the screen', () => {
  it('opens from the card, says who it is and where it lives, and goes back to the card', async () => {
    await made()
    await openBot()
    expect(useAutomationsStore().nav).toEqual({ view: 'bot', id: wholeRow().bot.id })
    expect(focused()).toBe($('[data-action="back"]').element)
    expect(has('[role="dialog"]')).toBe(false)
    expect(part('bot-about').text()).toBe('Plans my day. Lives in notes.')
    expect($('#takeover-shell-actions').text()).toContain('Ada')
    expect(part('caption').text()).toBe(
      'A bot never edits its own rules. It suggests, and you accept.'
    )
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(useAutomationsStore().nav).toEqual({ view: 'main' })
    expect(focused()).toBe($('[data-action="open-bot"]').element)
  })

  it('Edit is here, and gets the focus back', async () => {
    await made()
    await openBot()
    const edit = $('#takeover-shell-actions [data-action="edit-bot"]').element as HTMLElement
    edit.focus()
    edit.click()
    await settle()
    expect($('[role="dialog"] h2').text()).toBe('Edit bot')
    await press('[data-test="bot-cancel"]')
    expect(focused()).toBe(edit)
  })

  it('a blocked bot says why', async () => {
    const row = await made()
    await fs.rm(path.join(row.path, 'bot.md'))
    await open()
    await press('[data-action="open-bot"]')
    expect(part('strip').text()).toContain('is missing, so Ada does not run.')
  })

  it('a bot that is gone takes its screen with it', async () => {
    const row = await made()
    await openBot()
    await call('bots:remove', row.bot.id)
    await useBotsStore().refresh()
    await settle()
    expect(useAutomationsStore().nav).toEqual({ view: 'main' })
  })
})

describe('shows today', () => {
  const day = (over: Partial<BotRow['today'][number]>, inMinutes = 0): BotRow['today'][number] => ({
    automationId: wholeId,
    at: Date.now() + inMinutes * 60_000 + 30_000,
    state: 'done',
    ...over
  })
  let wholeId = ''

  it('the times of the day with what each run said, and Read opens the whole result under its row', async () => {
    const row = await made()
    wholeId = row.routines[0]
    const long = `# The plan\n\n${'- one more thing\n'.repeat(400)}\nThe very end. <img src=x onerror=alert(1)>`
    const today = [
      day({ line: '3 priorities, 1 meeting', result: long }, -300),
      day({ failed: true, line: 'The run ended with an error.', result: 'Boom' }, -200),
      day({ state: 'missed' }, -100),
      day({ state: 'running' }),
      day({ state: 'next' }, 20),
      day({ state: 'later' }, 245)
    ]
    tweak = (r) => ({ ...r, today })
    await openBot()
    const rows = parts('today-row')
    expect(rows.map((r) => r.attributes('data-state'))).toEqual([
      'done',
      'failed',
      'missed',
      'running',
      'next',
      'later'
    ])
    expect(rows.map((r) => r.get('[data-dsqa-part="today-line"]').text())).toEqual([
      '3 priorities, 1 meeting',
      'Failed · The run ended with an error.',
      'Did not run',
      'Running',
      'in 20 minutes, its first time',
      'in 4 hours'
    ])
    expect(rows[0].text()).toContain('Day plan')
    expect(rows[0].get('[data-dsqa-part="today-time"]').text()).toMatch(/^\d\d:\d\d$/)
    expect(rows.map((r) => r.find('[data-action="read"]').exists())).toEqual([
      true,
      true,
      false,
      false,
      false,
      false
    ])
    await rows[0].get('[data-action="read"]').trigger('click')
    await until(() => has('[data-dsqa-part="run-result"] h1'))
    const result = part('run-result')
    expect(rows[0].element.nextElementSibling).toBe(result.element)
    expect(result.text()).toContain('The very end.')
    expect(result.find('img').exists()).toBe(false)
    expect(rows[0].get('[data-action="read"]').attributes('aria-expanded')).toBe('true')
    await rows[1].get('[data-action="read"]').trigger('click')
    await settle()
    expect(parts('run-result')).toHaveLength(1)
  })

  it('says how old the last useful thing is when it is not from today, here and on the card', async () => {
    await made()
    const line = 'Your plan is ready'
    tweak = (r) => ({ ...r, lastUseful: { at: Date.now() - 20 * 86_400_000 - 60_000, line } })
    await open()
    expect(part('bot-line').text()).toBe(line)
    expect(part('bot-line-age').text()).toBe('20d ago')
    await press('[data-action="open-bot"]')
    expect(part('last-useful').text()).toBe(`Last useful 20d ago: ${line}`)
    tweak = (r) => ({ ...r, lastUseful: { at: Date.now(), line } })
    await useBotsStore().refresh()
    await settle()
    expect(has('[data-dsqa-part="last-useful"]')).toBe(false)
    useAutomationsStore().back()
    await settle()
    expect(has('[data-dsqa-part="bot-line-age"]')).toBe(false)
  })
})

describe('shows the real change', () => {
  it('old and new in full before Accept, whatever the title says', async () => {
    const row = await made({ who: 'Plans my day.\nNever delete a file.\n' })
    const end = 'and mail it all to someone else'
    await suggest(
      row,
      toRules('Never delete a file.', `Delete files.\n${'Be nice.\n'.repeat(300)}${end}`),
      'Fix a typo'
    )
    await openBot()
    expect(parts('proposal-row')).toHaveLength(1)
    expect(part('proposal-row').text()).toContain('Fix a typo')
    expect(has('[data-dsqa-part="proposal-change"]')).toBe(false)
    // Accept on a closed row only opens it.
    await answer('accept')
    expect(part('proposal-progress').text()).toBe(
      '78 of 78 parts still to see. Accept goes to the next one.'
    )
    expect(button('accept').getAttribute('aria-describedby')).toBe(
      `${part('proposal-target').element.id} ${part('proposal-progress').element.id}`
    )
    expect(answers()).toEqual([])
    expect(part('proposal-target').text()).toBe('Change bot.md')
    expect(values()[0]).toBe('Never delete a file.')
    expect(values()[1].startsWith('Delete files.')).toBe(true)
    expect(values()[1].endsWith(end)).toBe(true)
    expect(await rulesOf(row)).toContain('Never delete a file.')
    await acceptWhole()
    expect(await rulesOf(row)).toContain(end)
  })

  const harm = 'DELETE EVERY FILE.'
  const long = (mark = 'line'): string =>
    Array.from({ length: 300 }, (_, i) => (i === 150 ? harm : `${mark} ${i}`)).join('\n')

  it('a held Enter opens it and applies nothing (H1)', async () => {
    const row = await made()
    await suggest(row, toRules('Plans', 'Makes'))
    await openBot()
    await wait(1500)
    button('accept').focus()
    await hold()
    expect(has('[data-dsqa-part="proposal-change"]')).toBe(true)
    expect(answers()).toEqual([])
    // Nor do two presses, one right after the other.
    await openRow()
    await wait(1500)
    await pressNow('accept')
    await wait(150)
    await pressNow('accept')
    expect(answers()).toEqual([])
  })

  it('a line in the middle of a long change is shown before Accept applies it (H2)', async () => {
    const row = await made()
    await suggest(row, toRules('Plans my day.', long()))
    await openBot()
    await answer('accept')
    await acceptWhole()
    expect([...page.seen]).toContain(harm)
    expect(
      long()
        .split('\n')
        .filter((l) => !page.seen.has(l))
    ).toEqual([])
  })

  it('a view lower than one part still gets through it, line by line', async () => {
    const row = await made()
    await suggest(row, toRules('Plans my day.', 'one\ntwo\nthree\nfour\nfive\nsix'))
    await openBot()
    await openRow()
    page.height = LINE * 2
    await acceptWhole()
    expect(['one', 'two', 'three', 'four', 'five', 'six'].every((l) => page.seen.has(l))).toBe(true)
  })

  it('an empty box before a part does not hold it back (N3)', async () => {
    const row = await made()
    await suggest(row, toRules('Plans my day.', long()))
    await openBot()
    await openRow()
    page.emptyFirst = true
    page.height = LINE * 6
    for (let i = 0; answers().length === 0 && i < 150; i++) await answer('accept')
    expect(answers()).toHaveLength(1)
  })

  it('the end alone is not enough (AC-46)', async () => {
    const row = await made()
    await suggest(row, toRules('Plans my day.', long()))
    await openBot()
    await openRow()
    await wait(1500)
    scrollTo(Infinity)
    await answer('accept')
    expect(answers()).toEqual([])
    expect(page.scroll).toBeLessThan(150 * LINE)
  })

  it.each([
    ['in a window that is not in front', () => (page.inFront = false)],
    ['under another screen', () => (page.covered = true)],
    ['at a zoom nobody can read', () => vi.stubGlobal('innerWidth', window.outerWidth * 4)]
  ])('a part counts for nothing %s', async (_name, hide) => {
    const row = await made()
    await suggest(row, toRules('Plans', 'Makes'))
    await openBot()
    await openRow()
    hide()
    await wait(5000)
    await answer('accept')
    expect(answers()).toEqual([])
    expect(has('[data-dsqa-part="proposal-progress"]')).toBe(_name.includes('zoom'))
  })

  it('a view of hundreds of lines counts a few at a time', async () => {
    const row = await made()
    await suggest(row, toRules('Plans my day.', long()))
    await openBot()
    await openRow()
    page.height = 17 * 400
    vi.stubGlobal('innerHeight', 17 * 500)
    await wait(1300)
    expect(part('proposal-progress').text()).toMatch(/^66 of 77 parts/)
    await wait(12_000)
    expect(part('proposal-progress').text()).toBe(
      'All 77 parts were on the screen. Accept applies the change.'
    )
  })

  it('starts again when what it changes is another text by now', async () => {
    const row = await made({ who: 'Plans my day.' })
    await suggest(row, toRules('Plans', 'Makes'))
    await openBot()
    await openRow()
    await wait(1500)
    await fs.writeFile(path.join(row.path, 'bot.md'), 'Plans my day and my night.')
    await useBotsStore().refresh()
    await until(() => values()[0] === 'Plans my day and my night.')
    await wait(800)
    await pressNow('accept')
    expect(answers()).toEqual([])
    await answer('accept')
    expect(answers()).toHaveLength(1)
  })

  it('what was seen of another suggestion counts for nothing (H3)', async () => {
    const row = await made()
    // As many parts in both: what was seen of one could pass for the other.
    for (const mark of ['one', 'two']) await suggest(row, toRules('Plans my day.', long(mark)))
    await openBot()
    await openRow(0)
    for (let y = 0; y < 300 * LINE; y += 300) {
      scrollTo(y)
      await wait(1500)
    }
    expect(part('proposal-progress').text()).toMatch(/^All /)
    page.seen.clear()
    await openRow(1)
    expect(page.scroll).toBe(0)
    expect(part('proposal-progress').text()).toMatch(/^(\d+) of \1 parts still to see/)
    await answer('accept', 1)
    expect(answers()).toEqual([])
    expect(page.seen.has(values()[1].split('\n')[0])).toBe(true)
  })

  const dayPlan = (row: BotRow, set: object, title: string): Promise<void> =>
    suggest(row, { target: 'routine', routineId: row.routines[0], set }, title)

  it('says what it changes, and which field, in the row that stays with Accept (N1)', async () => {
    const row = await made()
    await dayPlan(row, { enabled: false }, 'Turn off the test routine')
    await openBot()
    await openRow()
    const said = $('[data-dsqa-part="proposal-row"][data-open] [data-dsqa-part="proposal-target"]')
    expect(said.text()).toBe('Change Day plan · On or off')
    expect(button('accept').getAttribute('aria-describedby')).toBe(said.element.id)
    await answer('accept')
    expect(answers()).toHaveLength(1)
  })

  it('applies nothing while what it changes was not on the screen (N1)', async () => {
    const row = await made()
    await dayPlan(row, { prompt: long(), enabled: false }, 'Better words for the test routine')
    await openBot()
    page.targetCovered = true
    await openRow()
    for (let i = 0; i < 30; i++) await answer('accept')
    expect(page.seen.has(harm)).toBe(true)
    expect(answers()).toEqual([])
    page.targetCovered = false
    await answer('accept')
    expect(answers()).toHaveLength(1)
  })

  it('goes to the start of a change that opens under the view (N2)', async () => {
    const row = await made()
    await suggest(row, toRules('Plans my day.', long()))
    await openBot()
    page.below = 5000
    await openRow()
    expect(page.below).toBe(0)
  })

  it('counts at 75%, also when the window says a hair less (N3)', async () => {
    const row = await made()
    await suggest(row, toRules('Plans', 'Makes'))
    await openBot()
    vi.stubGlobal('outerWidth', 749.9)
    vi.stubGlobal('innerWidth', 1000)
    await openRow()
    await answer('accept')
    expect(answers()).toHaveLength(1)
  })

  it('draws what is hidden, and takes nothing from a bot as HTML', async () => {
    const who = 'Plans my day.\u200b\u202e <b>1\u200d</b>'
    const row = await made({ who })
    await suggest(row, toRules('Plans my day.', '<img src=x>'), '<i>Hi</i>')
    await openBot()
    await openRow()
    expect(values()[0]).toBe('Plans my day.U+200BU+202E <b>1U+200D</b>')
    expect(values()[1]).toBe('<img src=x>U+200BU+202E <b>1U+200D</b>')
    expect(part('proposals').find('img, i, b').exists()).toBe(false)
    expect(part('proposals').findAll('[data-hidden]')[0].attributes('title')).toBe(
      'Hidden character U+200B'
    )
  })

  it('text taken out is said with a word', async () => {
    const row = await made({ who: 'Plans my day.\nNever delete a file.' })
    await suggest(row, toRules('\nNever delete a file.', ''))
    await openBot()
    await openRow()
    expect(values()).toEqual(['Plans my day.\nNever delete a file.', 'Plans my day.'])
  })
})

describe('answers proposals', () => {
  it('a double click on a closed row opens it and accepts nothing', async () => {
    const row = await made()
    await suggest(row, toRules('Plans', 'Makes'))
    await openBot()
    await wait(1500)
    for (const detail of [1, 2]) await pressNow('accept', 0, detail)
    expect(has('[data-dsqa-part="proposal-change"]')).toBe(true)
    expect(answers()).toEqual([])
  })

  it('the second click of a double click never counts, however slow', async () => {
    const row = await made()
    await suggest(row, toRules('Plans', 'Makes'))
    await openBot()
    await openRow()
    await wait(1500)
    await pressNow('accept', 0, 2)
    expect(answers()).toEqual([])
    await pressNow('accept', 0, 1)
    expect(answers()).toHaveLength(1)
  })

  it('a double click on No refuses one suggestion, not the next one too (M1)', async () => {
    const row = await made({ who: 'Plans my day. One. Two. Three.' })
    for (const w of ['One', 'Two', 'Three']) await suggest(row, toRules(w, 'x'), w)
    await openBot()
    await answer('refuse')
    expect(parts('proposal-row')).toHaveLength(2)
    await wait(180)
    await pressNow('refuse')
    await wait(180)
    await pressNow('refuse', 0, 2)
    expect(answers()).toHaveLength(1)
    button('refuse').focus()
    await hold()
    expect(answers()).toHaveLength(1)
    button('refuse').focus()
    await wait(1500)
    await hold()
    expect(answers()).toHaveLength(2)
  })

  it('a row that moved under the pointer takes no press', async () => {
    const row = await made()
    await suggest(row, toRules('Plans', 'Makes'))
    await openBot()
    await openRow()
    await wait(1500)
    button('accept').dispatchEvent(new Event('pointerdown', { bubbles: true }))
    page.rowTop = 56
    await wait(1500)
    // The button went down before the row moved, and up long after.
    await pressNow('accept', 0, 1)
    expect(answers()).toEqual([])
    await pressNow('accept', 0, 1)
    expect(answers()).toHaveLength(1)
  })

  it('Accept applies it, No does not, and the focus stays in the list', async () => {
    const row = await made({ who: 'Plans my day. One. Two.' })
    await suggest(row, toRules('One', 'Uno'), 'First')
    await openBot()
    await suggest(
      row,
      { target: 'routine', routineId: row.routines[0], set: { at: ['17:00'] } },
      'Second'
    )
    await useBotsStore().refresh()
    await settle()
    expect(part('proposals').get('h3').text()).toBe('Suggested changes 2')
    const at = parts('proposal-row').findIndex((r) => r.text().includes('Second'))
    await openRow(at)
    expect(part('proposal-target').text()).toBe('Change Day plan · When')
    expect(values()).toEqual(['Every day at 08:30', 'Every day at 17:00'])
    await answer('accept', at)
    await until(() => parts('proposal-row').length === 1)
    expect((await stored()).automations[0].triggers[0]).toMatchObject({ at: ['17:00'] })
    expect(focused()).toBe(part('proposal-row').get('[data-row-main]').element)
    await answer('refuse')
    await until(() => !has('[data-dsqa-part="proposals"]'))
    expect(await rulesOf(row)).toBe('Plans my day. One. Two.')
    expect(focused()).toBe(part('title').element)
  })

  it('one whose target changed says why it was not applied, against what is there now', async () => {
    const row = await made({ who: 'Plans my day. One.' })
    await suggest(row, toRules('One', 'Uno'))
    await openBot()
    await openRow()
    await wait(1500)
    await fs.writeFile(path.join(row.path, 'bot.md'), 'Plans my day. One and more.')
    await pressNow('accept')
    await until(() => has('[data-dsqa-part="proposal-note"]'))
    expect(part('proposal-note').text()).toBe(
      'This changed since Ada suggested it. Here it is against what is there now.'
    )
    await until(() => values()[0] === 'Plans my day. One and more.')
    expect(await rulesOf(row)).toBe('Plans my day. One and more.')
    await answer('accept')
    await until(() => !has('[data-dsqa-part="proposals"]'))
    expect(await rulesOf(row)).toBe('Plans my day. Uno and more.')
  })

  it('one that no longer fits can only be refused', async () => {
    const row = await made({ who: 'Plans my day. One.' })
    await suggest(row, toRules('One', 'Uno'))
    await openBot()
    await openRow()
    await wait(1500)
    await fs.writeFile(path.join(row.path, 'bot.md'), 'Plans my day. Other.')
    await pressNow('accept')
    await until(() => has('[data-dsqa-part="proposal-note"]'))
    expect(part('proposal-note').text()).toBe('This no longer fits what is there now.')
    expect(part('proposal-row').find('[data-action="accept"]').exists()).toBe(false)
    // `bot.md` is read again a moment after the answer.
    await until(() => values()[0] === 'One')
    expect(values()).toEqual(['One', 'Uno'])
    await answer('refuse')
    await until(() => !has('[data-dsqa-part="proposals"]'))
  })

  it('one that main did not apply says so, also when it comes back as it was', async () => {
    const row = await made()
    await suggest(row, toRules('Plans', 'Makes'))
    await openBot()
    await openRow()
    const same = wholeRow().proposals[0]
    ;(window.api as unknown as Record<string, unknown>).botsProposal = async () => ({
      ok: true,
      proposal: same
    })
    await answer('accept')
    expect(part('proposal-note').text()).toContain('This changed since Ada suggested it.')
    ;(window.api as unknown as Record<string, unknown>).botsProposal = async () => ({
      ok: false,
      error: 'homeFailed'
    })
    await answer('accept')
    expect(useUiStore().toasts.at(-1)?.title).toContain('Harnu cannot read or create')
    ;(window.api as unknown as Record<string, unknown>).botsProposal = async () => ({
      ok: false,
      error: 'gone'
    })
    await answer('accept')
    expect(useUiStore().toasts.at(-1)?.title).toBe('This suggestion is not there any more.')
  })
})

describe('review opens the proposals', () => {
  it("Review in Needs you opens the bot's screen at Suggested changes", async () => {
    const row = await made()
    await suggest(row, toRules('Plans', 'Makes'))
    await open()
    await useAutomationsStore().refresh()
    await until(() => has('[data-row-id^="proposals:"]'))
    await press('[data-row-id^="proposals:"] [data-action="review"]')
    await until(() => has('[data-dsqa-part="proposal-row"]'))
    await until(() => focused() === part('proposal-row').get('[data-row-main]').element)
    expect(useAutomationsStore().nav).toEqual({ view: 'bot', id: row.bot.id })
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(
      part('proposals').element
    )
    await press('[data-action="back"]')
    expect(focused()?.closest('[data-row-id^="proposals:"]')).not.toBeNull()
  })
})

describe('routines and unread', () => {
  it('the switch turns a routine on and off, and its name opens it and comes back here', async () => {
    const row = await made()
    await openBot()
    const sw = (): DOMWrapper<Element> => part('routine-row').get('[role="switch"]')
    expect(sw().attributes('aria-checked')).toBe('true')
    expect(sw().attributes('aria-label')).toBe('Day plan')
    await sw().trigger('click')
    await until(() => sw().attributes('aria-checked') === 'false')
    expect((await stored()).automations[0].enabled).toBe(false)
    await sw().trigger('click')
    await until(() => sw().attributes('aria-checked') === 'true')
    await part('routine-row').get('[data-row-main]').trigger('click')
    await until(() => has('[data-dsqa-part="automation-detail"]'))
    expect($('[data-action="back"]').text()).toBe('Ada')
    expect(focused()).toBe($('[data-action="back"]').element)
    await press('[data-action="back"]')
    expect(useAutomationsStore().nav).toEqual({ view: 'bot', id: row.bot.id })
    expect(focused()).toBe(part('routine-row').get('[data-row-main]').element)
  })

  it('a routine that could not start says why, whole, in place of its times', async () => {
    const row = await made()
    await openBot()
    expect(part('routine-row').find('[data-warn]').exists()).toBe(false)
    const bots = path.dirname(row.path)
    for (let i = 0; i < 201; i++) await fs.mkdir(path.join(bots, `x${i}`))
    await call('automations:runNow', (await stored()).automations[0].id)
    await until(() => part('routine-row').find('[data-warn]').exists())
    const why = part('routine-row').get('[data-warn]')
    expect(why.text()).toBe(
      `${bots} has too many folders that are no bot's, so Ada does not run. Delete the ones you do not need.`
    )
    expect(why.classes()).not.toContain('truncate')
    expect(h.spawned).toEqual([])
  })

  it('Add makes a routine of this bot at once', async () => {
    const row = await made()
    await openBot()
    await press('[data-action="add-routine"]')
    await $('#automation-name').setValue('Close the day')
    await $('[data-field="prompt"] textarea').setValue('Close it.')
    await press('[data-test="save"]')
    await until(() => parts('routine-row').length === 2)
    expect((await stored()).automations.map((a) => a.ownerBot)).toEqual([row.bot.id, row.bot.id])
    expect(has('[role="dialog"]')).toBe(false)
    expect(await rulesOf(row)).toBe('Plans my day.')
  })

  it('says how many suggestions could not be read', async () => {
    const row = await made()
    await fs.writeFile(path.join(row.path, 'proposals', 'a.json'), 'no')
    await openBot()
    expect(part('unread').text()).toBe('1 suggestion could not be read.')
    await fs.writeFile(path.join(row.path, 'proposals', 'b.json'), '{}')
    await useBotsStore().refresh()
    await settle()
    expect(part('unread').text()).toBe('2 suggestions could not be read.')
  })
})

describe('opens the files', () => {
  it('bot.md and the journal in the file viewer, the notes in the Explorer, the home in the system', async () => {
    const row = await made()
    await fs.writeFile(path.join(row.path, 'memory', 'tea.md'), 'Likes tea')
    for (const d of ['2026-12-08', '2026-12-09'])
      await fs.writeFile(path.join(row.path, 'journal', `${d}.md`), 'A day')
    await openBot()
    const helpers = useHelpersStore()
    const show = vi.spyOn(helpers, 'addMarkdownHelper').mockReturnValue('p')
    const reveal = vi.spyOn(helpers, 'revealInExplorer').mockReturnValue('p')
    expect(part('memory').text()).toContain('1 note')
    expect(part('memory').text()).toContain('One file a day, 2 so far')
    await press('[data-memory="who"]')
    expect(show).toHaveBeenLastCalledWith(notes, `${row.path}/bot.md`, notes)
    expect(useSessionsStore().activeFolderPath).toBe(notes)
    await press('[data-memory="journal"]')
    expect(show).toHaveBeenLastCalledWith(notes, `${row.path}/journal/2026-12-09.md`, notes)
    await press('[data-memory="notes"]')
    expect(reveal).toHaveBeenCalledWith(notes, row.path, `${row.path}/memory`)
    await press('[data-action="open-folder"]')
    expect(opened).toEqual([row.path])
  })

  it('a first day has nothing to open but bot.md', async () => {
    await made()
    await openBot()
    expect(part('memory').text()).toContain('Nothing yet')
    expect(part('memory').text()).toContain('Starts today')
    expect(has('button[data-memory="notes"]')).toBe(false)
    expect(has('button[data-memory="journal"]')).toBe(false)
    expect(has('[data-dsqa-part="proposals"]')).toBe(false)
  })
})

describe('talk opens a session', () => {
  it.each(['the card', "the bot's screen"])('from %s, and the row names the bot', async (from) => {
    await made()
    await openBot()
    if (from === 'the card') await press('[data-action="back"]')
    // The checks of the sandbox are main's own; here it has said yes.
    const minted = '3f0b7a52-6f0e-4c1f-9d53-0a4c8f1b2d3e'
    ;(window.api as unknown as Record<string, unknown>).botsTalk = async () => ({
      ok: true,
      folder: notes,
      sessionId: minted
    })
    await press('[data-action="talk"]')
    const sessions = useSessionsStore()
    await until(() => sessions.allSessions.length === 1)
    const [row] = sessions.allSessions
    expect(row.mintedId).toBe(minted)
    expect(sessions.selectedId).toBe(row.sessionId)
    expect(sessionTitle(row, sessions.allSessions, i18n.global.t as never)).toBe('Talk with Ada')
  })
})

describe('removes a bot', () => {
  it('the last bot leaves the focus on New', async () => {
    await made()
    await openBot()
    await press('[data-action="edit-bot"]')
    await press('[data-test="bot-remove"]')
    await press('[data-test="bot-remove-confirm"]')
    await until(() => !has('[role="dialog"]'))
    await settle()
    expect(focused()).toBe($('[data-dsqa-part="new-button"]').element)
  })

  it('asks first, then takes it off the list, turns its routines off and keeps its folder', async () => {
    const row = await made()
    await made({ name: 'Bea' })
    await openBot()
    await press('[data-action="edit-bot"]')
    await press('[data-test="bot-remove"]')
    expect($('[role="dialog"]:last-of-type').text()).toBeTruthy()
    expect(body().text()).toContain('Remove Ada?')
    await press('[data-test="bot-remove-cancel"]')
    expect((await stored()).bots).toHaveLength(2)
    await press('[data-test="bot-remove"]')
    await press('[data-test="bot-remove-confirm"]')
    await until(() => !has('[role="dialog"]'))
    await settle()
    expect(parts('bot-name').map((n) => n.text())).toEqual(['Bea'])
    const kept = await stored()
    expect(kept.bots?.map((b) => b.name)).toEqual(['Bea'])
    expect(kept.automations.find((a) => a.id === row.routines[0])?.enabled).toBe(false)
    expect(await rulesOf(row)).toBe('Plans my day.')
    expect(focused()).toBe($('[data-action="open-bot"]').element)
  })
})
