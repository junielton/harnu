/**
 * T545 F5, task 3.3: a client that says which folder its session runs in. The call's own folder counts
 * as shown only when it is that one.
 */
import { describe, expect, it } from 'vitest'
import { callView, parseEventApproval, type CallView } from '../src/main/approval-parse'

const OWN = '/work/example-web'
const view = (input: Record<string, string>, sessionCwd?: string): CallView =>
  callView('codex', 'shell', input, sessionCwd)

describe('the folder of a call', () => {
  it('counts as shown when it is the session’s own', () => {
    expect(view({ command: 'ls', cwd: OWN }, OWN)).toBe('whole')
  })

  it.each([
    ['another folder', { command: 'ls', cwd: '/etc' }],
    ['a folder inside it', { command: 'ls', cwd: `${OWN}/src` }],
    ['one that starts the same', { command: 'ls', cwd: `${OWN}-old` }],
    ['an empty one', { command: 'ls', cwd: '' }],
    ['none', { command: 'ls' }]
  ])('counts as hidden for %s', (_, input) => {
    expect(view(input as Record<string, string>, OWN)).toBe('part')
  })

  it('an unknown session folder matches nothing', () => {
    expect(view({ command: 'ls', cwd: '' }, '')).toBe('part')
  })

  it.each([['.'], ['work/example-web'], ['~/example-web']])(
    'a folder that is not absolute (%s) is never the session’s own',
    (cwd) => {
      expect(view({ command: 'ls', cwd }, cwd)).toBe('part')
    }
  )

  it('a Windows folder is absolute too', () => {
    const own = 'C:\\work\\example-web'
    expect(view({ command: 'ls', cwd: own }, own)).toBe('whole')
  })

  it('the rest of the call still counts', () => {
    expect(view({ command: 'ls', cwd: OWN, kind: 'writeStdin' }, OWN)).toBe('part')
  })

  it('a client that does not say it behaves as before', () => {
    expect(view({ command: 'ls', cwd: OWN })).toBe('part')
    expect(view({ command: 'ls' })).toBe('whole')
  })
})

describe('the wire', () => {
  const event = {
    provider: 'codex',
    address: 'codex:t',
    ref: { nativeId: 't' },
    adapterRequestId: '1',
    tool: 'shell',
    input: { command: 'ls', cwd: OWN },
    options: ['allow-once' as const, 'deny' as const]
  }
  const meta = { requestId: 'r', createdAtMs: 1 }

  it('carries the call’s folder, the session’s and the client’s reason', () => {
    const wire = parseEventApproval({ ...event, sessionCwd: OWN, reason: 'to look' }, meta)
    expect(wire).toMatchObject({ cwd: OWN, sessionCwd: OWN, reason: 'to look', view: 'whole' })
    expect(wire.toolInput).toEqual({ command: 'ls', cwd: OWN })
  })

  it('has neither when the client did not say them', () => {
    const wire = parseEventApproval(event, meta)
    expect(wire).toMatchObject({ cwd: OWN, view: 'part' })
    expect(Object.keys(wire)).not.toContain('sessionCwd')
    expect(Object.keys(wire)).not.toContain('reason')
  })
})
