/**
 * T545 D7 (review of the worker move, #563): when the renderer's answer never comes back (the bridge
 * timed out or failed), a notice main already typed may still be at the prompt. That is `stranded`,
 * never a clean refusal ("nothing was sent").
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ writes: [] as string[], state: 'idle' }))

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../src/main/pty', () => ({
  livePtyIdForSession: () => 'pty-1',
  operatorWritesTo: () => 0,
  sessionOwnedByHarnu: () => true,
  // The paste never shows: the guard's own answer would be slow; the bridge gives up first.
  sessionScreenFor: () => ({
    read: async () => ({
      stale: false,
      snapshot: { rows: [], cursor: { row: 0, col: 0 }, altScreen: true }
    })
  }),
  writeHarnuBytes: (_p: string, data: string) => void h.writes.push(data)
}))
vi.mock('../src/main/detect/task-state-hub', () => ({
  getTaskState: () => h.state,
  addTaskEventObserver: () => () => {}
}))
vi.mock('../src/main/adapter-registry', () => ({
  adapterFor: () => ({ readComposer: () => ({ kind: 'empty' }) })
}))

const SESSION = 'copilot:11111111-2222-3333-4444-555555555555'
const ref = { harnuSessionId: SESSION } as never

describe('the bridge gives up on a notice', () => {
  beforeEach(() => {
    h.writes.length = 0
    vi.resetModules()
  })

  it('after the notice was typed: stranded', async () => {
    const md = await import('../src/main/message-delivery')
    md.setMessageDeliveryBridge({
      dispatch: async (_c, payload) => {
        const p = payload as { sessionId: string; text: string }
        // Main types the notice, then the renderer's answer is lost.
        void md.noticeGuard.deliver(p.sessionId, 'pty-1', p.text)
        await new Promise((r) => setTimeout(r, 0))
        throw new Error('bridge timeout')
      }
    })
    expect(await md.messagePromptPort.paste(ref, 'a notice')).toBe('stranded')
    expect(h.writes[0]).toContain('a notice')
  })

  it('before anything was typed: busy, so the message stays queued', async () => {
    const md = await import('../src/main/message-delivery')
    md.setMessageDeliveryBridge({
      dispatch: async () => {
        throw new Error('bridge timeout')
      }
    })
    expect(await md.messagePromptPort.paste(ref, 'a notice')).toBe('busy')
    expect(h.writes).toEqual([])
    // The bridge answers a timeout or a closed window with an error object, not a throw.
    md.setMessageDeliveryBridge({ dispatch: async () => ({ ok: false, error: 'BRIDGE_TIMEOUT' }) })
    expect(await md.messagePromptPort.paste(ref, 'a notice')).toBe('busy')
  })
})
