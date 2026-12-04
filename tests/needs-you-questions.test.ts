// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import SidebarNeedsYou from '../src/renderer/src/components/SidebarNeedsYou.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import type { TaskState, PendingApprovalWire } from '../src/preload'

/**
 * BUG-2 (spec `2026-12-04-needs-you-owns-input` S-1, AC-1 to AC-4): Needs you owns every session that
 * waits on the operator, so a session that asks a question Harnu holds no request for is a row too.
 * Neutral vocabulary only.
 */

const MINUTE = 60_000
const FOLDER = '/w/org-a/api-gateway'

function stubApi(): void {
  const none = (): (() => void) => () => {}
  ;(window as unknown as { api: unknown }).api = new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? none : vi.fn(async () => null)
    }
  })
}

function session(
  sessionId: string,
  taskState: TaskState | undefined,
  over: Partial<Session> = {}
): Session {
  return {
    sessionId,
    projectPath: FOLDER,
    summary: `Session ${sessionId}`,
    firstPrompt: '',
    created: new Date(Date.now() - MINUTE).toISOString(),
    modified: new Date(Date.now() - 5 * MINUTE).toISOString(),
    status: 'idle',
    resumable: true,
    taskState,
    ...over
  } as Session
}

function seed(list: Session[]): void {
  useSessionsStore().folders.push({
    path: FOLDER,
    alias: 'api-gateway',
    expanded: true,
    sessions: list
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
}

const approval = (sessionId: string): PendingApprovalWire =>
  ({
    requestId: `r-${sessionId}`,
    sessionId,
    toolName: 'Bash',
    toolInput: { command: 'npm run migrate' },
    summary: 'Bash(npm run migrate)',
    createdAtMs: Date.now() - MINUTE
  }) as PendingApprovalWire

let wrapper: VueWrapper | null = null
async function mountSection(): Promise<VueWrapper> {
  useLayoutStore().needsYouOpen = true
  wrapper = mount(SidebarNeedsYou, { global: { plugins: [i18n] }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

const questionIds = (w: VueWrapper): string[] =>
  w.findAll('[data-needs-you-question]').map((e) => e.attributes('data-needs-you-row') ?? '')

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('questions in Needs you', () => {
  it('a question is a row', async () => {
    seed([
      session('q1', 'needs-input', { whatsHappening: 'Which port should the gateway listen on?' }),
      session('w1', 'working')
    ])
    const w = await mountSection()
    expect(questionIds(w)).toEqual(['q1'])
    const row = w.get('[data-needs-you-question]')
    expect(row.get('[data-needs-you-question-text]').text()).toBe(
      'Which port should the gateway listen on?'
    )
    expect(row.text()).toContain('api-gateway')
    expect(row.text()).toContain('Session q1')

    // Nothing says what it asks: the fallback.
    useSessionsStore().findSessionById('q1')!.whatsHappening = undefined
    await flushPromises()
    expect(w.get('[data-needs-you-question-text]').text()).toBe('Needs your input')
  })

  it('a question row opens its session', async () => {
    seed([session('q1', 'needs-input', { whatsHappening: 'Which port?' })])
    const select = vi.spyOn(useSessionsStore(), 'select')
    const w = await mountSection()
    const row = w.get('[data-needs-you-question]')
    expect(row.text()).not.toMatch(/Allow|Deny/)
    await row.trigger('click')
    expect(select).toHaveBeenCalledWith('q1')
  })

  it('one row per session', async () => {
    seed([session('s1', 'needs-input', { whatsHappening: 'Run the migration?' })])
    const sessions = useSessionsStore()
    sessions.addPendingApproval(approval('s1'))
    const w = await mountSection()
    // The held request wins: an approval row, no question row.
    expect(w.findAll('[data-needs-you-row="s1"]')).toHaveLength(1)
    expect(questionIds(w)).toEqual([])

    // The request goes (answered in the terminal, timed out): the question row takes its place.
    sessions.removePendingApproval('r-s1')
    await flushPromises()
    expect(questionIds(w)).toEqual(['s1'])

    // The session moves on: the row leaves.
    sessions.findSessionById('s1')!.taskState = 'working'
    await flushPromises()
    expect(questionIds(w)).toEqual([])
  })

  it('count includes questions', async () => {
    seed([
      session('q1', 'needs-input', { whatsHappening: 'Which port?' }),
      session('q2', 'needs-input'),
      session('s1', 'needs-input')
    ])
    const sessions = useSessionsStore()
    sessions.addPendingApproval(approval('s1'))
    const w = await mountSection()
    expect(sessions.inboxCount).toBe(3)
    expect(w.get('[data-dock-head]').text()).toContain('3')
    // The oldest item is the questions' (entered needs-input at their last write, 5 minutes ago).
    expect(w.get('[data-dock-head]').text()).toMatch(/0[45]m/)
  })

  it('open in needs you reveals and focuses the row', async () => {
    seed([
      session('q1', 'needs-input', { whatsHappening: 'Which port?' }),
      session('s1', 'needs-input')
    ])
    useSessionsStore().addPendingApproval(approval('s1'))
    const w = await mountSection()
    const layout = useLayoutStore()

    layout.revealInNeedsYou('q1')
    await flushPromises()
    const q = w.get('[data-needs-you-row="q1"]').element as HTMLElement
    expect(q.classList.contains('anim-jump-flash')).toBe(true)
    expect(document.activeElement).toBe(q)

    layout.revealInNeedsYou('s1')
    await flushPromises()
    const s = w.get('[data-needs-you-row="s1"]').element as HTMLElement
    expect(s.classList.contains('anim-jump-flash')).toBe(true)
    expect(s.contains(document.activeElement)).toBe(true)
  })
})
