// @vitest-environment jsdom
/**
 * T545 F7: main's drain starts a card through `session.dispatchCard`. Another client can refuse the launch
 * after the row exists (a folder Codex does not trust), so the answer waits for the launch and is the
 * reason when it was refused: the drain binds whatever answers with a session id.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import { makeCommandRouter } from '../src/renderer/src/stores/command-router'

const REPO = '/work/acme'
const WHY = 'Codex would save this folder as trusted'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  useSessionsStore().registerFolderImmediate({ path: REPO, gitBranch: 'main' })
})

const rows = (): string[] =>
  useSessionsStore()
    .folders.flatMap((f) => f.sessions)
    .map((s) => s.sessionId)

/** What the drain gets for a card, and whether it has it yet. */
function dispatch(provider?: string): { answer: Promise<unknown>; answered: () => boolean } {
  const router = makeCommandRouter(buildDispatchActions())
  const payload = { folderPath: REPO, prompt: 'read the card', ...(provider ? { provider } : {}) }
  let done = false
  const answer = Promise.resolve(router('session.dispatchCard', payload)).then((a) => {
    done = true
    return a
  })
  return { answer, answered: () => done }
}

describe('session.dispatchCard on another client', () => {
  it('refused: the drain gets the reason and no session, and the row goes', async () => {
    const { answer } = dispatch('codex')
    useSessionsStore().beginLaunch(rows()[0]!)(true, WHY)
    expect(await answer).toEqual({ error: WHY })
    expect(rows()).toEqual([])
  })

  it('started: the drain gets the session, and not before the launch is known', async () => {
    const { answer, answered } = dispatch('codex')
    const [id] = rows()
    await new Promise((r) => setTimeout(r, 0))
    expect(answered()).toBe(false)
    useSessionsStore().beginLaunch(id!)(false)
    expect(await answer).toEqual({ sessionId: id })
  })

  it('a Claude card is answered at once, as before', async () => {
    const { answer } = dispatch()
    expect(await answer).toEqual({ sessionId: rows()[0] })
  })
})
