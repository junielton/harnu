// @vitest-environment jsdom
/**
 * Automations P6 S-8 — New worker and "Hand off to a worker…" (spec
 * `docs/specs/2026-12-22-automations-p6-workers/spec.md`, AC-30, AC-31).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, type Component } from 'vue'
import WorkerDialog from '../src/renderer/src/components/WorkerDialog.vue'
import AutomationsNewMenu from '../src/renderer/src/components/AutomationsNewMenu.vue'
import { i18n } from '../src/renderer/src/i18n'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useAutomationsStore } from '../src/renderer/src/stores/automations'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useWorkersStore } from '../src/renderer/src/stores/workers'
import {
  applyBrief,
  applyBranchPr,
  briefRequest,
  draftOf,
  newForm,
  pickPr,
  PR_WAIT_MS,
  problems,
  repoOfPullsUrl,
  setFolder,
  workerWithPr
} from '../src/renderer/src/lib/worker-form'
import type { WorkerView } from '../src/preload'

const FOLDER = '/work/portal'
const PR = { repo: 'org/portal', number: 412, branch: 'feat/zip', title: 'Checkout address form' }
const goalOf = (n: number): string => `Take #${n} to merge`

function worker(over: Partial<WorkerView> = {}): WorkerView {
  return {
    id: 'wk-1',
    goal: 'Take #412 to merge',
    folder: FOLDER,
    state: 'asleep',
    finish: { kind: 'pr', repo: 'org/portal', number: 412 },
    wakes: [],
    sessionIds: ['s-worker'],
    ...over
  } as unknown as WorkerView
}

const handOff = () =>
  newForm({ folder: FOLDER, sourceSessionId: 's-1', branch: 'feat/zip', title: 'Fix the zip' })

describe('hand-off prefill', () => {
  it('fills the goal and the PR finish from the branch, with the three PR wakes', () => {
    const form = applyBranchPr(handOff(), PR, goalOf)
    expect(form.goal).toBe('Take #412 to merge')
    expect(form.finishKind).toBe('pr')
    expect(form.pr).toEqual(PR)
    expect(draftOf(form, [PR])).toMatchObject({
      goal: 'Take #412 to merge',
      folder: FOLDER,
      branch: 'feat/zip',
      finish: { kind: 'pr', repo: 'org/portal', number: 412 },
      pr: { repo: 'org/portal', number: 412 },
      wakes: [
        { kind: 'pr', on: 'check-red' },
        { kind: 'pr', on: 'review' },
        { kind: 'pr', on: 'conflict' }
      ],
      limits: { days: 7, wakes: 10 },
      sourceSessionId: 's-1'
    })
  })

  it('without a PR takes the session title and ends when I confirm', () => {
    const form = applyBranchPr(handOff(), null, goalOf)
    expect(form.goal).toBe('Fix the zip')
    expect(form.finishKind).toBe('confirm')
    expect(draftOf(form, [])).toMatchObject({ finish: { kind: 'confirm' }, wakes: [] })
  })

  it('never writes over a typed goal or brief', () => {
    let form = handOff()
    form = { ...form, goal: 'Mine', touched: { ...form.touched, goal: true } }
    form = applyBranchPr(form, PR, goalOf)
    expect(form.goal).toBe('Mine')
    form = { ...form, brief: 'typed', touched: { ...form.touched, brief: true } }
    expect(applyBrief(form, 's-1', 'late').brief).toBe('typed')
  })

  it('a later read of the branch keeps the goal of the PR the operator picked', () => {
    const other = { ...PR, number: 90, branch: 'feat/other' }
    const picked = pickPr(applyBranchPr(handOff(), PR, goalOf), other, goalOf)
    const reread = applyBranchPr(picked, PR, goalOf)
    expect(reread.pr).toEqual(other)
    expect(reread.goal).toBe('Take #90 to merge')
  })

  it('drops a brief of a source the form no longer has', () => {
    const moved = setFolder(applyBranchPr(handOff(), PR, goalOf), '/work/web-api')
    expect(moved.sourceSessionId).toBeUndefined()
    expect(moved.pr).toBeNull()
    expect(applyBrief(moved, 's-1', 'late').brief).toBe('')
  })

  it('sends "no brief" for a brief the user typed and cleared, and not for an untouched one', () => {
    const untouched = applyBranchPr(handOff(), PR, goalOf)
    expect(draftOf(untouched, [PR])).not.toHaveProperty('noBrief')
    const cleared = { ...untouched, brief: '', touched: { ...untouched.touched, brief: true } }
    expect(draftOf(cleared, [PR])).toMatchObject({ noBrief: true, sourceSessionId: 's-1' })
    expect(draftOf(cleared, [PR])).not.toHaveProperty('brief')
  })

  it('fills an empty PR target picked before the PR arrived', () => {
    const early = handOff()
    const chosen = {
      ...early,
      finishKind: 'pr' as const,
      touched: { ...early.touched, finish: true }
    }
    const form = applyBranchPr(chosen, PR, goalOf)
    expect(form.pr).toEqual(PR)
    expect(form.goal).toBe('Take #412 to merge')
  })

  it("drops the brief of the branch's PR once another PR is picked", () => {
    const form = applyBranchPr(handOff(), PR, goalOf)
    const other = { ...PR, number: 90, branch: 'feat/other' }
    expect(applyBrief(pickPr(form, other, goalOf), 's-1', 'about 412', 412).brief).toBe('')
    expect(applyBrief(form, 's-1', 'about 412', 412).brief).toBe('about 412')
    expect(briefRequest(pickPr(form, other, goalOf))).toMatchObject({
      branch: 'feat/other',
      pr: { number: 90 }
    })
  })

  it('reads owner/name from the pull requests address', () => {
    expect(repoOfPullsUrl('https://github.com/org/portal/pulls')).toBe('org/portal')
    expect(repoOfPullsUrl(null)).toBeNull()
  })

  // ── the dialog ──────────────────────────────────────────────────────────
  let wrapper: VueWrapper | null = null
  let brief: (text: string) => void = () => {}
  const body = () => new DOMWrapper(document.body)
  const value = (sel: string): string => (body().get(sel).element as HTMLInputElement).value

  function stubApi() {
    const node = {
      pr: { number: 412, title: PR.title, branch: PR.branch, state: 'OPEN' }
    }
    const api = {
      githubPullsUrl: vi.fn(async () => 'https://github.com/org/portal/pulls'),
      prStackLast: vi.fn(async () => ({ graph: { nodes: [node] } })),
      prStackLoad: vi.fn(async () => ({ graph: { nodes: [node] }, ghFailure: null })),
      missionList: vi.fn(async () => ({ views: [] })),
      roadmapPeek: vi.fn(async () => ({ active: [] })),
      claudeConfigStartupMode: vi.fn(async () => ({ kind: 'mode', mode: 'default' })),
      workersBrief: vi.fn(
        () =>
          new Promise<string>((resolve) => {
            brief = resolve
          })
      ),
      workersHandOffRefusal: vi.fn(async (): Promise<string | null> => null),
      workersStart: vi.fn(async () => ({ ok: true, worker: worker() }))
    }
    ;(window as unknown as { api: unknown }).api = api
    return api
  }

  /** As `App.vue` mounts it: gone from the tree the moment the store's `dialog` is cleared. */
  const AsInApp = defineComponent({
    setup() {
      const store = useWorkersStore()
      return () => (store.dialog ? h(WorkerDialog) : null)
    }
  })

  async function open(
    component: Component = WorkerDialog,
    refusal: string | null = null
  ): Promise<ReturnType<typeof stubApi>> {
    const api = stubApi()
    api.workersHandOffRefusal.mockResolvedValue(refusal)
    const sessions = useSessionsStore()
    sessions.folders = [
      {
        path: FOLDER,
        alias: 'portal',
        gitBranch: 'feat/zip',
        expanded: true,
        pinned: true,
        sessions: [
          { sessionId: 's-1', gitBranch: 'feat/zip', firstPrompt: 'Fix the zip', summary: '' }
        ]
      }
    ] as never
    useWorkersStore().handOff('s-1')
    wrapper = mount(component, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()
    return api
  }

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    document.body.innerHTML = ''
  })

  const esc = (el: Element): void => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  }

  it('Esc closes only the open target list, and keeps what was typed', async () => {
    await open()
    await body().get('#worker-goal').setValue('Mine')
    await body().get('[data-test=target-field]').trigger('click')
    esc(body().get('[data-test=target-list] button').element)
    await flushPromises()
    expect(body().find('[data-test=target-list]').exists()).toBe(false)
    expect(useWorkersStore().dialog).not.toBeNull()
    expect(value('#worker-goal')).toBe('Mine')
    expect(document.activeElement).toBe(body().get('[data-test=target-field]').element)
    esc(document.activeElement!)
    expect(useWorkersStore().dialog).toBeNull()
  })

  it.each([
    ['Esc', async () => esc(document.activeElement!)],
    ['Cancel', async () => void (await body().get('[data-test=cancel]').trigger('click'))]
  ])('gives the focus back to the opener on %s', async (_name, close) => {
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    await open(AsInApp)
    await close()
    await flushPromises()
    expect(useWorkersStore().dialog).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('New leaves the focus on its button, so the dialog can give it back', async () => {
    const menu = mount(AutomationsNewMenu, {
      props: { label: 'New' },
      attrs: { 'data-dsqa-part': 'new-button' },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await menu.get('[data-dsqa-part=new-button]').trigger('click')
    await flushPromises()
    const worker = document.querySelector<HTMLElement>('[data-menu-item=worker]')!
    worker.focus()
    worker.click()
    expect(menu.emitted('pick')).toEqual([['worker']])
    expect(document.activeElement).toBe(menu.get('[data-dsqa-part=new-button]').element)
    menu.unmount()
  })

  it('Start with missing fields moves to the first bad one, tied to its message', async () => {
    await open()
    await body().get('#worker-goal').setValue('')
    await body().get('[data-test=start]').trigger('click')
    await flushPromises()
    const goal = body().get('#worker-goal').element
    expect(document.activeElement).toBe(goal)
    const id = goal.getAttribute('aria-describedby')!
    expect(document.getElementById(id)?.getAttribute('data-refusal')).toBe('goal')

    await body().get('#worker-goal').setValue('Mine')
    await body().get('[data-field=limits] input').setValue('0')
    await body().get('[data-test=start]').trigger('click')
    await flushPromises()
    const days = body().get('[data-field=limits] input').element
    expect(document.activeElement).toBe(days)
    expect(document.getElementById(days.getAttribute('aria-describedby')!)).not.toBeNull()
  })

  it('opens with goal and PR at once, and the brief when it arrives', async () => {
    const api = await open()
    expect(value('#worker-goal')).toBe('Take #412 to merge')
    expect(body().get('[data-test=target-field]').text()).toContain('#412 Checkout address form')
    expect(value('#worker-brief')).toBe('')
    expect(body().find('[data-test=brief-loading]').exists()).toBe(true)
    expect(api.workersBrief).toHaveBeenCalledTimes(1)
    expect(api.workersBrief).toHaveBeenCalledWith({
      sessionId: 's-1',
      goal: 'Take #412 to merge',
      branch: 'feat/zip',
      pr: { repo: 'org/portal', number: 412 }
    })
    brief('Alex asked for a server check.')
    await flushPromises()
    expect(value('#worker-brief')).toBe('Alex asked for a server check.')
    expect(body().find('[data-test=brief-loading]').exists()).toBe(false)
  })

  it('a brief that arrives after typing does not replace it', async () => {
    await open()
    await body().get('#worker-brief').setValue('Keep the form as it is.')
    brief('late')
    await flushPromises()
    expect(value('#worker-brief')).toBe('Keep the form as it is.')
  })

  it('a brief typed and then cleared stays cleared, and Start asks for none', async () => {
    const api = await open()
    await body().get('#worker-brief').setValue('x')
    await body().get('#worker-brief').setValue('')
    brief('late')
    await flushPromises()
    expect(value('#worker-brief')).toBe('')
    await body().get('[data-test=start]').trigger('click')
    await flushPromises()
    expect(api.workersStart).toHaveBeenCalledWith(expect.objectContaining({ noBrief: true }))
  })

  describe('what it discloses about permissions', () => {
    const allowed = () => body().get('[data-test=allowed]').text()
    async function openWith(read: () => Promise<unknown>) {
      const api = stubApi()
      api.claudeConfigStartupMode.mockImplementation(read as never)
      useSessionsStore().folders = [{ path: FOLDER, alias: 'portal', sessions: [] }] as never
      useWorkersStore().openNew(FOLDER)
      wrapper = mount(WorkerDialog, { global: { plugins: [i18n] }, attachTo: document.body })
      await flushPromises()
    }
    const says = (mode: string) => () => Promise.resolve({ kind: 'mode', mode })

    it('default: approvals still come to you', async () => {
      await openWith(says('default'))
      expect(allowed()).toContain('Approvals still come to you')
      expect(allowed()).toContain('default')
    })

    it('bypass: no approval will come', async () => {
      await openWith(says('bypassPermissions'))
      expect(allowed()).toContain('permission checks off')
      expect(allowed()).not.toContain('Approvals still come to you')
    })

    it('nothing set: says auto, in the red note of an explicit auto', async () => {
      await openWith(() => Promise.resolve({ kind: 'mode', mode: 'auto', unset: true }))
      expect(allowed()).toContain('No permission mode is set')
      expect(allowed()).toContain('decides which actions run without asking')
      expect(body().get('[data-test=allowed] > div').classes()).toContain('bg-red-soft')
    })

    it.each([
      ['acceptEdits', 'File edits are approved without asking'],
      ['auto', 'decides which actions run without asking'],
      ['dontAsk', 'Nothing is asked']
    ])('%s: says what runs unasked', async (mode, words) => {
      await openWith(says(mode))
      expect(allowed()).toContain(words)
      expect(allowed()).not.toContain('Approvals still come to you')
    })

    it('says it is checking while the read is pending, with no red note', async () => {
      await openWith(() => new Promise(() => {}))
      expect(allowed()).toBe('Checking…')
      expect(body().find('[data-test=allowed] > div').exists()).toBe(false)
    })

    it.each([
      ['the read fails', () => Promise.reject(new Error('nope')), 'may act without asking'],
      ['a file is unreadable', () => Promise.resolve({ kind: 'unknown' }), 'may act without asking']
    ])('claims no approvals when %s', async (_name, read, words) => {
      await openWith(read)
      expect(allowed()).toContain(words)
      expect(allowed()).not.toContain('Approvals still come to you')
    })
  })

  it('Start does not wait for the brief, and opens the new worker', async () => {
    const api = await open()
    await body().get('[data-test=start]').trigger('click')
    await flushPromises()
    expect(api.workersStart).toHaveBeenCalledWith(
      expect.objectContaining({ sourceSessionId: 's-1', goal: 'Take #412 to merge' })
    )
    expect(useWorkersStore().dialog).toBeNull()
    expect(useAutomationsStore().nav).toEqual({ view: 'worker', id: 'wk-1' })
    expect(useUiStore().schedulerOpen).toBe(true)
  })

  it('a brief that lands after the dialog is gone does not reach the next one', async () => {
    await open()
    const first = brief
    useWorkersStore().closeDialog()
    wrapper!.unmount()
    wrapper = null
    await open()
    first('about the first dialog')
    await flushPromises()
    expect(value('#worker-brief')).toBe('')
    expect(body().find('[data-test=brief-loading]').exists()).toBe(true)
  })

  it('a double click on Start starts one worker', async () => {
    const api = await open()
    let answer: (v: unknown) => void = () => {}
    api.workersStart.mockImplementation(() => new Promise((r) => (answer = r)) as never)
    const start = body().get('[data-test=start]')
    void start.trigger('click')
    void start.trigger('click')
    await flushPromises()
    expect(api.workersStart).toHaveBeenCalledTimes(1)
    answer({ ok: true, worker: worker() })
    await flushPromises()
  })

  it('a Start refused for a folder blocked since says so', async () => {
    const api = await open()
    api.workersStart.mockResolvedValue({ ok: false, code: 'FOLDER_NOT_ALLOWED', error: 'x' })
    await body().get('[data-test=start]').trigger('click')
    await flushPromises()
    expect(body().text()).toContain('Agents are blocked in this project.')
    expect(useWorkersStore().dialog).not.toBeNull()
  })

  it.each([
    ['en', "A worker runs without the bot's rules"],
    ['pt-BR', 'Um worker roda sem as regras do bot']
  ] as const)(
    "a bot's session is not handed over, and the dialog says why (%s)",
    async (locale, why) => {
      const was = i18n.global.locale.value
      i18n.global.locale.value = locale
      try {
        const api = await open(WorkerDialog, 'BOT_SESSION')
        expect(api.workersHandOffRefusal).toHaveBeenCalledWith({ sessionId: 's-1', folder: FOLDER })
        expect(body().get('[data-test=of-bot]').text()).toContain(why)
        expect(body().get('[data-test=start]').attributes('disabled')).toBeDefined()
        expect(api.workersStart).not.toHaveBeenCalled()
      } finally {
        i18n.global.locale.value = was
      }
    }
  )

  it('a Start that main refuses for that reason says the same', async () => {
    const api = await open()
    expect(body().find('[data-test=of-bot]').exists()).toBe(false)
    api.workersStart.mockResolvedValue({ ok: false, code: 'BOT_SESSION', error: 'x' } as never)
    await body().get('[data-test=start]').trigger('click')
    await flushPromises()
    expect(body().get('[data-test=of-bot]').text()).toContain("without the bot's rules")
  })

  it('a refused Start keeps the form, and says why', async () => {
    const api = await open()
    api.workersStart.mockResolvedValue({
      ok: false,
      code: 'WORKER_LIMIT',
      error: 'Too many workers.'
    } as never)
    await body().get('#worker-brief').setValue('Typed by hand.')
    await body().get('[data-test=start]').trigger('click')
    await flushPromises()
    expect(useWorkersStore().dialog).not.toBeNull()
    expect(value('#worker-brief')).toBe('Typed by hand.')
    expect(body().text()).toContain('Too many workers.')
  })

  it('a PR that got a worker meanwhile is said in the dialog, which stays open', async () => {
    const api = await open()
    api.workersStart.mockResolvedValue({
      ok: false,
      code: 'WORKER_EXISTS',
      workerId: 'wk-9'
    } as never)
    await body().get('#worker-brief').setValue('Typed by hand.')
    await body().get('[data-test=start]').trigger('click')
    await flushPromises()
    expect(useWorkersStore().dialog).not.toBeNull()
    expect(value('#worker-brief')).toBe('Typed by hand.')
    expect(body().get('[data-test=exists]').text()).toContain('PR #412 already has a worker.')
    await body().get('[data-test=open-worker]').trigger('click')
    expect(useAutomationsStore().nav).toEqual({ view: 'worker', id: 'wk-9' })
  })

  describe('a brief that landed for one PR, when another is picked', () => {
    const other = { number: 90, title: 'Other', branch: 'feat/other', state: 'OPEN' }
    async function landed() {
      const api = stubApi()
      const nodes = [
        { pr: { number: 412, title: PR.title, branch: PR.branch, state: 'OPEN' } },
        { pr: other }
      ]
      api.prStackLast.mockResolvedValue({ graph: { nodes } })
      api.prStackLoad.mockResolvedValue({ graph: { nodes }, ghFailure: null })
      useSessionsStore().folders = [
        {
          path: FOLDER,
          alias: 'portal',
          gitBranch: 'feat/zip',
          sessions: [{ sessionId: 's-1', gitBranch: 'feat/zip', firstPrompt: 'Fix the zip' }]
        }
      ] as never
      useWorkersStore().handOff('s-1')
      wrapper = mount(WorkerDialog, { global: { plugins: [i18n] }, attachTo: document.body })
      await flushPromises()
      brief('About 412.')
      await flushPromises()
      return api
    }
    async function pickOther(): Promise<void> {
      await body().get('[data-test=target-field]').trigger('click')
      await body().get('[data-target="90"]').trigger('click')
      await flushPromises()
    }

    it("drops it and asks for the picked PR's", async () => {
      const api = await landed()
      await pickOther()
      expect(value('#worker-brief')).toBe('')
      expect(body().find('[data-test=brief-loading]').exists()).toBe(true)
      expect(api.workersBrief).toHaveBeenLastCalledWith(
        expect.objectContaining({ branch: 'feat/other', pr: { repo: 'org/portal', number: 90 } })
      )
      brief('About 90.')
      await flushPromises()
      expect(value('#worker-brief')).toBe('About 90.')
    })

    it('keeps a brief the user edited', async () => {
      const api = await landed()
      await body().get('#worker-brief').setValue('Mine.')
      await pickOther()
      expect(value('#worker-brief')).toBe('Mine.')
      expect(api.workersBrief).toHaveBeenCalledTimes(1)
    })
  })

  describe("while the branch's PR is being read", () => {
    const snapshot = {
      graph: {
        nodes: [{ pr: { number: 412, title: PR.title, branch: PR.branch, state: 'OPEN' } }]
      },
      ghFailure: null
    }
    const empty = { graph: { nodes: [] }, ghFailure: null }
    let answer: (v: unknown) => void = () => {}
    let fail: (e: Error) => void = () => {}

    async function openReading(known: unknown = null) {
      const api = stubApi()
      api.prStackLast.mockResolvedValue(known as never)
      api.prStackLoad.mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            answer = resolve
            fail = reject
          }) as never
      )
      useSessionsStore().folders = [
        {
          path: FOLDER,
          alias: 'portal',
          gitBranch: 'feat/zip',
          sessions: [{ sessionId: 's-1', gitBranch: 'feat/zip', firstPrompt: 'Fix the zip' }]
        }
      ] as never
      useWorkersStore().handOff('s-1')
      wrapper = mount(WorkerDialog, { global: { plugins: [i18n] }, attachTo: document.body })
      await flushPromises()
      return api
    }
    const start = () => body().get('[data-test=start]')
    const checked = () => body().findAll('[data-test=finish] [aria-checked=true]')
    const note = () => body().get('[data-test=pr-read]').text()

    it('holds Start, picks no finish and shows the brief as loading', async () => {
      const api = await openReading()
      expect(note()).toContain('Looking for the branch')
      expect(checked()).toHaveLength(0)
      expect(start().attributes('disabled')).toBeDefined()
      expect(body().find('[data-test=brief-loading]').exists()).toBe(true)
      await start().trigger('click')
      expect(api.workersStart).not.toHaveBeenCalled()
      answer(snapshot)
      await flushPromises()
      expect(body().find('[data-test=pr-read]').exists()).toBe(false)
      expect(body().get('[data-test=target-field]').text()).toContain('#412')
      expect(start().attributes('disabled')).toBeUndefined()
    })

    it('a finish chosen meanwhile frees Start, and gets the PR when it arrives', async () => {
      await openReading()
      await body().findAll('[data-test=finish] [role=radio]')[0].trigger('click')
      expect(start().attributes('disabled')).toBeUndefined()
      answer(snapshot)
      await flushPromises()
      expect(body().get('[data-test=target-field]').text()).toContain('#412')
    })

    it.each([
      ['rejects', () => fail(new Error('gh'))],
      ['reports a gh failure', () => answer({ ...empty, ghFailure: { kind: 'auth' } })]
    ])('says so when the read %s, and lets the user choose', async (_name, end) => {
      const api = await openReading()
      end()
      await flushPromises()
      expect(note()).toContain('Could not read')
      expect(start().attributes('disabled')).toBeDefined()
      await body().findAll('[data-test=finish] [role=radio]')[4].trigger('click')
      expect(start().attributes('disabled')).toBeUndefined()
      await start().trigger('click')
      await flushPromises()
      expect(api.workersStart).toHaveBeenCalledWith(
        expect.objectContaining({ finish: { kind: 'confirm' } })
      )
    })

    it('gives up on a read that hangs, and still takes a late answer', async () => {
      vi.useFakeTimers()
      try {
        await openReading()
        await vi.advanceTimersByTimeAsync(PR_WAIT_MS)
        expect(note()).toContain('Could not read')
        answer(snapshot)
        await flushPromises()
        expect(body().find('[data-test=pr-read]').exists()).toBe(false)
        expect(body().get('[data-test=target-field]').text()).toContain('#412')
      } finally {
        vi.useRealTimers()
      }
    })

    it('a late answer does not replace a finish chosen after the failure', async () => {
      vi.useFakeTimers()
      try {
        await openReading()
        await vi.advanceTimersByTimeAsync(PR_WAIT_MS)
        await body().findAll('[data-test=finish] [role=radio]')[4].trigger('click')
        answer(snapshot)
        await flushPromises()
        expect(checked().map((r) => r.text())).toEqual(['I confirm'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('reads GitHub again when what is known has no PR for the branch', async () => {
      const api = await openReading(empty)
      expect(note()).toContain('Looking for the branch')
      answer(empty)
      await flushPromises()
      expect(api.prStackLoad).toHaveBeenLastCalledWith(FOLDER)
      answer(snapshot)
      await flushPromises()
      expect(body().get('[data-test=target-field]').text()).toContain('#412')
    })

    it('reads once on the default branch, which has no PR of its own', async () => {
      const api = await openReading()
      answer({ graph: { nodes: [], defaultBranch: PR.branch }, ghFailure: null })
      await flushPromises()
      expect(api.prStackLoad).toHaveBeenCalledTimes(1)
      expect(body().find('[data-test=pr-read]').exists()).toBe(false)
      expect(checked().map((r) => r.text())).toEqual(['I confirm'])
    })

    it('a known PR that is no longer open takes its goal back, and says so', async () => {
      const api = await openReading(snapshot)
      expect(value('#worker-goal')).toBe('Take #412 to merge')
      answer(empty)
      await flushPromises()
      answer(empty)
      await flushPromises()
      expect(value('#worker-goal')).toBe('Fix the zip')
      expect(checked().map((r) => r.text())).toEqual(['I confirm'])
      expect(body().get('[data-test=pr-closed]').text()).toBe('PR #412 is no longer open.')
      expect(api.workersBrief).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ pr: expect.anything() })
      )
    })

    it('is done when the second read finds no PR either', async () => {
      await openReading()
      answer(empty)
      await flushPromises()
      answer(empty)
      await flushPromises()
      expect(body().find('[data-test=pr-read]').exists()).toBe(false)
      expect(checked().map((r) => r.text())).toEqual(['I confirm'])
    })
  })
})

describe('validation', () => {
  const env = { workers: [] as WorkerView[], blocked: () => false, prs: [PR] }
  const base = () => ({ ...newForm({ folder: FOLDER }), goal: 'Do it' })

  it('refuses a form with no goal or no project', () => {
    expect(problems(newForm({}), env)).toEqual(expect.arrayContaining(['goal', 'project']))
  })

  it('refuses every finish that has no target', () => {
    for (const finishKind of ['pr', 'checks', 'step', 'card'] as const) {
      expect(problems({ ...base(), finishKind }, env)).toContain('target')
    }
    expect(problems({ ...base(), finishKind: 'confirm' }, env)).toEqual([])
  })

  it('refuses limits below 1 and a blocked project', () => {
    expect(problems({ ...base(), days: 0 }, env)).toContain('limits')
    expect(problems({ ...base(), maxWakes: 1.5 }, env)).toContain('limits')
    expect(problems(base(), { ...env, blocked: () => true })).toContain('blocked')
  })

  it('finds the live worker of a PR, not a finished one', () => {
    const pr = { repo: 'ORG/portal', number: 412 }
    expect(workerWithPr([worker()], pr)?.id).toBe('wk-1')
    expect(workerWithPr([worker({ state: 'finished' })], pr)).toBeUndefined()
    const form = applyBranchPr(base(), PR, goalOf)
    expect(problems(form, { ...env, workers: [worker()] })).toContain('exists')
  })

  describe('the dialog', () => {
    let wrapper: VueWrapper | null = null
    const body = () => new DOMWrapper(document.body)

    beforeEach(() => {
      localStorage.clear()
      setActivePinia(createPinia())
    })
    afterEach(() => {
      wrapper?.unmount()
      wrapper = null
      document.body.innerHTML = ''
    })

    async function open(prs: unknown[] = []) {
      const api = {
        githubPullsUrl: vi.fn(async () => 'https://github.com/org/portal/pulls'),
        prStackLast: vi.fn(async () => ({ graph: { nodes: prs } })),
        prStackLoad: vi.fn(async () => ({ graph: { nodes: prs }, ghFailure: null })),
        missionList: vi.fn(async () => ({ views: [] })),
        roadmapPeek: vi.fn(async () => ({ active: [] })),
        claudeConfigStartupMode: vi.fn(async () => ({ kind: 'mode', mode: 'default' })),
        workersBrief: vi.fn(async () => ''),
        workersStart: vi.fn(async () => ({ ok: true, worker: worker() }))
      }
      ;(window as unknown as { api: unknown }).api = api
      useSessionsStore().folders = [
        { path: FOLDER, alias: 'portal', gitBranch: 'feat/zip', sessions: [] }
      ] as never
      useWorkersStore().openNew(FOLDER)
      wrapper = mount(WorkerDialog, { global: { plugins: [i18n] }, attachTo: document.body })
      await flushPromises()
      return api
    }

    it('does not start without a finish target, and says why', async () => {
      const api = await open()
      await body().get('#worker-goal').setValue('Do it')
      await body().findAll('[data-test=finish] [role=radio]')[2].trigger('click')
      await body().get('[data-test=start]').trigger('click')
      await flushPromises()
      expect(api.workersStart).not.toHaveBeenCalled()
      expect(body().get('[data-refusal=target]').text()).toBe('Pick what ends it.')
    })

    it('a PR that already has a worker links to that worker', async () => {
      useWorkersStore().items = [worker()]
      const api = await open([
        { pr: { number: 412, title: PR.title, branch: PR.branch, state: 'OPEN' } }
      ])
      expect(body().get('[data-test=exists]').text()).toContain('PR #412 already has a worker.')
      await body().get('[data-test=start]').trigger('click')
      await flushPromises()
      expect(api.workersStart).not.toHaveBeenCalled()
      await body().get('[data-test=open-worker]').trigger('click')
      expect(useAutomationsStore().nav).toEqual({ view: 'worker', id: 'wk-1' })
      expect(useWorkersStore().dialog).toBeNull()
    })
  })
})
