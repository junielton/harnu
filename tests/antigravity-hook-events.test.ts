/**
 * T545 E4: Antigravity's hooks in Harnu's words, from the payloads E0 recorded on 1.5.30
 * (`tests/fixtures/antigravity/1.5.30/hooks/`). Harnu's script wraps each body as
 * `{"harnuRow": <row id>, "event": <agy's JSON>}`; the reply is D-5's vocabulary.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  STOP_NOT_IDLE_EVENT,
  createAntigravityHookFold,
  normalizeAntigravityHook,
  serializeAntigravityDecision
} from '../src/main/providers/antigravity/hook-events'
import { sentinelVerdict } from '../src/main/sentinel-core'

const ID = '16c52828-cdf5-4d3b-a5a2-6135902006f7'
const ROW = 'synthetic-9b2f1c3e-0000-4000-8000-000000000001'

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(__dirname, 'fixtures/antigravity/1.5.30/hooks', `${name}.json`), 'utf8')
  )
}

const wrap = (event: unknown, row: unknown = ROW): Record<string, unknown> => ({
  harnuRow: row,
  event
})

describe('normalizeAntigravityHook', () => {
  it('PreToolUse: the row id, the gate, and the tool in Claude names', () => {
    expect(normalizeAntigravityHook('PreToolUse', wrap(fixture('baseline.PreToolUse')))).toEqual({
      sessionId: ID,
      event: 'PreToolUse',
      gate: 'PreToolUse',
      harnuSessionId: ROW,
      body: {
        session_id: `antigravity:${ID}`,
        tool_name: 'run_command',
        tool_input: {
          CommandLine: 'touch done.txt',
          WaitMsBeforeAsync: 5000,
          toolSummary: 'Create empty done.txt file'
        },
        cwd: '/tmp/agy-probe/ws/baseline'
      }
    })
  })

  it('an unwrapped body reads the same, with no row id', () => {
    const n = normalizeAntigravityHook('PreToolUse', fixture('baseline.PreToolUse'))
    expect(n?.sessionId).toBe(ID)
    expect(n?.harnuSessionId).toBeUndefined()
    expect(n?.body.tool_name).toBe('run_command')
  })

  it('every E0 event carries its conversation id and no gate but PreToolUse', () => {
    for (const name of [
      'baseline.SessionStart',
      'baseline.PreInvocation',
      'baseline.PostInvocation',
      'baseline.PostToolUse',
      'p9-resume.PreInvocation'
    ]) {
      const ev = fixture(name)
      const n = normalizeAntigravityHook(String(ev.hookEventName), wrap(ev))
      expect(n?.sessionId).toBe(ID)
      expect(n?.harnuSessionId).toBe(ROW)
      expect(n?.gate).toBeUndefined()
      expect(n?.body.session_id).toBe(`antigravity:${ID}`)
    }
  })

  it('a missing or non-UUID conversationId is not a body Harnu can attribute', () => {
    const ev = fixture('baseline.PreToolUse')
    expect(
      normalizeAntigravityHook('PreToolUse', wrap({ ...ev, conversationId: undefined }))
    ).toBeNull()
    expect(normalizeAntigravityHook('PreToolUse', wrap({ ...ev, conversationId: 'x' }))).toBeNull()
    expect(normalizeAntigravityHook('PreToolUse', wrap(null))).toBeNull()
    expect(normalizeAntigravityHook('PreToolUse', wrap('not an object'))).toBeNull()
  })

  it('a row id that is not a plain id string is ignored', () => {
    const ev = fixture('baseline.SessionStart')
    for (const row of [42, '', 'a"b', '../x', null]) {
      expect(
        normalizeAntigravityHook('SessionStart', wrap(ev, row))?.harnuSessionId
      ).toBeUndefined()
    }
  })

  it('Stop moves to idle only when agy says it is fully idle', () => {
    const stop = fixture('baseline.Stop')
    expect(normalizeAntigravityHook('Stop', wrap(stop))?.event).toBe('Stop')
    expect(normalizeAntigravityHook('Stop', wrap({ ...stop, fullyIdle: false }))?.event).toBe(
      STOP_NOT_IDLE_EVENT
    )
    const { fullyIdle: _drop, ...noField } = stop
    expect(normalizeAntigravityHook('Stop', wrap(noField))?.event).toBe(STOP_NOT_IDLE_EVENT)
  })

  it('a PreToolUse with no toolCall still gates, with no tool fields', () => {
    const { toolCall: _drop, ...ev } = fixture('baseline.PreToolUse')
    const n = normalizeAntigravityHook('PreToolUse', wrap(ev))
    expect(n?.gate).toBe('PreToolUse')
    expect(n?.body.tool_name).toBeUndefined()
    expect(n?.body.tool_input).toBeUndefined()
  })

  it('a catastrophic run_command reaches the Sentinel as a shell command (D-7)', () => {
    const ev = {
      ...fixture('baseline.PreToolUse'),
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'rm -rf ~', WaitMsBeforeAsync: '5000' }
      }
    }
    const n = normalizeAntigravityHook('PreToolUse', wrap(ev))
    expect(sentinelVerdict(n?.body.tool_name, n?.body.tool_input).dangerous).toBe(true)
  })
})

describe('the fold', () => {
  const fold = createAntigravityHookFold()
  const at = 1_000
  const state = (event: string): unknown => fold.fold({ sessionId: ID, event, ts: at })

  it.each(['SessionStart', 'PreInvocation', 'PreToolUse'])('%s → working', (event) => {
    expect(state(event)).toEqual([
      { ref: { nativeId: ID }, at, type: 'state.changed', state: 'working' }
    ])
  })

  it('Stop (fully idle) → idle', () => {
    expect(state('Stop')).toEqual([
      { ref: { nativeId: ID }, at, type: 'state.changed', state: 'idle' }
    ])
  })

  it.each(['PostToolUse', 'PostInvocation', STOP_NOT_IDLE_EVENT, 'UserPromptSubmit', 'Nope'])(
    '%s moves nothing',
    (event) => {
      expect(state(event)).toEqual([])
    }
  )

  it('is stateless: the same event twice folds the same way both times (a double fire, P-9)', () => {
    // A fresh fold, and the expected events spelled out: comparing two calls with each other would
    // stay green for a fold that drops repeats once an earlier test had already seen the event.
    const f = createAntigravityHookFold()
    const one = (event: string, ts: number): unknown => f.fold({ sessionId: ID, event, ts })
    const working = (ts: number): unknown => [
      { ref: { nativeId: ID }, at: ts, type: 'state.changed', state: 'working' }
    ]
    const idle = (ts: number): unknown => [
      { ref: { nativeId: ID }, at: ts, type: 'state.changed', state: 'idle' }
    ]
    expect(one('PreToolUse', 5)).toEqual(working(5))
    expect(one('PreToolUse', 5)).toEqual(working(5))
    expect(one('PreToolUse', 6)).toEqual(working(6))
    expect(one('Stop', 7)).toEqual(idle(7))
    expect(one('Stop', 7)).toEqual(idle(7))
    // forget remembers nothing either way.
    f.forget(ID)
    expect(one('PreToolUse', 8)).toEqual(working(8))
  })
})

describe('serializeAntigravityDecision (D-5)', () => {
  it('Allow is auto_approve, the one answer that grants past request-review (E0)', () => {
    expect(
      serializeAntigravityDecision('PreToolUse', { permissionDecision: 'allow', by: 'inbox' })
    ).toBe('{"decision":"auto_approve"}')
  })

  it('Deny carries its reason, or a default one', () => {
    expect(
      serializeAntigravityDecision('PreToolUse', {
        permissionDecision: 'deny',
        reason: 'no',
        by: 'inbox'
      })
    ).toBe('{"decision":"deny","reason":"no"}')
    expect(
      serializeAntigravityDecision('PreToolUse', { permissionDecision: 'deny', by: 'x' })
    ).toBe('{"decision":"deny","reason":"Denied in Harnu"}')
  })

  it('no decision, or ask, is {}: agy applies its own rules', () => {
    expect(serializeAntigravityDecision('PreToolUse', null)).toBe('{}')
    expect(serializeAntigravityDecision('PreToolUse', { permissionDecision: 'ask', by: 'x' })).toBe(
      '{}'
    )
    expect(serializeAntigravityDecision('PreToolUse', { by: 'x' })).toBe('{}')
  })

  it('never puts who decided on the wire', () => {
    const out = serializeAntigravityDecision('PreToolUse', {
      permissionDecision: 'deny',
      by: 'sentinel-secret-name'
    })
    expect(out).not.toContain('sentinel-secret-name')
  })
})
