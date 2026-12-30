// @vitest-environment jsdom
/**
 * Automations P4 S-7 — the automation dialog (design.md §6 "Automation dialog", "Trigger list",
 * "Delete").
 *
 * `form` (AC-17): the dialog round-trips every phase 3 field and the subject, refuses to save with
 * the reason under the field for no name, no trigger, no prompt or no project, shows "Make changes"
 * in red with its red note, shows the runs-a-week estimate for interval and times triggers, and its
 * trigger list shows the Time group first.
 *
 * `delete` (AC-18): Delete opens the `md` confirmation with focus on Cancel, says what stops and
 * what is kept, and stops a running run on confirm.
 *
 * Phase 5's event triggers are tested in `automation-dialog-events.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationDialog from '../../src/renderer/src/components/AutomationDialog.vue'
import FolderCombobox from '../../src/renderer/src/components/ui/FolderCombobox.vue'
import { i18n } from '../../src/renderer/src/i18n'
import { useAutomationsStore } from '../../src/renderer/src/stores/automations'
import type { AutomationView } from '../../src/preload'

const t = (key: string, named?: Record<string, unknown>, n?: number): string =>
  n === undefined
    ? (i18n.global.t as (k: string, v?: Record<string, unknown>) => string)(key, named ?? {})
    : (i18n.global.t as (k: string, v: Record<string, unknown>, p: number) => string)(
        key,
        named ?? {},
        n
      )

function auto(over: Partial<AutomationView> & { id: string }): AutomationView {
  const folders = over.folders ?? ['/work/api-gateway']
  return {
    name: over.id,
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'Check the build.' },
    folders,
    mode: 'observe',
    model: 'sonnet',
    effort: 'high',
    timeoutSeconds: 1200,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'failure',
    perFolder: Object.fromEntries(folders.map((f) => [f, { failureStreak: 0, seenKeys: [] }])),
    projects: folders.map((folder) => ({ folder, running: false, usefulThisWeek: 0 })),
    days: [],
    usefulThisWeek: 0,
    ...over
  } as AutomationView
}

/** Every phase 3 field and the subject, none at its default. */
const FULL = auto({
  id: 'pr',
  name: 'PR review',
  enabled: false,
  subject: 'alerts',
  triggers: [
    { kind: 'times', days: [1, 2, 3, 4, 5], at: ['08:30', '13:00'] },
    { kind: 'interval', everyMinutes: 45, days: [1, 3] }
  ],
  conditions: [{ kind: 'hours', from: '09:00', to: '18:00' }],
  do: { kind: 'prompt', prompt: 'Review the PR with /land-prs.' },
  folders: ['/work/api-gateway', '/work/portal'],
  mode: 'act',
  model: 'opus',
  effort: 'xhigh',
  timeoutSeconds: 900,
  carryLastResult: true,
  allowNetwork: true,
  systemPrompt: 'Be brief.',
  ifMissed: 'run-once',
  runOnBoot: true,
  notifyOn: 'found'
})

let api: Record<string, ReturnType<typeof vi.fn>>
let wrapper: VueWrapper | null = null

function installApi(): void {
  api = {
    automationsSave: vi.fn(async (draft: Partial<AutomationView>) => auto({ id: 'new', ...draft })),
    automationsDelete: vi.fn(async () => undefined),
    automationsStopRun: vi.fn(async () => undefined),
    skillsAvailable: vi.fn(async () => [])
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(target, key: string) {
      if (key in target) return target[key]
      if (/^on[A-Z]/.test(key)) return () => () => {}
      return () => Promise.resolve(undefined)
    }
  })
}

const q = <T extends HTMLElement = HTMLElement>(sel: string): T | null =>
  document.body.querySelector<T>(sel)
const qa = (sel: string): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>(sel)]
const byText = (sel: string, text: string): HTMLElement | undefined =>
  qa(sel).find((el) => el.textContent?.trim() === text)

async function click(el: HTMLElement | null | undefined): Promise<void> {
  expect(el).toBeTruthy()
  el!.click()
  await flushPromises()
}

async function type(
  el: HTMLInputElement | HTMLTextAreaElement | null,
  value: string
): Promise<void> {
  expect(el).toBeTruthy()
  el!.value = value
  el!.dispatchEvent(new Event('input'))
  el!.dispatchEvent(new Event('change'))
  await flushPromises()
}

async function open(
  list: AutomationView[],
  how: (s: ReturnType<typeof useAutomationsStore>) => void
): Promise<ReturnType<typeof useAutomationsStore>> {
  const store = useAutomationsStore()
  store.items = list
  wrapper = mount(AutomationDialog, { attachTo: document.body, global: { plugins: [i18n] } })
  how(store)
  await flushPromises()
  return store
}

beforeEach(() => {
  setActivePinia(createPinia())
  installApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('form', () => {
  it('opens on the shared Dialog, lg, titled New automation or Edit {name}', async () => {
    const store = await open([FULL], (s) => s.openNew())
    expect(q('[role="dialog"]')?.className).toContain('w-(--dialog-w-lg)')
    expect(q('[role="dialog"] h2')?.textContent?.trim()).toBe(t('automations.form.newTitle'))
    expect(byText('[data-test="save"]', t('automations.form.create'))).toBeTruthy()
    store.closeDialog()
    await flushPromises()
    store.openEdit('pr')
    await flushPromises()
    expect(q('[role="dialog"] h2')?.textContent?.trim()).toBe(
      t('automations.form.editTitle', { name: 'PR review' })
    )
    expect(byText('[data-test="save"]', t('automations.form.save'))).toBeTruthy()
  })

  it('round-trips every phase 3 field and the subject', async () => {
    const store = await open([FULL], (s) => s.openEdit('pr'))
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).toHaveBeenCalledTimes(1)
    expect(api.automationsSave.mock.calls[0][0]).toEqual({
      id: 'pr',
      name: 'PR review',
      enabled: false,
      subject: 'alerts',
      triggers: FULL.triggers,
      conditions: FULL.conditions,
      do: FULL.do,
      folders: FULL.folders,
      mode: 'act',
      model: 'opus',
      effort: 'xhigh',
      timeoutSeconds: 900,
      carryLastResult: true,
      allowNetwork: true,
      systemPrompt: 'Be brief.',
      ifMissed: 'run-once',
      runOnBoot: true,
      notifyOn: 'found'
    })
    expect(store.dialog).toBeNull()
  })

  it('writes what the fields change, and no days for an every-day interval', async () => {
    const one = auto({
      id: 'ci',
      name: 'CI doctor',
      triggers: [{ kind: 'interval', everyMinutes: 30, days: [1] }]
    })
    await open([one], (s) => s.openEdit('ci'))
    await type(q<HTMLInputElement>('#automation-name'), 'CI nurse')
    await click(q('[data-test="trigger-edit"]'))
    const days = qa('[data-dsqa-part="day-buttons"] button')
    expect(days).toHaveLength(7)
    for (const b of days) if (b.getAttribute('aria-pressed') === 'false') await click(b)
    expect(qa('[data-dsqa-part="day-buttons"] [aria-pressed="true"]')).toHaveLength(7)
    await type(q<HTMLInputElement>('[data-dsqa-part="minutes-field"] input'), '15')
    await click(q('[data-test="more"]'))
    await click(byText('[role="radio"]', t('automations.subject.prs')))
    await click(byText('[role="radio"]', t('automations.form.tellEvery')))
    await click(q('[data-test="save"]'))
    const saved = api.automationsSave.mock.calls[0][0]
    expect(saved.name).toBe('CI nurse')
    expect(saved.triggers).toEqual([{ kind: 'interval', everyMinutes: 15 }])
    expect(saved.subject).toBe('prs')
    expect(saved.notifyOn).toBe('every')
  })

  it('keeps one day on at least: the last one stays pressed and says why', async () => {
    const one = auto({ id: 'ci', triggers: [{ kind: 'times', days: [1], at: ['09:00'] }] })
    await open([one], (s) => s.openEdit('ci'))
    await click(q('[data-test="trigger-edit"]'))
    expect(q('[data-test="days-refused"]')).toBeNull()
    await click(q('[data-dsqa-part="day-buttons"] [aria-pressed="true"]'))
    expect(qa('[data-dsqa-part="day-buttons"] [aria-pressed="true"]')).toHaveLength(1)
    expect(q('[data-test="days-refused"]')?.textContent?.trim()).toBe(
      t('scheduler.settings.daysEmpty')
    )
  })

  it('refuses to save with the reason under the field: no name, trigger, prompt or project', async () => {
    await open([], (s) => s.openNew())
    await click(q('[data-test="trigger-remove"]'))
    expect(qa('[data-test="trigger-row"]')).toHaveLength(0)
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).not.toHaveBeenCalled()
    for (const field of ['name', 'trigger', 'prompt', 'project']) {
      const reason = q(`[data-refusal="${field}"]`)
      expect(reason, field).toBeTruthy()
      // Under its own field: inside the field's control column.
      expect(reason!.closest(`[data-field="${field}"]`), field).toBeTruthy()
    }
    expect(q('#automation-name')?.getAttribute('aria-invalid')).toBe('true')
    // Fixing a field takes its reason away.
    await type(q<HTMLInputElement>('#automation-name'), 'Nightly')
    expect(q('[data-refusal="name"]')).toBeNull()
  })

  it('refuses to save while a time is red, instead of keeping the old times', async () => {
    const one = auto({ id: 'ci', triggers: [{ kind: 'times', days: [1], at: ['09:00'] }] })
    await open([one], (s) => s.openEdit('ci'))
    await click(q('[data-test="trigger-edit"]'))
    await type(q<HTMLInputElement>('[data-dsqa-part="time-field"] input'), '25:99')
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).not.toHaveBeenCalled()
    expect(q('[data-refusal="times"]')?.textContent?.trim()).toBe(
      t('scheduler.settings.timeInvalid')
    )
    await type(q<HTMLInputElement>('[data-dsqa-part="time-field"] input'), '10:00')
    expect(q('[data-refusal="times"]')).toBeNull()
    await click(q('[data-test="save"]'))
    expect(api.automationsSave.mock.calls[0][0].triggers).toEqual([
      { kind: 'times', days: [1], at: ['10:00'] }
    ])
  })

  it('removing the open days-and-times row while a time is red lets Save through', async () => {
    const one = auto({
      id: 'ci',
      triggers: [
        { kind: 'times', days: [1], at: ['09:00'] },
        { kind: 'interval', everyMinutes: 60 }
      ]
    })
    await open([one], (s) => s.openEdit('ci'))
    await click(q('[data-test="trigger-edit"]'))
    await type(q<HTMLInputElement>('[data-dsqa-part="time-field"] input'), '25:99')
    expect(q('[data-refusal="times"]')).toBeTruthy()
    await click(q('[data-test="trigger-remove"]'))
    expect(qa('[data-test="trigger-row"]')).toHaveLength(1)
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).toHaveBeenCalledTimes(1)
    expect(api.automationsSave.mock.calls[0][0].triggers).toEqual([
      { kind: 'interval', everyMinutes: 60 }
    ])
  })

  it('refuses to save while the hours are red, instead of keeping the old window', async () => {
    await open([FULL], (s) => s.openEdit('pr'))
    await type(q<HTMLInputElement>('[data-test="hours"] input'), '18:00')
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).not.toHaveBeenCalled()
    expect(q('[data-refusal="hours"]')?.textContent?.trim()).toBe(t('scheduler.settings.hoursSame'))
    await type(q<HTMLInputElement>('[data-test="hours"] input'), 'nope')
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).not.toHaveBeenCalled()
    expect(q('[data-refusal="hours"]')?.textContent?.trim()).toBe(
      t('scheduler.settings.timeInvalid')
    )
  })

  it('says each refusal in words under its field (delta 1)', async () => {
    await open([], (s) => s.openNew())
    await click(q('[data-test="trigger-remove"]'))
    await click(q('[data-test="save"]'))
    const words: Record<string, string> = {
      name: 'Give it a name.',
      trigger: 'Pick what starts it.',
      prompt: 'Write what it should do.',
      project: 'Pick at least one project.'
    }
    for (const [field, text] of Object.entries(words)) {
      expect(q(`[data-refusal="${field}"]`)?.textContent?.trim(), field).toBe(text)
    }
  })

  it('shows Make changes in red with its red note, and Read only without one', async () => {
    await open([auto({ id: 'ci' })], (s) => s.openEdit('ci'))
    const readOnly = byText('[role="radio"]', t('automations.form.readOnly'))
    expect(readOnly?.getAttribute('aria-checked')).toBe('true')
    expect(q('[data-test="act-note"]')).toBeNull()
    const act = byText('[role="radio"]', t('automations.form.act'))
    await click(act)
    expect(act?.getAttribute('aria-checked')).toBe('true')
    expect(act?.className).toContain('bg-red-soft')
    expect(act?.className).toContain('text-red')
    const note = q('[data-test="act-note"]')
    expect(note?.className).toContain('bg-red-soft')
    expect(note?.className).toContain('border-red-line')
    expect(note?.textContent).toContain(t('automations.form.actWarnLead'))
    expect(note?.textContent).toContain(t('automations.form.actWarn'))
  })

  it('shows the runs-a-week estimate for interval and times triggers', async () => {
    const every10 = auto({
      id: 'a',
      triggers: [{ kind: 'interval', everyMinutes: 10 }],
      conditions: [{ kind: 'hours', from: '09:00', to: '18:00' }]
    })
    const times = auto({
      id: 'b',
      triggers: [{ kind: 'times', days: [1, 2, 3, 4, 5], at: ['08:30', '13:00'] }]
    })
    const store = await open([every10, times], (s) => s.openEdit('a'))
    expect(q('[data-test="estimate"]')?.textContent?.trim()).toBe(
      t('automations.form.estimate', { n: 378 }, 378)
    )
    store.closeDialog()
    await flushPromises()
    store.openEdit('b')
    await flushPromises()
    expect(q('[data-test="estimate"]')?.textContent?.trim()).toBe(
      t('automations.form.estimate', { n: 10 }, 10)
    )
  })

  it('lists the Time group first in the trigger list, and adds the picked trigger', async () => {
    await open([auto({ id: 'ci' })], (s) => s.openEdit('ci'))
    await click(q('[data-test="add-trigger"]'))
    const picker = q('[data-dsqa-part="trigger-picker"]')
    expect(picker).toBeTruthy()
    const items = qa('[data-dsqa-part="trigger-picker"] button').map((b) => b.textContent?.trim())
    expect(items.slice(0, 2)).toEqual([
      t('automations.trigger.interval'),
      t('automations.trigger.times')
    ])
    expect(picker!.textContent).toContain(t('automations.trigger.time'))
    await click(byText('[data-dsqa-part="trigger-picker"] button', t('automations.trigger.times')))
    expect(q('[data-dsqa-part="trigger-picker"]')).toBeNull()
    expect(qa('[data-test="trigger-row"]')).toHaveLength(2)
    expect(q('[data-dsqa-part="when-editor"]')).toBeTruthy()
  })

  it('offers Low, Medium and High, and shows a stored xhigh as Extra high', async () => {
    const store = await open([FULL], (s) => s.openEdit('pr'))
    await click(q('[data-test="more"]'))
    const effort = (): string[] =>
      qa(
        '[role="radiogroup"][aria-label="' + t('automations.form.effort') + '"] [role="radio"]'
      ).map((b) => b.textContent!.trim())
    expect(effort()).toEqual([
      t('automations.form.effortLow'),
      t('automations.form.effortMedium'),
      t('automations.form.effortHigh'),
      t('automations.form.effortXhigh')
    ])
    expect(
      byText('[role="radio"]', t('automations.form.effortXhigh'))?.getAttribute('aria-checked')
    ).toBe('true')
    store.closeDialog()
    await flushPromises()
    store.openNew()
    await flushPromises()
    await click(q('[data-test="more"]'))
    expect(effort()).toEqual([
      t('automations.form.effortLow'),
      t('automations.form.effortMedium'),
      t('automations.form.effortHigh')
    ])
  })

  it('fills the project New here was opened from', async () => {
    await open([], (s) => s.openNew('/work/portal'))
    expect(qa('[data-test="project-chip"]').map((c) => c.getAttribute('title'))).toEqual([
      '/work/portal'
    ])
  })

  it('says when a project leads elsewhere now, until it is removed and added again', async () => {
    const moved = { '/work/portal': '/work/other' }
    await open([{ ...FULL, moved }], (s) => s.openEdit('pr'))
    const says = (): string[] =>
      qa('[data-test="moved-project"]').map((e) => e.textContent?.trim() ?? '')
    expect(says()).toEqual([
      '/work/portal is not the folder you chose any more: it leads to /work/other now. Put the folder back, or remove it here and add it again.'
    ])
    await click(q('[data-test="project-chip"][title="/work/portal"] button'))
    expect(says()).toEqual([])
    wrapper!.findComponent(FolderCombobox).vm.$emit('update:modelValue', '/work/portal')
    await flushPromises()
    expect(says()).toEqual([])
    await click(q('[data-test="save"]'))
    expect(api.automationsSave.mock.calls.at(-1)?.[0]).toMatchObject({
      folders: ['/work/api-gateway', '/work/portal'],
      chosen: ['/work/portal']
    })
  })

  it('says where a project leads that is a link, and saves it on yes', async () => {
    const store = await open([FULL], (s) => s.openEdit('pr'))
    const says = (): string[] =>
      qa('[data-test="linked-ask"] span').map((e) => e.textContent?.trim() ?? '')
    const sent = (): unknown => api.automationsSave.mock.calls.at(-1)?.[0].links
    const links = { '/work/portal': '/disk/a', '/work/api-gateway': '/disk/b' }
    api.automationsSave.mockResolvedValueOnce({ links })
    await click(q('[data-test="save"]'))
    expect(says()).toEqual([
      'portal: this folder is a link to /disk/a.',
      'api-gateway: this folder is a link to /disk/b.'
    ])
    expect(q('[data-test="linked-ask"]')?.getAttribute('role')).toBe('alert')
    // Save is not a yes.
    api.automationsSave.mockResolvedValueOnce({ links })
    await click(q('[data-test="save"]'))
    expect(sent()).toBeUndefined()
    // One leads elsewhere by then: it asks again.
    api.automationsSave.mockResolvedValueOnce({ links: { '/work/portal': '/disk/c' } })
    await click(q('[data-test="linked-yes"]'))
    expect(sent()).toEqual(links)
    expect(document.activeElement).toBe(q('[data-test="save"]'))
    expect(says()).toEqual(['portal: this folder is a link to /disk/c.'])
    expect(store.dialog).not.toBeNull()
    // Refused: what was said is not true any more.
    api.automationsSave.mockRejectedValueOnce(new Error('no'))
    await click(q('[data-test="linked-yes"]'))
    expect(says()).toEqual([])
    api.automationsSave.mockResolvedValueOnce({ links })
    await click(q('[data-test="save"]'))
    // Another list of projects: what was said is of the one before.
    await click(q('[data-test="project-chip"][title="/work/api-gateway"] button'))
    expect(says()).toEqual([])
    api.automationsSave.mockResolvedValueOnce({ links: { '/work/portal': '/disk/c' } })
    await click(q('[data-test="save"]'))
    api.automationsSave.mockResolvedValueOnce(FULL)
    await click(q('[data-test="linked-yes"]'))
    expect(sent()).toEqual({ '/work/portal': '/disk/c' })
    expect(store.dialog).toBeNull()
  })

  it('disables save with the read-only message as its tooltip', async () => {
    const store = await open([FULL], (s) => s.openEdit('pr'))
    store.readOnly = 'unknown version'
    await flushPromises()
    const save = q<HTMLButtonElement>('[data-test="save"]')
    expect(save?.disabled).toBe(true)
    expect(save?.closest('[title]')?.getAttribute('title')).toBe(t('automations.readOnly'))
  })
})

describe('delete', () => {
  it('opens the md confirmation with focus on Cancel, saying what stops and what is kept', async () => {
    await open([FULL], (s) => s.openDelete('pr'))
    const card = q('[role="dialog"]')
    expect(card?.className).toContain('w-(--dialog-w-md)')
    expect(q('[role="dialog"] h2')?.textContent?.trim()).toBe(
      t('automations.delete.title', { name: 'PR review' })
    )
    expect(q('[data-test="delete-body"]')?.textContent?.trim()).toBe(t('automations.delete.body'))
    await vi.waitFor(() => {
      expect(document.activeElement?.getAttribute('data-test')).toBe('delete-cancel')
    })
    expect(document.activeElement?.textContent?.trim()).toBe(t('automations.delete.cancel'))
    expect(q('[data-test="delete-confirm"]')?.textContent?.trim()).toBe(
      t('automations.delete.confirm')
    )
  })

  it('stops a running run, then deletes, on confirm', async () => {
    const running = auto({
      id: 'pr',
      name: 'PR review',
      projects: [{ folder: '/work/api-gateway', running: true, usefulThisWeek: 0 }]
    } as Partial<AutomationView> & { id: string })
    const store = await open([running], (s) => s.openDelete('pr'))
    await click(q('[data-test="delete-confirm"]'))
    expect(api.automationsStopRun).toHaveBeenCalledWith('pr')
    expect(api.automationsDelete).toHaveBeenCalledWith('pr')
    expect(api.automationsStopRun.mock.invocationCallOrder[0]).toBeLessThan(
      api.automationsDelete.mock.invocationCallOrder[0]
    )
    expect(store.dialog).toBeNull()
  })

  it('does not stop anything for an idle automation, and Cancel deletes nothing', async () => {
    const store = await open([FULL], (s) => s.openDelete('pr'))
    await click(q('[data-test="delete-cancel"]'))
    expect(api.automationsDelete).not.toHaveBeenCalled()
    expect(store.dialog).toBeNull()
    store.openDelete('pr')
    await flushPromises()
    await click(q('[data-test="delete-confirm"]'))
    expect(api.automationsStopRun).not.toHaveBeenCalled()
    expect(api.automationsDelete).toHaveBeenCalledWith('pr')
  })

  it('goes back to the main screen when the open automation is deleted', async () => {
    const store = await open([FULL], (s) => {
      s.open('automation', 'pr')
      s.openDelete('pr')
    })
    await click(q('[data-test="delete-confirm"]'))
    expect(store.nav).toEqual({ view: 'main' })
  })
})
