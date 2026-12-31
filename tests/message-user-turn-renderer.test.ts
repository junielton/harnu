// @vitest-environment jsdom
/**
 * T545 D7: a `[harnu-message]` notice reaches exactly the session it names. Unlike a page event, it
 * never falls back to the folder's selected session (a notice for X must not be typed into Y).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSessionsStore, type Folder, type Session } from '../src/renderer/src/stores/sessions'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import {
  makeCommandRouter,
  type CommandRouterActions
} from '../src/renderer/src/stores/command-router'

function session(sessionId: string): Session {
  return {
    sessionId,
    fullPath: '',
    fileMtime: 0,
    firstPrompt: '',
    summary: '',
    messageCount: 0,
    created: '',
    modified: '2026-12-11T00:00:00.000Z',
    gitBranch: '',
    projectPath: '/repo/a',
    isSidechain: false,
    status: 'active',
    resumable: true,
    bridged: false
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  const sessions = useSessionsStore()
  sessions.folders = [
    {
      path: '/repo/a',
      alias: 'a',
      sessions: [session('selected-one')],
      expanded: true,
      pinned: true
    } as Folder
  ]
  sessions.select('selected-one')
})

describe('session.userTurn with source message', () => {
  it('a recipient with no live terminal is held, never routed to the selected session', async () => {
    const actions = buildDispatchActions()
    const out = await actions.deliverUserTurn!({
      sessionId: 'not-live',
      folder: '/repo/a',
      text: '[harnu-message] …',
      source: 'message'
    })
    expect(out).toEqual({ held: true })
  })

  it('a page event in the same situation does fall back to the selected session', async () => {
    const actions = buildDispatchActions()
    const out = await actions.deliverUserTurn!({
      sessionId: 'not-live',
      folder: '/repo/a',
      text: 'event',
      source: 'page-event'
    })
    expect(out).toEqual({ parked: true, sessionId: 'selected-one' })
  })

  it('the router forwards it with an empty folder, and refuses it without a session id', () => {
    let seen: unknown = null
    const r = makeCommandRouter({
      deliverUserTurn: (t) => {
        seen = t
        return { held: true }
      }
    } as unknown as CommandRouterActions)
    const turn = { sessionId: 's1', folder: '', text: 'line', source: 'message' }
    expect(r('session.userTurn', turn)).toEqual({ held: true })
    expect(seen).toEqual(turn)
    expect(r('session.userTurn', { ...turn, sessionId: '' })).toEqual({ error: 'BAD_ARGS' })
    expect(r('session.userTurn', { ...turn, source: 'overlay' })).toEqual({ error: 'BAD_ARGS' })
  })
})
