// @vitest-environment jsdom
/**
 * T545 F5 (review of #759, note 1): main stores and sends the address of a session of another client
 * (`codex:<id>`), and the sidebar knows it by its row: the bare id once the client lists it, the
 * `synthetic-…` id it was started under before that. Everything main sends by address has to reach that
 * row: a walk turn, a page event, a notice, a Your move card, speech, a chip and a mission.
 */
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { i18n } from '../src/renderer/src/i18n'
import YourMoveSession from '../src/renderer/src/components/YourMoveSession.vue'
import { hostViews } from '../src/renderer/src/lib/visible-sessions'
import {
  askLeaderOf,
  classifyReply,
  ledMissionRows
} from '../src/renderer/src/lib/mission-pane-view'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import { makeCommandRouter } from '../src/renderer/src/stores/command-router'
import { useMissionsStore } from '../src/renderer/src/stores/missions'
import { useSessionsStore, type Folder, type Session } from '../src/renderer/src/stores/sessions'

const CLAUDE = '40b13c23-ac97-41a7-9c4e-7f6a30a9cff5'
const NATIVE = '019a0b1c-2d3e-7f40-8a5b-6c7d8e9f0a1b'
const ADDRESS = `codex:${NATIVE}`
const STARTED = 'synthetic-11111111-2222-4333-8444-555555555555'

function session(sessionId: string, over: Partial<Session> = {}): Session {
  return {
    sessionId,
    fullPath: '',
    fileMtime: 0,
    firstPrompt: '',
    summary: '',
    messageCount: 0,
    created: '',
    modified: '2026-12-31T00:00:00.000Z',
    gitBranch: '',
    projectPath: '/repo/a',
    isSidechain: false,
    status: 'active',
    resumable: true,
    bridged: false,
    ...over
  }
}

/** The Codex session as its client lists it, and before that. */
const ROWS: Array<[string, Session]> = [
  ['a listed row', session(NATIVE, { provider: 'codex', summary: 'Add the search box' })],
  [
    'a row its client has not listed yet',
    session(STARTED, {
      provider: 'codex',
      synthetic: true,
      boundNativeId: NATIVE,
      summary: 'Add the search box'
    })
  ]
]

function withFleet(codex: Session): ReturnType<typeof useSessionsStore> {
  const sessions = useSessionsStore()
  sessions.folders = [
    {
      path: '/repo/a',
      alias: 'a',
      sessions: [session(CLAUDE), codex],
      expanded: true,
      pinned: true
    } as Folder
  ]
  sessions.select(CLAUDE)
  return sessions
}

beforeEach(() => {
  setActivePinia(createPinia())
  i18n.global.locale.value = 'en'
  ;(window as unknown as { api: unknown }).api = { requestAttention: vi.fn() }
})
afterEach(() => hostViews.clear())

describe.each(ROWS)('a Codex session main names by its address: %s', (_name, codex) => {
  it.each(['walk', 'page-event', 'overlay'] as const)(
    'a %s turn goes to it, not to the selected session',
    async (source) => {
      withFleet(codex)
      const out = await buildDispatchActions().deliverUserTurn!({
        sessionId: ADDRESS,
        folder: '/repo/a',
        text: 'turn',
        source
      })
      // No terminal in this test: `parked` names the session main would wake and then ask again.
      expect(out).toEqual({ parked: true, sessionId: codex.sessionId })
    }
  )

  it('a card, a notice and a chip open it and show its folder', () => {
    const sessions = withFleet(codex)
    expect(sessions.findSessionById(ADDRESS)?.sessionId).toBe(codex.sessionId)
    expect(sessions.folderAliasOf(ADDRESS)).toBe('a')
    expect(sessions.activateSession(ADDRESS)).toBe(true)
    expect(sessions.selectedId).toBe(codex.sessionId)
    sessions.select(CLAUDE)
    sessions.select(ADDRESS)
    expect(sessions.selectedId).toBe(codex.sessionId)
  })

  it('its Your move row has its name', () => {
    withFleet(codex)
    const card = {
      id: 'c1',
      sessionId: ADDRESS,
      folder: '/repo/a',
      kind: 'decide',
      ask: 'Which of the two?',
      source: 'agent',
      lane: 'live',
      openedAt: 1,
      updatedAt: 1
    }
    const w = mount(YourMoveSession, {
      props: {
        session: { sessionId: ADDRESS, cards: [{ card, rank: 0 }], left: 1 },
        open: false,
        page: 1,
        tabKey: null,
        openCards: new Set(),
        heights: new Map(),
        receipts: new Map()
      } as never,
      global: { plugins: [i18n], stubs: { YourMoveCard: true } }
    })
    // Until its client lists it, a new row is called that wherever it shows.
    expect(w.text()).toContain(codex.synthetic ? 'New session' : 'Add the search box')
    expect(w.text()).not.toContain('codex:')
    w.unmount()
  })

  it('speech stays quiet while the operator looks at it', () => {
    const sessions = withFleet(codex)
    sessions.windowFocused = true
    hostViews.set('tab', { sessionId: codex.sessionId, covered: false } as never)
    const actions = buildDispatchActions()
    const spoken: string[] = []
    const route = makeCommandRouter({
      ...actions,
      speechContext: () => ({ ...actions.speechContext!(), enabled: true, muted: false }),
      speakUtterance: ({ text }) => void spoken.push(text)
    })
    const say = { folderPath: '/repo/a', text: 'Done', sessionId: ADDRESS }
    expect(route('speech.say', say)).toEqual({ spoken: false, reason: 'focused' })
    expect(spoken).toEqual([])
  })

  it('the mission it leads shows on its row, and the doors name it by address', async () => {
    const detail = {
      id: 'mnt-0a1b2c3d',
      title: 'Notes search',
      status: 'open',
      state: 'open',
      leads: ADDRESS,
      progress: { unit: 'steps', total: 5, done: 2 },
      waiting: { items: [{ kind: 'attach', id: 'w1', requestId: 'r1', sessionId: ADDRESS }] },
      next: null,
      steps: [],
      sessions: [{ id: ADDRESS, role: 'leads' }]
    }
    const missionV4View = vi.fn(async (a: { missionId?: string; sessionId: string }) =>
      a.missionId || a.sessionId === ADDRESS
        ? {
            state: 'mission',
            missionId: detail.id,
            detail,
            sessions: [{ id: ADDRESS, role: 'leads', open: true }]
          }
        : { state: 'none', missions: [{ id: detail.id, title: detail.title, leads: ADDRESS }] }
    )
    const missionV4Door = vi.fn(async () => ({ ok: true, changed: true }))
    ;(window as unknown as { api: unknown }).api = {
      requestAttention: vi.fn(),
      missionList: vi.fn(async () => ({ views: [], unreadable: [] })),
      missionV4View,
      missionV4Door
    }
    const sessions = withFleet(codex)
    sessions.select(codex.sessionId)
    const missions = useMissionsStore()
    await missions.refresh()
    await missions.refreshV4()
    await flushPromises()

    expect(missionV4View).toHaveBeenCalledWith(expect.objectContaining({ sessionId: ADDRESS }))
    const reply = missions.v4ReplyForSession(codex.sessionId)
    expect(classifyReply(reply, codex.sessionId)).toBe('mission')
    const mission = missions.v4MissionForSession(codex.sessionId)!
    // Ask writes into this session's terminal, which goes by its row.
    expect(askLeaderOf(mission)).toBe(codex.sessionId)
    expect(missions.chipFor(codex.sessionId)?.text).toContain('2/5')
    expect(ledMissionRows(missions.readers, codex.sessionId)).toHaveLength(1)
    expect(missions.ledMissionsFor(codex.sessionId)).toHaveLength(1)

    await missions.runV4DoorOn(detail.id, { door: 'attach', sessionId: codex.sessionId })
    expect(missionV4Door).toHaveBeenCalledWith(
      expect.objectContaining({ door: 'attach', sessionId: ADDRESS })
    )
  })
})

describe('what is not a row by address', () => {
  it('an address no row has comes back as it is, and a turn for it falls back as before', async () => {
    const sessions = withFleet(ROWS[0][1])
    const other = 'codex:019a0b1c-0000-7f40-8a5b-6c7d8e9f0a1b'
    expect(sessions.rowIdOf(other)).toBe(other)
    expect(sessions.activateSession(other)).toBe(false)
    const out = await buildDispatchActions().deliverUserTurn!({
      sessionId: other,
      folder: '/repo/a',
      text: 'turn',
      source: 'walk'
    })
    expect(out).toEqual({ parked: true, sessionId: CLAUDE })
  })

  it('no session is no row, and no error', () => {
    const sessions = withFleet(ROWS[0][1])
    expect(sessions.findSessionById(undefined as unknown as string)).toBeNull()
    sessions.select(null as unknown as string)
    expect(sessions.selectedId).toBeNull()
  })

  it('another client with the same id is another session', () => {
    const sessions = withFleet(ROWS[0][1])
    expect(sessions.findSessionById(`copilot:${NATIVE}`)).toBeNull()
  })

  it('a Claude row is its own address, and a new row has none yet', () => {
    const sessions = withFleet(session(STARTED, { provider: 'codex', synthetic: true }))
    expect(sessions.addressOf(CLAUDE)).toBe(CLAUDE)
    expect(sessions.addressOf(STARTED)).toBe(STARTED)
  })
})

describe('an armed session (the guard’s list names it by address)', () => {
  it.each(ROWS)('has its badge on %s, and can be demoted there', async (_name, row) => {
    const sessions = withFleet(row)
    sessions.orchestratorSessionIds = new Set([ADDRESS, CLAUDE])
    // A badge shows only while the client asks Harnu about its calls.
    expect(sessions.isSessionOrchestratorOn(row.sessionId)).toBe(false)
    sessions.applySessionSignal({
      harnuSessionId: STARTED,
      nativeId: NATIVE,
      noSignal: false,
      unknown: false,
      toolGate: true
    })
    expect(sessions.isSessionOrchestratorOn(row.sessionId)).toBe(true)
    expect(sessions.isSessionOrchestratorOn(CLAUDE)).toBe(true)
    if (row.synthetic) return
    vi.stubGlobal('api', { ...window.api, orchestratorDisarm: async () => {} })
    await sessions.toggleOrchestrator(row.sessionId, false).catch(() => {})
    expect(sessions.isSessionOrchestratorOn(row.sessionId)).toBe(false)
    expect(sessions.isSessionOrchestratorOn(CLAUDE)).toBe(true)
  })
})
