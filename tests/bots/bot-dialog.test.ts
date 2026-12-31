// @vitest-environment jsdom
/**
 * Automations P8 S-6: the New menu and the bot form (design.md §6 "New menu", "Bot form"), over the real
 * Automations screen and the app's own main process: the window's `bots:*` and `automations:*` calls reach the
 * handlers main registers, on a data folder and projects of their own. Only the edges are replaced.
 *
 * `creates and edits` is AC-27, `not on windows` is AC-56.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { createPinia, setActivePinia } from 'pinia'
import AutomationsView from '../../src/renderer/src/components/AutomationsView.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { BOT_NAME_LIMIT, BOT_WHO_LIMIT, clampBytes } from '../../src/renderer/src/lib/bots-view'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import { useBotsStore } from '../../src/renderer/src/stores/bots'
import { useSessionsStore } from '../../src/renderer/src/stores/sessions'
import { useUiStore } from '../../src/renderer/src/stores/ui'
import { NAME_LIMIT, WHO_LIMIT } from '../../src/main/bots/bots-core'
import type { AutomationsStore } from '../../src/main/automations/types'
import type { BotSaved } from '../../src/main/bots/ipc'
import { mkRealTmp } from '../helpers/tmp'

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
const realPlatform = process.platform
let root = ''
let notes = ''
let portal = ''
let stop: (() => void) | null = null
let shell: typeof import('../../src/main/scheduler-shell')
const listeners = new Map<string, Set<(payload: unknown) => void>>()
const answered = new Set<string>()
const calls: { channel: string; args: unknown[] }[] = []
/** What the window asked main for and has no answer to yet. */
const unanswered = new Set<Promise<unknown>>()

/** As IPC does: what crosses is a copy. */
async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  calls.push({ channel, args })
  const asked = h.ipc.get(channel)!(null, ...(args as never[]))
  unanswered.add(asked)
  try {
    const answer = structuredClone(await asked) as T
    answered.add(channel)
    return answer
  } finally {
    unanswered.delete(asked)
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
    botsTalk: 'bots:talk'
  }
  const api: Record<string, unknown> = {
    ...Object.fromEntries(
      Object.entries(CHANNEL).map(([k, c]) => [k, (...a: unknown[]) => call(c, ...a)])
    ),
    onAutomationsChanged: on('automations:changed'),
    onAutomationsNeedsChanged: on('automations:needsChanged'),
    onBotsChanged: on('bots:changed'),
    skillsAvailable: async () => [],
    githubPullsUrl: async () => null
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
/** Until main answered all it was asked, a save included, and the window drew it. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 5))
    while (unanswered.size > 0) await Promise.allSettled(unanswered)
    await flushPromises()
  }
}
const until = async (what: () => boolean): Promise<void> => {
  await vi.waitFor(
    async () => {
      await flushPromises()
      if (!what()) throw new Error('not yet')
    },
    { timeout: 5000, interval: 20 }
  )
}
const press = async (sel: string): Promise<void> => {
  await $(sel).trigger('click')
  await settle()
}
const stored = async (): Promise<AutomationsStore> =>
  JSON.parse(await fs.readFile(path.join(h.userDataDir, 'automations.json'), 'utf8'))
const title = (): string => $('[role="dialog"] h2').text()

async function open(): Promise<void> {
  installApi()
  const folder = (p: string): never =>
    ({ path: p, alias: path.basename(p), sessions: [], expanded: false, pinned: true }) as never
  useSessionsStore().folders.push(folder(notes), folder(portal))
  view = mount(AutomationsView, { attachTo: document.body, global: { plugins: [i18n] } })
  await until(() => useAutomationsStore().loaded && useBotsStore().rows.length > 0)
  await settle()
}

/** New, then an item of its menu. */
async function menu(item?: 'automation' | 'bot', from = 'new-button'): Promise<string[]> {
  await press(
    from === 'new-button'
      ? '#takeover-shell-actions [data-dsqa-part="new-button"]'
      : '#takeover-shell-actions [data-action="new-here"]'
  )
  const items = body()
    .findAll('[data-dsqa-part="new-menu"] [role="menuitem"]')
    .map((i) => i.text())
  if (item) await press(`[data-menu-item="${item}"]`)
  return items
}
/** Pick where the bot lives. */
async function livesIn(label: string): Promise<void> {
  await press('[data-field="home"] [data-folder-combobox-trigger]')
  const option = body()
    .findAll('[data-folder-combobox-panel] [role="option"]')
    .find((o) => o.text().includes(label))
  await option!.trigger('click')
  await option!.trigger('mousedown')
  await settle()
}
async function addRoutine(name: string, prompt: string): Promise<void> {
  await press('[data-test="add-routine"]')
  await $('#automation-name').setValue(name)
  await $('[data-field="prompt"] textarea').setValue(prompt)
  await press('[data-test="save"]')
}
const save = (): Promise<void> => press('[data-test="bot-save"]')
const refusal = (field: string): string => $(`[data-refusal="${field}"]`).text()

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
/**
 * Open the form of the one bot, and wait for what `bots:get` says to the form. The bot's own screen asks the same,
 * so an answer alone is not enough: until the form has its own, its main button is off and a press does nothing.
 */
async function openCard({ canSave = true } = {}): Promise<void> {
  await press('[data-dsqa-part="bot-card"] [data-action="open-bot"]')
  await press('[data-action="edit-bot"]')
  await until(() => answered.has('bots:get'))
  if (canSave) await until(() => has('[data-test="bot-save"]:enabled'))
  await settle()
}

beforeEach(async () => {
  root = mkRealTmp('harnu-bot-dialog-')
  h.userDataDir = path.join(root, 'data')
  h.spawned = []
  calls.length = 0
  answered.clear()
  unanswered.clear()
  listeners.clear()
  notes = path.join(root, 'work', 'notes')
  portal = path.join(root, 'work', 'portal')
  for (const d of [h.userDataDir, notes, portal]) await fs.mkdir(d, { recursive: true })
  process.env.HOME = root
  document.body.innerHTML =
    '<div id="takeover-shell-icon"></div><div id="takeover-shell-actions"></div>'
  localStorage.clear()
  setActivePinia(createPinia())
  await boot()
}, 60_000)

afterEach(() => {
  view?.unmount()
  view = null
  stop?.()
  stop = null
  Object.defineProperty(process, 'platform', { value: realPlatform })
  vi.restoreAllMocks()
  if (realHome === undefined) delete process.env.HOME
  else process.env.HOME = realHome
})

describe('the New menu', () => {
  it('New opens a menu of what can be made, and no dialog', async () => {
    await made()
    await open()
    expect(await menu()).toEqual([
      'AutomationA rule that runs again and again',
      'WorkerOne job that ends when its goal is met',
      'BotA helper with a memory and routines'
    ])
    expect(has('[role="dialog"]')).toBe(false)
    const button = $('[data-dsqa-part="new-button"]')
    expect(button.attributes('aria-haspopup')).toBe('menu')
    expect(button.attributes('aria-expanded')).toBe('true')
  })

  it('is walked with the keyboard, and Esc closes it and nothing else', async () => {
    await made()
    await open()
    useAutomationsStore().open('project', notes)
    await settle()
    await menu(undefined, 'new-here')
    const focused = (): string | null =>
      document.activeElement?.getAttribute('data-menu-item') ?? null
    const key = async (k: string): Promise<void> => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
      )
      await settle()
    }
    expect(focused()).toBe('automation')
    await key('ArrowDown')
    expect(focused()).toBe('worker')
    await key('ArrowDown')
    expect(focused()).toBe('bot')
    await key('ArrowDown')
    expect(focused()).toBe('automation')
    await key('End')
    expect(focused()).toBe('bot')
    await key('Escape')
    expect(has('[data-dsqa-part="new-menu"]')).toBe(false)
    expect(document.activeElement).toBe($('[data-action="new-here"]').element)
    expect(useAutomationsStore().nav).toEqual({ view: 'project', id: notes })
  })

  it('gives the focus back to what opened the form, when it closes', async () => {
    await made()
    await open()
    const button = $('[data-dsqa-part="new-button"]').element as HTMLElement
    await menu('bot')
    expect(document.activeElement).not.toBe(button)
    await $('[data-test="bot-cancel"]').trigger('click')
    await settle()
    expect(document.activeElement).toBe(button)
    await press('[data-dsqa-part="bot-card"] [data-action="open-bot"]')
    const edit = $('[data-action="edit-bot"]').element as HTMLElement
    edit.focus()
    edit.click()
    await settle()
    expect(title()).toBe('Edit bot')
    await $('[data-test="bot-cancel"]').trigger('click')
    await settle()
    expect(document.activeElement).toBe(edit)
  })

  it('New here opens the bot form with the project as its home', async () => {
    await made()
    await open()
    useAutomationsStore().open('project', portal)
    await settle()
    await menu('bot', 'new-here')
    expect(title()).toBe('New bot')
    expect($('[data-field="home"] [data-folder-combobox-trigger]').text()).toBe('portal')
  })
})

describe('creates and edits', () => {
  it('a bot in a project: its home, who it is and its routines', async () => {
    await made({ name: 'First', folder: portal })
    await open()
    await menu('bot')
    expect(title()).toBe('New bot')
    expect(body().findAll('[data-dsqa-part="connectors-field"]')).toHaveLength(0)
    expect($('[data-field="home"] [data-folder-combobox-trigger]').text()).toBe(
      'General, in ~/Harnu/bots'
    )
    await $('#bot-name').setValue('  Ada ')
    expect($('[role="dialog"] [data-dsqa-part="bot-avatar"]').text()).toBe('A')
    await livesIn('notes')
    await $('#bot-who').setValue('Plans my day from my notes.')
    await addRoutine('Day plan', 'Plan the day.')
    await addRoutine('Tune-up', 'Tidy the notes.')
    const rows = (): string[] =>
      body()
        .findAll('[data-test="routine-row"]')
        .map((r) => r.text())
    expect(rows()).toEqual(['Day plan · Every 30 minutes', 'Tune-up · Every 30 minutes'])
    // The second one starts off.
    await body().findAll('[data-test="routine-row"] [role="switch"]')[1].trigger('click')
    // Nothing is written before Create bot.
    expect((await stored()).bots).toHaveLength(1)
    await save()
    await until(() => !has('[role="dialog"]'))

    const { bots, automations, version } = await stored()
    const ada = bots!.find((b) => b.name === 'Ada')!
    expect(version).toBe(2)
    expect(ada).toMatchObject({ home: 'repo', folder: notes, slug: 'ada' })
    expect(await fs.readFile(path.join(notes, '.harnu/bots/ada/bot.md'), 'utf8')).toBe(
      'Plans my day from my notes.'
    )
    expect(
      automations
        .filter((a) => a.ownerBot === ada.id)
        .map((a) => [a.name, a.enabled, a.subject, a.folders])
    ).toEqual([
      ['Day plan', true, 'personal', [notes]],
      ['Tune-up', false, 'personal', [notes]]
    ])
    // The screen has it without a reload.
    const names = (): string[] =>
      body()
        .findAll('[data-dsqa-part="bot-name"]')
        .map((n) => n.text())
    await until(() => names().length === 2)
    expect(names()).toEqual(['Ada', 'First'])
  })

  it('a general bot, in a folder of its own', async () => {
    await made({ name: 'First', folder: portal })
    await open()
    await menu('bot')
    await $('#bot-name').setValue('Rex')
    await $('#bot-who').setValue('Reviews.')
    await save()
    await until(() => !has('[role="dialog"]'))
    expect(await fs.readFile(path.join(root, 'Harnu/bots/rex/bot.md'), 'utf8')).toBe('Reviews.')
  })

  it('edits its name, who it is and its routines; its place is fixed', async () => {
    const ada = await made()
    await open()
    await openCard()
    expect(title()).toBe('Edit bot')
    expect(($('#bot-name').element as HTMLInputElement).value).toBe('Ada')
    expect(($('#bot-who').element as HTMLTextAreaElement).value).toBe('Plans my day.')
    expect(has('[data-field="home"] button')).toBe(false)
    expect($('[data-field="home"] [data-test="fixed-place"]').text()).toBe('notes')
    expect($('[data-test="routine-row"]').text()).toBe('Day plan · Every day at 08:30')

    // A routine that exists is an automation like any other: its switch and its dialog save at once.
    await press('[data-test="routine-row"] [role="switch"]')
    expect((await stored()).automations[0].enabled).toBe(false)
    await press('[data-test="routine-row"] [data-action="edit-routine"]')
    expect(body().findAll('[role="dialog"]')).toHaveLength(2)
    expect(body().findAll('[data-test="project-chip"] button')).toHaveLength(0)
    expect(has('[data-field="project"] [data-folder-combobox-trigger]')).toBe(false)
    await $('#automation-name').setValue('Morning plan')
    await press('[data-test="save"]')
    // Its dialog covers the form until the save is answered.
    await until(() => body().findAll('[role="dialog"]').length === 1)
    expect((await stored()).automations[0]).toMatchObject({
      name: 'Morning plan',
      ownerBot: ada.bot.id,
      subject: 'personal',
      folders: [notes]
    })
    expect(title()).toBe('Edit bot')

    await $('#bot-name').setValue('Ada Two')
    await $('#bot-who').setValue('Plans my week.')
    await addRoutine('Close the day', 'Close it.')
    await save()
    await until(() => !has('[role="dialog"]'))
    const { bots, automations } = await stored()
    expect(bots).toEqual([{ ...ada.bot, name: 'Ada Two', real: ada.bot.folder }])
    expect(automations.map((a) => [a.name, a.ownerBot])).toEqual([
      ['Morning plan', ada.bot.id],
      ['Close the day', ada.bot.id]
    ])
    expect(await fs.readFile(path.join(ada.path, 'bot.md'), 'utf8')).toBe('Plans my week.')
  })

  it('does not send back instructions the operator did not change', async () => {
    const ada = await made()
    await open()
    await openCard()
    // Edited by hand while the form is open: a save of the name keeps that.
    await fs.writeFile(path.join(ada.path, 'bot.md'), 'Edited by hand.')
    await $('#bot-name').setValue('Ada Two')
    await save()
    await until(() => !has('[role="dialog"]'))
    expect(await fs.readFile(path.join(ada.path, 'bot.md'), 'utf8')).toBe('Edited by hand.')
  })

  it('two quick presses of the main button make one bot', async () => {
    await made({ name: 'First', folder: portal })
    await open()
    await menu('bot')
    await $('#bot-name').setValue('Rex')
    await $('#bot-who').setValue('Reviews.')
    calls.length = 0
    const button = $('[data-test="bot-save"]').element as HTMLButtonElement
    // Before the window draws the button as disabled.
    button.click()
    button.click()
    await until(() => !has('[role="dialog"]'))
    expect(calls.filter((c) => c.channel === 'bots:save')).toHaveLength(1)
    expect((await stored()).bots!.map((b) => b.name)).toEqual(['First', 'Rex'])
  })

  it('a save that cannot be written says so, with the cause and no file of ours', async () => {
    await made()
    await open()
    await menu('bot')
    await $('#bot-name').setValue('Rex')
    await $('#bot-who').setValue('Reviews.')
    const api = (window as unknown as { api: Record<string, unknown> }).api
    api.botsSave = async () => {
      throw new Error(
        "Error invoking remote method 'bots:save': Error: EACCES: permission denied, open '/data/.automations.json.7.ab.tmp'"
      )
    }
    await save()
    expect($('[data-test="bot-error"]').text()).toBe('Not saved. EACCES: permission denied')
    expect(($('#bot-who').element as HTMLTextAreaElement).value).toBe('Reviews.')
  })

  it('keeps the focus in the form when a routine not saved yet is removed', async () => {
    await made()
    await open()
    await menu('bot')
    await addRoutine('One', 'One.')
    await addRoutine('Two', 'Two.')
    const removeFirst = async (): Promise<void> => {
      const x = $('[data-action="remove-routine"]').element as HTMLElement
      x.focus()
      x.click()
      await settle()
    }
    await removeFirst()
    expect(document.activeElement?.textContent).toContain('Two')
    await removeFirst()
    expect(document.activeElement).toBe($('[data-test="add-routine"]').element)
  })

  it('says what is missing under its field, and what main refuses', async () => {
    await made()
    await open()
    await menu('bot')
    expect(has('[data-refusal]')).toBe(false)
    await save()
    expect(refusal('name')).toBe('Give it a name.')
    expect(refusal('who')).toBe('Say who it is.')
    expect($('#bot-name').attributes('aria-invalid')).toBe('true')
    expect(calls.filter((c) => c.channel === 'bots:save')).toHaveLength(1) // the one `made` sent
    await $('#bot-name').setValue('Ada')
    expect(has('[data-refusal="name"]')).toBe(false)
    await $('#bot-who').setValue('Another.')
    await livesIn('notes')
    await save()
    await until(() => has('[data-refusal="name"]'))
    expect(refusal('name')).toBe('There is already a bot with this name here.')
    await fs.mkdir(path.join(notes, '.harnu/bots/rex'), { recursive: true })
    await fs.writeFile(path.join(notes, '.harnu/bots/rex/old.md'), 'x')
    await $('#bot-name').setValue('Rex')
    expect(has('[data-refusal="name"]')).toBe(false)
    await save()
    await until(() => has('[data-refusal="name"]'))
    expect(refusal('name')).toBe('There is already a folder with this name, and it is not empty.')
    expect((await stored()).bots).toHaveLength(1)
  })

  it('stops at the limits main has', async () => {
    expect([BOT_NAME_LIMIT, BOT_WHO_LIMIT]).toEqual([NAME_LIMIT, WHO_LIMIT])
    expect(clampBytes('aé', 2)).toBe('a')
    expect(clampBytes('aé', 3)).toBe('aé')
    await made()
    await open()
    await menu('bot')
    expect($('#bot-name').attributes('maxlength')).toBe(String(NAME_LIMIT))
    await $('#bot-who').setValue('é'.repeat(WHO_LIMIT))
    const who = ($('#bot-who').element as HTMLTextAreaElement).value
    expect(Buffer.byteLength(who, 'utf8')).toBe(WHO_LIMIT)
  })

  it('a bot whose files are gone: the form says so, and a save with its instructions makes them again', async () => {
    const ada = await made()
    await fs.rm(ada.path, { recursive: true })
    await open()
    await openCard()
    expect($('[data-test="bot-blocked"]').text()).toBe(
      `${ada.path} is missing, so Ada does not run. Save its instructions to create it again.`
    )
    expect(($('#bot-who').element as HTMLTextAreaElement).value).toBe('')
    await save()
    expect(refusal('who')).toBe('Say who it is.')
    await $('#bot-who').setValue('Plans my day again.')
    await save()
    await until(() => !has('[role="dialog"]'))
    expect(await fs.readFile(path.join(ada.path, 'bot.md'), 'utf8')).toBe('Plans my day again.')
    expect(has('[data-dsqa-part="bot-line"][data-warn]')).toBe(false)
  })

  it('a bot whose files a save cannot bring back: nothing to type into, and no Save', async () => {
    const ada = await made()
    await fs.rename(ada.path, `${ada.path}-was`)
    await fs.symlink(`${ada.path}-was`, ada.path)
    await open()
    await openCard({ canSave: false })
    expect($('[data-test="bot-blocked"]').text()).toBe(
      `${ada.path} is a link to another place, so Ada does not run.`
    )
    expect(($('#bot-who').element as HTMLTextAreaElement).disabled).toBe(true)
    expect(($('[data-test="bot-save"]').element as HTMLButtonElement).disabled).toBe(true)
    expect(($('[data-test="bot-remove"]').element as HTMLButtonElement).disabled).toBe(false)
  })

  it('a bot whose project leads elsewhere: a save waits until the operator chooses that folder', async () => {
    const ada = await made()
    const moved = path.join(root, 'work', 'moved')
    await fs.rename(notes, moved)
    await fs.symlink(moved, notes)
    await open()
    await openCard({ canSave: false })
    const strip = (): string => $('[data-test="bot-blocked"] span').text()
    expect(strip()).toBe(
      `${notes} is not the folder you chose any more: it leads to ${moved} now. So Ada does not run. Put the folder back, or choose it again in the form.`
    )
    const button = (): HTMLButtonElement => $('[data-test="bot-save"]').element as HTMLButtonElement
    expect(button().disabled).toBe(true)
    await until(() => has('[data-test="bot-choose-again"]'))
    expect($('[data-test="bot-choose-again"]').attributes('title')).toBe(moved)
    await press('[data-test="bot-choose-again"]')
    expect(strip()).toBe(`When you save, Ada works in ${moved}.`)
    expect(document.activeElement).toBe(button())
    // It leads to a third place before they press Save.
    await fs.rm(notes)
    await fs.symlink(portal, notes)
    await save()
    await until(() => has('[data-refusal="home"]'))
    expect(refusal('home')).toContain(`it leads to ${portal} now`)
    expect(button().disabled).toBe(true)
    expect((await stored()).bots[0]).toMatchObject({ id: ada.bot.id, real: notes })
    await fs.rm(notes)
    await fs.symlink(moved, notes)
    await until(() => $('[data-test="bot-choose-again"]').attributes('title') === portal)
    await press('[data-test="bot-choose-again"]')
    await save()
    await until(() => refusal('home').includes(`it leads to ${moved} now`))
    await until(() => $('[data-test="bot-choose-again"]').attributes('title') === moved)
    await press('[data-test="bot-choose-again"]')
    await save()
    await until(() => !has('[role="dialog"]'))
    expect((await stored()).bots[0]).toMatchObject({ folder: notes, real: moved })
  })

  it('a new bot in a folder that is a link: the form says where it leads, and saves on yes', async () => {
    const real = path.join(root, 'work', 'real')
    await fs.mkdir(real)
    await fs.rm(notes, { recursive: true })
    await fs.symlink(real, notes)
    await made({ name: 'Zoe', folder: portal, newRoutines: [] })
    await open()
    await menu('bot')
    await livesIn('notes')
    await $('#bot-name').setValue('Ada')
    await $('#bot-who').setValue('Plans my day.')
    const ask = (): string => $('[data-test="linked-ask"] span').text()
    await save()
    await until(() => has('[data-test="linked-ask"]'))
    expect(ask()).toBe(`This folder is a link to ${real}.`)
    // Save is not a yes.
    calls.length = 0
    await save()
    await until(() => has('[data-test="linked-ask"]'))
    expect(calls.find((c) => c.channel === 'bots:save')!.args[0]).not.toHaveProperty('chosen')
    // It leads to a third place before they say yes.
    await fs.rm(notes)
    await fs.symlink(portal, notes)
    await press('[data-test="linked-yes"]')
    await until(() => has('[data-test="linked-ask"]') && ask().includes(portal))
    expect((await stored()).bots.map((b) => b.name)).toEqual(['Zoe'])
    // Another folder: what was said is of the one before.
    await livesIn('portal')
    expect(has('[data-test="linked-ask"]')).toBe(false)
    await livesIn('notes')
    await fs.rm(notes)
    await fs.symlink(real, notes)
    await save()
    await until(() => has('[data-test="linked-ask"]'))
    await press('[data-test="linked-yes"]')
    await until(() => !has('[role="dialog"]'))
    expect((await stored()).bots[1]).toMatchObject({ name: 'Ada', folder: notes, real })
  })

  it('Remove bot asks first, then takes it off the list and leaves its folder', async () => {
    const ada = await made()
    await open()
    await openCard()
    await press('[data-test="bot-remove"]')
    expect(body().findAll('[role="dialog"]').at(-1)!.text()).toContain('Remove Ada?')
    await press('[data-test="bot-remove-cancel"]')
    expect((await stored()).bots).toHaveLength(1)
    await press('[data-test="bot-remove"]')
    await press('[data-test="bot-remove-confirm"]')
    await until(() => !has('[role="dialog"]'))
    const { bots, automations } = await stored()
    expect(bots).toEqual([])
    expect(automations.map((a) => a.enabled)).toEqual([false])
    expect(await fs.readFile(path.join(ada.path, 'bot.md'), 'utf8')).toBe('Plans my day.')
    await until(() => has('[data-dsqa-part="new-button"]'))
    expect(has('[data-dsqa-part="bot-card"]')).toBe(false)
    expect(document.activeElement).toBe($('[data-dsqa-part="new-button"]').element)
  })

  it('after Remove bot the focus is on the next card', async () => {
    await made()
    await made({ name: 'Bea' })
    await open()
    await openCard()
    await press('[data-test="bot-remove"]')
    await press('[data-test="bot-remove-confirm"]')
    await until(() => !has('[role="dialog"]') && has('[data-action="open-bot"]'))
    await settle()
    expect(document.activeElement).toBe($('[data-action="open-bot"]').element)
    expect(document.activeElement?.textContent?.trim()).toBe('Bea')
  })
})

describe('not on windows', () => {
  it('the New menu has no Bot, from New and from New here', async () => {
    await made()
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    await open()
    expect(await menu()).toEqual([
      'AutomationA rule that runs again and again',
      'WorkerOne job that ends when its goal is met'
    ])
    await press('[data-menu-item="automation"]')
    expect(title()).toBe('New automation')
    useAutomationsStore().closeDialog()
    useAutomationsStore().open('project', notes)
    await settle()
    expect(await menu(undefined, 'new-here')).toEqual([
      'AutomationA rule that runs again and again',
      'WorkerOne job that ends when its goal is met'
    ])
  })

  it('a stored bot does not run: neither Talk nor a routine starts, read only or not', async () => {
    const ada = await made({
      newRoutines: ['observe', 'act'].map((mode) => ({
        ...(draft().newRoutines as object[])[0],
        name: mode,
        mode
      }))
    })
    // The real check of the sandbox runs, on a computer that says it is Windows.
    Object.defineProperty(process, 'platform', { value: 'win32' })
    await boot()
    await open()
    await press('[data-dsqa-part="bot-card"] [data-action="talk"]')
    await until(() => useUiStore().toasts.length > 0)
    expect(useUiStore().toasts.map((x) => x.title)).toEqual([
      'Ada is paused: this computer cannot protect the rules of Ada while it runs commands'
    ])
    expect(useSessionsStore().allSessions).toEqual([])
    for (const id of ada.routines) await shell.runAutomationNow(id).catch(() => undefined)
    await settle()
    expect(h.spawned).toEqual([])
    expect(await fs.readdir(path.join(h.userDataDir, 'bot-sessions')).catch(() => [])).toEqual([])
    expect(useBotsStore().rows).toHaveLength(1)
  })

  it('and the same bot does start one elsewhere, so the test above can fail', async () => {
    const ada = await made()
    await shell.runAutomationNow(ada.routines[0]).catch(() => undefined)
    await until(() => h.spawned.length > 0)
  })
})
