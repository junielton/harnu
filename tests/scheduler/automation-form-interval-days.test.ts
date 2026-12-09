// @vitest-environment jsdom
/**
 * Automations P4, step "Interval triggers take days" (ac-3): today's Scheduler form shows the same
 * day buttons for an interval as for days and times, all on by default; the last day cannot be
 * released (same refusal line); all seven on stores no days; the days survive a change of minutes
 * and a switch to days and times and back.
 *
 * Same harness as `automation-form.test.ts`: the real takeover and store in the window, the real
 * shell and store in main over a temporary `userData`; only Electron is faked.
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
import type { AutomationList, AutomationView } from '../../src/main/automations/ipc'
import { stubTakeoverShellTargets } from '../helpers/takeover-shell-stub'
import { realTmpdir } from '../helpers/tmp'

type IpcHandler = (event: unknown, ...args: never[]) => unknown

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
const [P0] = PROJECTS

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
const radio = (w: VueWrapper, group: string, label: string): DOMWrapper<Element> =>
  w
    .find(`[data-field="${group}"]`)
    .findAll('[role="radio"]')
    .find((b) => b.text() === label)!

beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-interval-days-form-'))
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

const ALL = [0, 1, 2, 3, 4, 5, 6]
const pressed = (w: VueWrapper): number[] =>
  ALL.filter((d) => day(w, d).attributes('aria-pressed') === 'true')

describe('ac-3: the editor shows day buttons for intervals, all on by default', () => {
  it('an interval shows the seven day buttons, all on, beside its minutes', async () => {
    await seed()
    const w = await openScheduler()
    await openSettings(w)
    expect(w.find('[data-field="every"]').exists()).toBe(true)
    expect(w.findAll('[data-day]')).toHaveLength(7)
    expect(pressed(w)).toEqual(ALL)
  })

  it('stores the chosen days, reloads them, and stores none once all seven are on again', async () => {
    const { id } = await seed()
    let w = await openScheduler()
    await openSettings(w)
    await day(w, 6).trigger('click')
    await day(w, 0).trigger('click')
    await settle()
    expect((await saved(id)).triggers).toEqual([
      { kind: 'interval', everyMinutes: 30, days: [1, 2, 3, 4, 5] }
    ])

    stop?.()
    await boot()
    w = await openScheduler()
    await openSettings(w)
    expect(pressed(w)).toEqual([1, 2, 3, 4, 5])

    await day(w, 0).trigger('click')
    await day(w, 6).trigger('click')
    await settle()
    const [trigger] = (await saved(id)).triggers
    expect(trigger).toEqual({ kind: 'interval', everyMinutes: 30 })
    expect(Object.keys(trigger)).toEqual(['kind', 'everyMinutes'])
  })

  it('keeps the last day on, with the same refusal line as days and times', async () => {
    const { id } = await seed({ triggers: [{ kind: 'interval', everyMinutes: 30, days: [3] }] })
    const w = await openScheduler()
    await openSettings(w)
    expect(w.text()).not.toContain(en.scheduler.settings.daysEmpty)
    await day(w, 3).trigger('click')
    expect(day(w, 3).attributes('aria-pressed')).toBe('true')
    expect(w.text()).toContain(en.scheduler.settings.daysEmpty)
    await settle()
    expect((await saved(id)).triggers).toEqual([{ kind: 'interval', everyMinutes: 30, days: [3] }])
  })

  it('keeps the days when the minutes change', async () => {
    const { id } = await seed({ triggers: [{ kind: 'interval', everyMinutes: 30, days: [1, 2] }] })
    const w = await openScheduler()
    await openSettings(w)
    await w.find('[data-field="every"]').setValue('45')
    await settle()
    expect((await saved(id)).triggers).toEqual([
      { kind: 'interval', everyMinutes: 45, days: [1, 2] }
    ])
  })

  it('remembers each kind’s days when switching to days and times and back', async () => {
    const { id } = await seed({ triggers: [{ kind: 'interval', everyMinutes: 30, days: [0, 6] }] })
    const w = await openScheduler()
    await openSettings(w)

    await radio(w, 'when', en.scheduler.settings.whenTimes).trigger('click')
    await settle()
    expect(pressed(w)).toEqual([1, 2, 3, 4, 5])
    await day(w, 1).trigger('click')
    await settle()
    expect((await saved(id)).triggers).toEqual([
      { kind: 'times', days: [2, 3, 4, 5], at: ['09:00'] }
    ])

    await radio(w, 'when', en.scheduler.settings.whenInterval).trigger('click')
    await settle()
    expect(pressed(w)).toEqual([0, 6])
    expect((await saved(id)).triggers).toEqual([
      { kind: 'interval', everyMinutes: 30, days: [0, 6] }
    ])

    await radio(w, 'when', en.scheduler.settings.whenTimes).trigger('click')
    await settle()
    expect(pressed(w)).toEqual([2, 3, 4, 5])
  })
})
