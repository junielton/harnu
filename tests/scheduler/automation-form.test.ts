// @vitest-environment jsdom
/**
 * Automations P3 S-5 (AC-13): today's Scheduler form against the real `automations:*` channels.
 *
 * The window is the real takeover and store; main is the real shell and store over a temporary
 * `userData`. Only Electron is faked: `window.api.automations*` calls the handlers main registered,
 * with the JSON round trip IPC would do. `claude` is reported missing, so nothing can start.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SchedulerView from '../../src/renderer/src/components/SchedulerView.vue'
import { useSchedulerStore } from '../../src/renderer/src/stores/scheduler'
import { useSessionsStore } from '../../src/renderer/src/stores/sessions'
import { i18n } from '@renderer/i18n'
import en from '../../src/renderer/src/i18n/en.json'
import ptBR from '../../src/renderer/src/i18n/pt-BR.json'
import type { AutomationList, AutomationView } from '../../src/main/automations/ipc'
import { stubTakeoverShellTargets } from '../helpers/takeover-shell-stub'
import { realTmpdir } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => unknown
type StoreDoc = { version: number; automations: Record<string, unknown>[] }

const h = vi.hoisted(() => ({
  userDataDir: '',
  ipc: new Map<string, (event: unknown, ...args: never[]) => unknown>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: IpcHandler): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../../src/main/claude-cli', () => ({ resolveClaudePath: async () => null }))

/** One IPC round trip: what crosses is a copy, as with the real bridge. */
const call = async <T>(channel: string, ...args: unknown[]): Promise<T> => {
  const sent = args.map((a) => (a === undefined ? a : JSON.parse(JSON.stringify(a))))
  const out = await h.ipc.get(channel)!(null, ...(sent as never[]))
  return (out === undefined ? out : JSON.parse(JSON.stringify(out))) as T
}

const PROJECTS = Array.from({ length: 22 }, (_, i) => `/org/p${String(i).padStart(2, '0')}`)
const [P0, P1, P2] = PROJECTS

let stop: (() => void) | null = null
let wrapper: VueWrapper | null = null

function stubWindowApi(): void {
  const api = {
    automationsList: () => call('automations:list'),
    automationsSave: (d: unknown) => call('automations:save', d),
    automationsDelete: (id: string) => call('automations:delete', id),
    automationsSetEnabled: (id: string, on: boolean) => call('automations:setEnabled', id, on),
    automationsRunNow: (id: string, folder?: string) => call('automations:runNow', id, folder),
    automationsStopRun: (id: string, folder?: string) => call('automations:stopRun', id, folder),
    automationsRuns: (id: string) => call('automations:runs', id),
    schedulerSetPinned: (id: string, on: boolean) => call('scheduler:setPinned', id, on),
    bundledSkillsGet: async () => ({ catalog: [], enabled: {} }),
    bundledSkillsGetFolder: async () => ({}),
    skillsAvailable: async () => [],
    claudeConfigGetGlobal: async () => ({}),
    claudeConfigListEndpoints: async () => []
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t: Record<string, unknown>, k: string) {
      return k in t ? t[k] : () => () => {}
    }
  })
}

async function boot(): Promise<void> {
  vi.resetModules()
  h.ipc.clear()
  const shell = await import('../../src/main/scheduler-shell')
  const { registerAutomationsIpc } = await import('../../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerAutomationsIpc(() => null)
  stop = shell.stopSchedulerTicker
  await shell.whenSchedulerLoaded()
}

/** Let the store's 300ms debounce fire and main answer. */
async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 450))
  await flushPromises()
}

async function openScheduler(): Promise<VueWrapper> {
  wrapper?.unmount()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  stubTakeoverShellTargets()
  useSessionsStore().folders = PROJECTS.map(
    (p) => ({ path: p, alias: p.split('/').pop(), sessions: [] }) as never
  )
  wrapper = mount(SchedulerView, { attachTo: document.body, global: { plugins: [i18n] } })
  await vi.waitFor(() => expect(useSchedulerStore().loaded).toBe(true))
  await flushPromises()
  return wrapper
}

async function openSettings(w: VueWrapper): Promise<void> {
  await w.find('[data-tab="settings"]').trigger('click')
  await flushPromises()
}

const saved = async (id: string): Promise<AutomationView> =>
  (await call<AutomationList>('automations:list')).items.find((a) => a.id === id)!

const seed = (extra: Record<string, unknown> = {}): Promise<AutomationView> =>
  call('automations:save', {
    name: 'Morning plan',
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    do: { kind: 'prompt', prompt: 'plan my morning' },
    folders: [P0],
    ...extra
  })

const day = (w: VueWrapper, d: number): DOMWrapper<Element> => w.find(`[data-day="${d}"]`)
const timeInputs = (w: VueWrapper): string[] =>
  w.findAll('[data-time-input]').map((i) => (i.element as HTMLInputElement).value)
const radio = (w: VueWrapper, group: string, label: string): DOMWrapper<Element> =>
  w
    .find(`[data-field="${group}"]`)
    .findAll('[role="radio"]')
    .find((b) => b.text() === label)!

async function setTime(w: VueWrapper, index: number, value: string): Promise<void> {
  await w.findAll('[data-time-input]')[index].setValue(value)
}

async function addProject(w: VueWrapper, folder: string): Promise<void> {
  await w.find('[data-field="projects"] [data-folder-combobox-trigger]').trigger('click')
  await flushPromises()
  document.body
    .querySelector<HTMLButtonElement>(`[data-folder-path="${folder}"]`)!
    .dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-automation-form-'))
  localStorage.clear()
  await boot()
  stubWindowApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  stop?.()
  stop = null
})

describe('round trip', () => {
  it('saves days and times, the hours, three projects and If missed, and reloads them unchanged', async () => {
    const { id } = await seed()
    let w = await openScheduler()
    await openSettings(w)

    await radio(w, 'when', en.scheduler.settings.whenTimes).trigger('click')
    await flushPromises()
    // The default is weekdays at 09:00: drop Friday, add Saturday, set two times.
    await day(w, 5).trigger('click')
    await day(w, 6).trigger('click')
    await setTime(w, 0, '08:30')
    await w.find('[data-action="add-time"]').trigger('click')
    await setTime(w, 1, '14:05')

    await w.find('[data-field="hours"] [role="switch"]').trigger('click')
    await w.find('[data-hours="from"]').setValue('22:00')
    await w.find('[data-hours="to"]').setValue('06:00')

    await addProject(w, P1)
    await addProject(w, P2)

    await w.find('[data-action="more"]').trigger('click')
    await radio(w, 'if-missed', en.scheduler.settings.ifMissedSkip).trigger('click')
    await settle()

    const expected = {
      triggers: [{ kind: 'times', days: [1, 2, 3, 4, 6], at: ['08:30', '14:05'] }],
      conditions: [{ kind: 'hours', from: '22:00', to: '06:00' }],
      folders: [P0, P1, P2],
      ifMissed: 'skip'
    }
    expect(await saved(id)).toMatchObject(expected)

    // Reload: a new window, and main read from disk again.
    stop?.()
    await boot()
    w = await openScheduler()
    await openSettings(w)
    expect(
      [0, 1, 2, 3, 4, 5, 6].filter((d) => day(w, d).attributes('aria-pressed') === 'true')
    ).toEqual([1, 2, 3, 4, 6])
    expect(timeInputs(w)).toEqual(['08:30', '14:05'])
    expect((w.find('[data-hours="from"]').element as HTMLInputElement).value).toBe('22:00')
    expect((w.find('[data-hours="to"]').element as HTMLInputElement).value).toBe('06:00')
    expect(w.findAll('[data-project-chip]').map((c) => c.attributes('data-project-chip'))).toEqual([
      P0,
      P1,
      P2
    ])
    await w.find('[data-action="more"]').trigger('click')
    expect(
      radio(w, 'if-missed', en.scheduler.settings.ifMissedSkip).attributes('aria-checked')
    ).toBe('true')

    // Editing something else leaves all of it as it was.
    await w.find('[data-field="name"]').setValue('Morning plan, renamed')
    await settle()
    expect(await saved(id)).toMatchObject({ ...expected, name: 'Morning plan, renamed' })
  })

  it('goes back to an interval, and If missed follows the default of each kind', async () => {
    const { id } = await seed()
    const w = await openScheduler()
    await openSettings(w)

    await radio(w, 'when', en.scheduler.settings.whenTimes).trigger('click')
    await settle()
    expect((await saved(id)).ifMissed).toBe('run-once')

    await radio(w, 'when', en.scheduler.settings.whenInterval).trigger('click')
    await settle()
    expect(await saved(id)).toMatchObject({
      triggers: [{ kind: 'interval', everyMinutes: 30 }],
      ifMissed: 'skip'
    })
  })

  it('refuses a 13th time, a time that is not HH:MM, and an empty week', async () => {
    const at = Array.from({ length: 11 }, (_, i) => `${String(i).padStart(2, '0')}:00`)
    const { id } = await seed({ triggers: [{ kind: 'times', days: [1], at }] })
    const w = await openScheduler()
    await openSettings(w)

    await w.find('[data-action="add-time"]').trigger('click')
    await setTime(w, 11, '23:00')
    expect(w.find('[data-action="add-time"]').attributes('disabled')).toBeDefined()
    expect(w.text()).toContain(en.scheduler.settings.timesLimit)
    await w.find('[data-action="add-time"]').trigger('click')
    expect(timeInputs(w)).toHaveLength(12)

    await setTime(w, 0, '25:00')
    expect(w.text()).toContain(en.scheduler.settings.timeInvalid)
    await day(w, 1).trigger('click')
    expect(day(w, 1).attributes('aria-pressed')).toBe('true')
    await settle()
    expect((await saved(id)).triggers).toEqual([{ kind: 'times', days: [1], at: [...at, '23:00'] }])
  })

  it('refuses a 21st project, in the form and in main', async () => {
    const folders = PROJECTS.slice(0, 20)
    const { id } = await seed({ folders })
    const w = await openScheduler()
    await openSettings(w)

    expect(w.findAll('[data-project-chip]')).toHaveLength(20)
    expect(w.find('[data-field="projects"] [data-folder-combobox-trigger]').exists()).toBe(false)
    expect(w.text()).toContain(en.scheduler.settings.projectsLimit)

    useSchedulerStore().save(id, { folders: PROJECTS.slice(0, 21) })
    await settle()
    expect((await saved(id)).folders).toEqual(folders)
    expect(w.find('[data-save-error]').text()).toContain('1 to 20 projects')
  })

  it('keeps the last project', async () => {
    await seed()
    const w = await openScheduler()
    await openSettings(w)
    expect(w.find('[data-action="remove-project"]').attributes('disabled')).toBeDefined()
  })

  it('shows an automation in 3 projects under each of its folders, and edits the one', async () => {
    const { id } = await seed({ folders: [P0, P1, P2], enabled: true })
    const w = await openScheduler()

    const groups = w.findAll('[data-folder-group]')
    expect(groups.map((g) => g.attributes('data-folder-group'))).toEqual([P0, P1, P2])
    for (const g of groups) {
      expect(g.findAll('[data-worker-name]').map((n) => n.text())).toEqual(['Morning plan'])
    }

    const rows = w.findAll('[role="option"][data-row-key]')
    await rows[2].trigger('click')
    expect(w.findAll('[role="option"][aria-selected="true"]')).toHaveLength(1)
    await openSettings(w)
    await w.find('[data-field="name"]').setValue('One name')
    await settle()
    expect(w.findAll('[data-worker-name]').map((n) => n.text())).toEqual([
      'One name',
      'One name',
      'One name'
    ])
    expect((await saved(id)).folders).toEqual([P0, P1, P2])
  })

  it('pins an automation that runs on days and times', async () => {
    const { id } = await seed({ triggers: [{ kind: 'times', days: [1], at: ['08:30'] }] })
    const w = await openScheduler()
    await w.find('[data-action="pin"]').trigger('click')
    await settle()
    expect((await saved(id)).pinnedAt).toBeTypeOf('number')
    expect(w.find('[data-save-error]').exists()).toBe(false)
  })

  it('has every scheduler string in both locale files', () => {
    const keys = (o: object, prefix = ''): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        typeof v === 'string' ? [`${prefix}${k}`] : keys(v as object, `${prefix}${k}.`)
      )
    expect(keys(ptBR.scheduler)).toEqual(keys(en.scheduler))
    for (const k of ['whenInterval', 'whenTimes', 'onlyIf', 'projects', 'ifMissed'] as const) {
      expect(en.scheduler.settings[k]).toBeTruthy()
      expect(ptBR.scheduler.settings[k]).not.toBe(en.scheduler.settings[k])
    }
  })

  /** Rewrite main's store file, then start main again over it. */
  async function rewriteStore(change: (doc: StoreDoc) => void): Promise<void> {
    stop?.()
    const file = path.join(h.userDataDir, 'automations.json')
    const doc = JSON.parse(await fs.readFile(file, 'utf8')) as StoreDoc
    change(doc)
    await fs.writeFile(file, JSON.stringify(doc))
    await boot()
  }

  it('does not show a skip as the state of a row, only in its history', async () => {
    const { id } = await seed({ enabled: false })
    const line = (startedAt: number, extra: object): string =>
      JSON.stringify({
        workerId: id,
        startedAt,
        endedAt: startedAt + 1000,
        durationMs: 1000,
        result: '',
        terminalReason: '',
        numTurns: 1,
        costUsd: 0,
        tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
        denials: [],
        folder: P0,
        ...extra
      })
    await fs.mkdir(path.join(h.userDataDir, 'scheduler-runs'), { recursive: true })
    await fs.writeFile(
      path.join(h.userDataDir, 'scheduler-runs', `${id}.jsonl`),
      `${line(1000, { status: 'error' })}\n${line(2000, { status: 'skipped', skipReason: 'condition' })}\n`
    )
    const w = await openScheduler()
    await vi.waitFor(() => expect(w.findAll('[data-dsqa="run-row"]')).toHaveLength(2))
    const ticks = w.find('[role="option"]').findAll('[data-tick]')
    expect(ticks.map((t) => t.attributes('data-tick')).slice(-2)).toEqual(['none', 'error'])

    await w.findAll('[data-dsqa="run-row"]')[0].trigger('click')
    expect(w.text()).toContain(en.scheduler.detail.runDetail.skipped.condition)
  })

  it('names a paused project on its chip, and offers nothing to run where the folder is gone', async () => {
    await seed({ folders: [P0, P1, P2], enabled: true })
    await rewriteStore((doc) => {
      const paused = (why: string): object => ({
        failureStreak: 0,
        seenKeys: [],
        paused: { why, since: 1 }
      })
      doc.automations[0].perFolder = { [P1]: paused('sign-in'), [P2]: paused('folder-gone') }
    })
    const w = await openScheduler()
    const rows = w.findAll('[role="option"]')
    expect(rows[1].text()).toContain(en.scheduler.row.pausedSignIn)
    expect(rows[2].text()).toContain(en.scheduler.row.pausedFolderGone)
    expect(rows[2].find('[data-action="try-again"]').exists()).toBe(false)
    const runButton = `[aria-label="${en.scheduler.row.runNow}"]`
    expect(rows[0].find(runButton).exists()).toBe(true)
    expect(rows[2].find(runButton).exists()).toBe(false)

    await openSettings(w)
    const chips = w.findAll('[data-project-chip]').map((c) => c.text())
    expect(chips).toEqual([
      'p00',
      `p01${en.scheduler.settings.pausedSignIn}`,
      `p02${en.scheduler.settings.pausedFolderGone}`
    ])
  })

  it('runs and lists as next only what main says, in the project of the row', async () => {
    const on = await seed({
      name: 'Armed',
      folders: [P0, P1],
      enabled: true,
      triggers: [{ kind: 'times', days: [0, 1, 2, 3, 4, 5, 6], at: ['08:30'] }]
    })
    await seed({ name: 'Switched off', folders: [P2] })
    const w = await openScheduler()
    const upNextRows = w.findAll('[data-up-next-row]').map((r) => r.text())
    expect(upNextRows).toHaveLength(2)
    expect(upNextRows.every((text) => text.includes('Armed'))).toBe(true)
    expect(w.find('[data-worker-when]').text()).toBe('daily 08:30')

    const run = vi.spyOn(window.api, 'automationsRunNow')
    await w
      .findAll('[role="option"]')[1]
      .find(`[aria-label="${en.scheduler.row.runNow}"]`)
      .trigger('click')
    await flushPromises()
    expect(run).toHaveBeenCalledWith(on.id, P1)
  })

  it('on a file from a newer Harnu, lists the automations and says why a save fails', async () => {
    await seed()
    await rewriteStore((doc) => {
      doc.version = 99
    })
    const w = await openScheduler()
    expect(w.findAll('[data-worker-name]').map((n) => n.text())).toEqual(['Morning plan'])
    expect(w.find('[data-read-only]').text()).toContain(en.scheduler.readOnly)

    await openSettings(w)
    await w.find('[data-field="name"]').setValue('Changed')
    await settle()
    expect(w.find('[data-save-error]').text()).toContain(en.scheduler.notSaved)
    expect((w.find('[data-field="name"]').element as HTMLInputElement).value).toBe('Morning plan')
  })

  it('does not leave the only time emptied on screen', async () => {
    await seed({ triggers: [{ kind: 'times', days: [1], at: ['08:30'] }] })
    const w = await openScheduler()
    await openSettings(w)
    await setTime(w, 0, '')
    expect(timeInputs(w)).toEqual(['08:30'])
  })
})
