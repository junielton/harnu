// @vitest-environment jsdom
/**
 * Automations P5 S-6 (stp-8) — the dialog's event triggers (spec § Verbs and form, R-10, D-6;
 * design.md §6 "Trigger list", "Automation dialog").
 *
 * - the trigger list draws the mockup's groups, and its GitHub items are disabled, with the reason,
 *   while a project is not on GitHub;
 * - a trigger with a detail opens its small form in place (a path, a column, "yours");
 * - _Only if_ offers only what the triggers carry;
 * - the people picker lists who can push, says why when it cannot, and takes a typed login;
 * - AC-9 / stp-8 ac-2: the dialog cannot save Make changes on a PR trigger without people.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import AutomationDialog from '../../src/renderer/src/components/AutomationDialog.vue'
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

const FOLDER = '/work/example-web'

function auto(over: Partial<AutomationView> & { id: string }): AutomationView {
  const folders = over.folders ?? [FOLDER]
  return {
    name: over.id,
    enabled: true,
    subject: 'prs',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt: 'Review it.' },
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

let api: Record<string, ReturnType<typeof vi.fn>>
let wrapper: VueWrapper | null = null

function installApi(over: Record<string, ReturnType<typeof vi.fn>> = {}): void {
  api = {
    automationsSave: vi.fn(async (draft: Partial<AutomationView>) => auto({ id: 'new', ...draft })),
    skillsAvailable: vi.fn(async () => []),
    githubPullsUrl: vi.fn(async () => 'https://github.com/org/example-web/pulls'),
    automationsCollaborators: vi.fn(async () => ({ status: 'ok', logins: ['octocat', 'hubot'] })),
    ...over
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

async function type(el: HTMLInputElement | null, value: string): Promise<void> {
  expect(el).toBeTruthy()
  el!.value = value
  el!.dispatchEvent(new Event('input'))
  el!.dispatchEvent(new Event('change'))
  await flushPromises()
}

async function open(list: AutomationView[], id?: string): Promise<void> {
  const store = useAutomationsStore()
  store.items = list
  wrapper = mount(AutomationDialog, { attachTo: document.body, global: { plugins: [i18n] } })
  if (id) store.openEdit(id)
  else store.openNew(FOLDER)
  await flushPromises()
}

const rows = (): string[] =>
  qa('[data-test="trigger-row"]').map((r) => r.querySelector('span')!.textContent!.trim())

async function pick(label: string): Promise<void> {
  await click(q('[data-test="add-trigger"]'))
  await click(byText('[data-dsqa-part="trigger-picker"] button', label))
}

async function addCondition(label: string): Promise<void> {
  await click(q('[data-test="add-condition"]'))
  await click(byText('[data-dsqa-part="condition-menu"] button', label))
}

const menuItems = async (): Promise<string[]> => {
  await click(q('[data-test="add-condition"]'))
  const out = qa('[data-dsqa-part="condition-menu"] button').map((b) => b.textContent!.trim())
  await click(q('[data-test="add-condition"]'))
  return out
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

describe('the trigger list', () => {
  it("draws the mockup's groups, with GitHub in its own column", async () => {
    await open([auto({ id: 'a' })], 'a')
    await click(q('[data-test="add-trigger"]'))
    const eyebrows = qa('[data-dsqa-part="trigger-picker"] [data-test="trigger-group"]').map((e) =>
      e.textContent!.trim()
    )
    expect(eyebrows).toEqual([
      t('automations.trigger.time'),
      t('automations.trigger.sessions'),
      t('automations.trigger.board'),
      t('automations.trigger.files'),
      t('automations.trigger.github')
    ])
    expect(qa('[data-dsqa-part="trigger-picker"] [role="menuitem"]')).toHaveLength(16)
    expect(q('[data-dsqa-part="trigger-picker"]')!.textContent).toContain(
      t('automations.trigger.githubCaption')
    )
  })

  it('disables the GitHub items, with the reason, while a project is not on GitHub', async () => {
    installApi({ githubPullsUrl: vi.fn(async () => null) })
    await open([auto({ id: 'a' })], 'a')
    await click(q('[data-test="add-trigger"]'))
    const reason = t('automations.trigger.notOnGithub', { name: 'example-web' })
    const review = byText('[role="menuitem"]', t('automations.trigger.pr.review-requested'))!
    expect(review.getAttribute('aria-disabled')).toBe('true')
    expect(review.getAttribute('title')).toBe(reason)
    expect(q('[data-dsqa-part="trigger-picker"]')!.textContent).toContain(reason)
    await click(review)
    expect(rows()).toHaveLength(1)
    // A local trigger is still there to pick.
    await click(byText('[role="menuitem"]', t('automations.trigger.session.stopped')))
    expect(rows()).toEqual([
      t('automations.rule.everyMinutes', { n: 30 }),
      t('automations.trigger.session.stopped')
    ])
  })

  it('keeps a project whose origin read failed unknown: the GitHub items stay enabled', async () => {
    installApi({ githubPullsUrl: vi.fn(async () => undefined) })
    await open([auto({ id: 'a' })], 'a')
    await click(q('[data-test="add-trigger"]'))
    const review = byText('[role="menuitem"]', t('automations.trigger.pr.review-requested'))!
    expect(review.getAttribute('aria-disabled')).not.toBe('true')
    expect(q('[data-dsqa-part="trigger-picker"]')!.textContent).not.toContain(
      t('automations.trigger.notOnGithub', { name: 'example-web' })
    )
  })

  it('says a run can start itself again only beside a file, card or mission trigger', async () => {
    await open([auto({ id: 'a', triggers: [{ kind: 'card', on: 'moved' }] })], 'a')
    expect(q('[data-test="self-trigger-hint"]')?.textContent?.trim()).toBe(
      t('automations.form.selfTriggerHint')
    )
  })

  it('shows no self-trigger hint beside a session trigger', async () => {
    await open([auto({ id: 'a', triggers: [{ kind: 'session', on: 'stopped' }] })], 'a')
    expect(q('[data-test="self-trigger-hint"]')).toBeNull()
  })

  it('refuses Save for a GitHub trigger already there, naming the project', async () => {
    installApi({ githubPullsUrl: vi.fn(async () => null) })
    await open([auto({ id: 'a', triggers: [{ kind: 'issue', on: 'opened' }] })], 'a')
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).not.toHaveBeenCalled()
    expect(q('[data-refusal="github"]')?.textContent?.trim()).toBe(
      t('automations.form.needGithub', { name: 'example-web' })
    )
  })

  it('adds a trigger with no detail as a row without an edit button, and swaps the hint', async () => {
    await open([auto({ id: 'a' })], 'a')
    expect(q('[data-test="estimate"]')).toBeTruthy()
    await pick(t('automations.trigger.session.needs-input'))
    const row = qa('[data-test="trigger-row"]')[1]
    expect(row.querySelector('[data-test="trigger-edit"]')).toBeNull()
    expect(q('[data-dsqa-part="when-editor"]')).toBeNull()
    expect(q('[data-field="trigger"]')!.textContent).toContain(t('automations.form.whenHintEvents'))
    expect(q('[data-test="estimate"]')).toBeNull()
  })
})

describe('small forms', () => {
  it('takes a file path, and refuses one that leaves the project', async () => {
    await open([auto({ id: 'a' })], 'a')
    await pick(t('automations.trigger.file'))
    const path = q<HTMLInputElement>('[data-test="file-path"]')
    expect(path).toBeTruthy()
    await type(path, '../secrets')
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).not.toHaveBeenCalled()
    expect(q('[data-refusal="path"]')?.textContent?.trim()).toBe(t('automations.trigger.pathBad'))
    await type(q<HTMLInputElement>('[data-test="file-path"]'), 'docs/plan.md')
    expect(rows()[1]).toBe(t('automations.trigger.fileAt', { path: 'docs/plan.md' }))
    await click(q('[data-test="save"]'))
    expect(api.automationsSave.mock.calls[0][0].triggers[1]).toEqual({
      kind: 'file',
      path: 'docs/plan.md'
    })
  })

  it('takes a card column', async () => {
    await open([auto({ id: 'a' })], 'a')
    await pick(t('automations.trigger.card'))
    await click(byText('[data-test="card-column"] button', t('automations.trigger.column.review')))
    expect(rows()[1]).toBe(
      t('automations.trigger.cardTo', { column: t('automations.trigger.column.review') })
    )
    await click(byText('[data-test="card-column"] button', t('automations.trigger.anyColumn')))
    expect(rows()[1]).toBe(t('automations.trigger.card'))
  })

  it('narrows a check to your own PRs', async () => {
    await open([auto({ id: 'a' })], 'a')
    await pick(t('automations.trigger.pr.check-red'))
    await click(q('[data-test="trigger-mine"]'))
    expect(rows()[1]).toBe(
      t('automations.trigger.mine', { what: t('automations.trigger.pr.check-red') })
    )
  })
})

describe('Only if', () => {
  it('offers only what the triggers carry', async () => {
    await open([auto({ id: 'a' })], 'a')
    expect(await menuItems()).toEqual([t('automations.cond.hours')])
    await pick(t('automations.trigger.pr.reply'))
    expect(await menuItems()).toEqual([
      t('automations.cond.hours'),
      t('automations.cond.people'),
      t('automations.cond.not-draft'),
      t('automations.cond.label'),
      t('automations.cond.branch')
    ])
  })

  it('refuses a condition no trigger offers any more, naming it', async () => {
    await open(
      [
        auto({
          id: 'a',
          triggers: [{ kind: 'pr', on: 'opened' }],
          conditions: [{ kind: 'not-draft' }]
        })
      ],
      'a'
    )
    await pick(t('automations.trigger.interval'))
    await click(qa('[data-test="trigger-remove"]')[0])
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).not.toHaveBeenCalled()
    expect(q('[data-refusal="condition"]')?.textContent?.trim()).toBe(
      t('automations.cond.notOffered', { name: t('automations.cond.not-draft') })
    )
  })

  it('round-trips a label and a branch', async () => {
    await open([auto({ id: 'a', triggers: [{ kind: 'pr', on: 'opened' }] })], 'a')
    await addCondition(t('automations.cond.label'))
    await type(q<HTMLInputElement>('[data-test="label-name"]'), 'needs-review')
    await addCondition(t('automations.cond.branch'))
    await type(q<HTMLInputElement>('[data-test="branch-glob"]'), 'release/*')
    await click(q('[data-test="save"]'))
    expect(api.automationsSave.mock.calls[0][0].conditions).toEqual([
      { kind: 'label', name: 'needs-review', has: true },
      { kind: 'branch', glob: 'release/*' }
    ])
  })
})

describe('the people picker and R-10', () => {
  it('says the PR author must be on the list only for a request or a reply (D-6)', async () => {
    await open([auto({ id: 'a', triggers: [{ kind: 'issue', on: 'opened' }] })], 'a')
    await addCondition(t('automations.cond.people'))
    expect(q('[data-dsqa-part="people-picker"]')).not.toBeNull()
    expect(q('[data-test="people-author-hint"]')).toBeNull()
    expect(q('[data-dsqa-part="people-picker"]')!.textContent).not.toContain(
      t('automations.people.hint')
    )
  })

  it('cannot save Make changes on a PR trigger without people (AC-9)', async () => {
    await open([auto({ id: 'a', triggers: [{ kind: 'pr', on: 'review-requested' }] })], 'a')
    await click(byText('[role="radio"]', t('automations.form.act')))
    expect(q('[data-test="act-note"]')!.textContent).toContain(t('automations.form.actNeedsPeople'))
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).not.toHaveBeenCalled()
    expect(q('[data-refusal="people"]')?.textContent?.trim()).toBe(t('automations.form.needPeople'))

    // People with nobody on them still refuse.
    await addCondition(t('automations.cond.people'))
    expect(q('[data-refusal="people"]')).toBeNull()
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).not.toHaveBeenCalled()
    expect(q('[data-refusal="peopleEmpty"]')?.textContent?.trim()).toBe(
      t('automations.form.needPeopleList')
    )

    // The collaborators of the project, as pills.
    expect(api.automationsCollaborators).toHaveBeenCalledWith(FOLDER)
    const pills = qa('[data-test="person"]').map((p) => p.textContent!.trim())
    expect(pills).toEqual(['hubot', 'octocat'])
    expect(q('[data-dsqa-part="people-picker"]')!.textContent).toContain(
      t('automations.people.hint')
    )
    await click(byText('[data-test="person"]', 'octocat'))
    expect(byText('[data-test="person"]', 'octocat')!.getAttribute('aria-pressed')).toBe('true')
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).toHaveBeenCalledTimes(1)
    const saved = api.automationsSave.mock.calls[0][0]
    expect(saved.mode).toBe('act')
    expect(saved.conditions).toEqual([{ kind: 'people', logins: ['octocat'] }])
  })

  it('needs no people for a check on your own PR', async () => {
    await open(
      [auto({ id: 'a', mode: 'act', triggers: [{ kind: 'pr', on: 'check-red', mine: true }] })],
      'a'
    )
    await click(q('[data-test="save"]'))
    expect(api.automationsSave).toHaveBeenCalledTimes(1)
  })

  it('says why no one is listed, and takes a typed login', async () => {
    installApi({
      automationsCollaborators: vi.fn(async () => ({ status: 'signed-out', logins: [] }))
    })
    await open([auto({ id: 'a', triggers: [{ kind: 'issue', on: 'opened' }] })], 'a')
    await addCondition(t('automations.cond.people'))
    expect(q('[data-dsqa-part="people-picker"]')!.textContent).toContain(
      t('automations.people.unavailable.signed-out')
    )
    await type(q<HTMLInputElement>('[data-test="person-add"]'), 'not a login')
    await click(q('[data-test="person-add-button"]'))
    expect(q('[data-test="person-bad"]')?.textContent?.trim()).toBe(
      t('automations.people.badLogin')
    )
    await type(q<HTMLInputElement>('[data-test="person-add"]'), 'mona')
    await click(q('[data-test="person-add-button"]'))
    expect(byText('[data-test="person"]', 'mona')!.getAttribute('aria-pressed')).toBe('true')
    await click(q('[data-test="save"]'))
    expect(api.automationsSave.mock.calls[0][0].conditions).toEqual([
      { kind: 'people', logins: ['mona'] }
    ])
  })

  it('every button it draws has a label or a tooltip', async () => {
    await open([auto({ id: 'a', triggers: [{ kind: 'pr', on: 'reply' }] })], 'a')
    await addCondition(t('automations.cond.people'))
    await addCondition(t('automations.cond.label'))
    await click(q('[data-test="add-trigger"]'))
    for (const b of qa('button')) {
      const named =
        (b.textContent ?? '').trim() !== '' ||
        !!b.getAttribute('title') ||
        !!b.getAttribute('aria-label')
      expect(named, b.outerHTML.slice(0, 120)).toBe(true)
    }
  })
})
