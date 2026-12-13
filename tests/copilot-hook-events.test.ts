/**
 * T545 D1: Copilot's hook payloads in Harnu's words (A4 study, "Also observed"). Field names are
 * camelCase, the two approval events name an MCP tool differently, and the decision Copilot reads
 * back is not Claude's `hookSpecificOutput`.
 */
import { describe, expect, it } from 'vitest'
import {
  createCopilotHookFold,
  isCopilotMcpTool,
  normalizeCopilotHook,
  normalizeMcpToolName,
  serializeCopilotDecision
} from '../src/main/providers/copilot/hook-events'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

describe('normalizeCopilotHook', () => {
  it('normalizes preToolUse: toolName and toolArgs to tool_name and tool_input', () => {
    const n = normalizeCopilotHook('preToolUse', {
      sessionId: ID,
      timestamp: 1,
      cwd: '/w',
      toolCallId: 't1',
      toolName: 'bash',
      toolArgs: { command: 'touch a.txt' }
    })
    expect(n).toEqual({
      sessionId: ID,
      event: 'preToolUse',
      gate: 'PreToolUse',
      body: {
        session_id: `copilot:${ID}`,
        tool_name: 'bash',
        tool_input: { command: 'touch a.txt' },
        cwd: '/w'
      }
    })
  })

  it('reads toolArgs given as a JSON string', () => {
    const n = normalizeCopilotHook('preToolUse', {
      sessionId: ID,
      toolName: 'bash',
      toolArgs: '{"command":"ls"}'
    })
    expect(n?.body.tool_input).toEqual({ command: 'ls' })
  })

  it('a toolArgs string that is not a JSON object becomes no tool_input', () => {
    const n = normalizeCopilotHook('preToolUse', { sessionId: ID, toolName: 'bash', toolArgs: 'x' })
    expect(n?.body.tool_input).toBeUndefined()
  })

  it('normalizes permissionRequest: toolInput to tool_input, stub/stub_ping to stub-stub_ping', () => {
    const n = normalizeCopilotHook('permissionRequest', {
      hookName: 'permissionRequest',
      sessionId: ID,
      cwd: '/w',
      toolName: 'stub/stub_ping',
      toolInput: { x: 1 },
      permissionSuggestions: []
    })
    expect(n?.gate).toBe('PermissionRequest')
    expect(n?.body).toMatchObject({ tool_name: 'stub-stub_ping', tool_input: { x: 1 } })
  })

  // T545 D7 (review of #563): a message read stays an ordinary gated permissionRequest; the adapter
  // only proposes its own allow, which the bridge uses for a stamped session in active mode.
  it('a message read is a gated permissionRequest carrying a proposed allow', () => {
    const n = normalizeCopilotHook('permissionRequest', {
      sessionId: ID,
      toolName: 'harnu/message_read',
      toolInput: { messageId: 'msg-1a2b3c4d' }
    })
    expect(n?.event).toBe('permissionRequest')
    expect(n?.gate).toBe('PermissionRequest')
    expect(n?.answer).toEqual({
      event: 'harnuMessageRead',
      gate: 'PermissionRequest',
      decision: { permissionDecision: 'allow', by: 'harnu-message-read' }
    })
  })

  it('no other tool carries a proposed answer', () => {
    for (const toolName of ['harnu/get_fleet', 'harnu-message_read', 'other/message_read']) {
      const n = normalizeCopilotHook('permissionRequest', { sessionId: ID, toolName })
      expect(n?.answer).toBeUndefined()
    }
  })

  it('my-server/do_thing and my-server-do_thing normalize to the same name', () => {
    expect(normalizeMcpToolName('my-server/do_thing')).toBe(
      normalizeMcpToolName('my-server-do_thing')
    )
    expect(normalizeMcpToolName('bash')).toBe('bash')
  })

  it('observation events carry no gate', () => {
    for (const e of [
      'sessionStart',
      'postToolUse',
      'agentStop',
      'sessionEnd',
      'userPromptSubmitted'
    ])
      expect(normalizeCopilotHook(e, { sessionId: ID })?.gate).toBeUndefined()
  })

  it('a body without a UUID sessionId normalizes to null', () => {
    expect(normalizeCopilotHook('preToolUse', { toolName: 'bash' })).toBeNull()
    expect(normalizeCopilotHook('preToolUse', { sessionId: '../x' })).toBeNull()
  })
})

describe('the Copilot hook fold', () => {
  it.each([
    ['sessionStart', [{ type: 'state.changed', state: 'idle' }]],
    ['userPromptSubmitted', [{ type: 'state.changed', state: 'working' }]],
    ['preToolUse', [{ type: 'state.changed', state: 'working' }]],
    ['postToolUse', [{ type: 'state.changed', state: 'working' }]],
    ['permissionRequest', [{ type: 'state.changed', state: 'needs-input' }]],
    ['agentStop', [{ type: 'state.changed', state: 'idle' }]],
    ['sessionEnd', [{ type: 'session.ended', reason: 'completed' }]],
    ['somethingNew', []]
  ])('%s', (event, expected) => {
    const fold = createCopilotHookFold()
    const out = fold.fold({ sessionId: ID, event, ts: 5 })
    expect(out).toEqual(expected.map((e) => ({ ref: { nativeId: ID }, at: 5, ...e })))
  })
})

describe('serializeCopilotDecision', () => {
  it('serializes allow and deny for both gates in Copilot shape', () => {
    expect(
      JSON.parse(
        serializeCopilotDecision('PreToolUse', {
          permissionDecision: 'deny',
          reason: 'no',
          by: 'approval-inbox'
        })
      )
    ).toEqual({ permissionDecision: 'deny', permissionDecisionReason: 'no' })
    expect(
      JSON.parse(serializeCopilotDecision('PreToolUse', { permissionDecision: 'allow', by: 'x' }))
    ).toEqual({ permissionDecision: 'allow' })
    expect(
      JSON.parse(
        serializeCopilotDecision('PermissionRequest', { permissionDecision: 'allow', by: 'x' })
      )
    ).toEqual({ behavior: 'allow' })
    expect(
      JSON.parse(
        serializeCopilotDecision('PermissionRequest', {
          permissionDecision: 'deny',
          reason: 'no',
          by: 'x'
        })
      )
    ).toEqual({ behavior: 'deny', message: 'no' })
  })

  it('a deny with no reason says it was Harnu, in both shapes', () => {
    expect(
      JSON.parse(
        serializeCopilotDecision('PreToolUse', { permissionDecision: 'deny', by: 'approval-inbox' })
      )
    ).toEqual({ permissionDecision: 'deny', permissionDecisionReason: 'Denied in Harnu' })
    expect(
      JSON.parse(
        serializeCopilotDecision('PermissionRequest', {
          permissionDecision: 'deny',
          by: 'approval-inbox'
        })
      )
    ).toEqual({ behavior: 'deny', message: 'Denied in Harnu' })
  })

  it('null, ask, and a decision with no permission serialize to {}', () => {
    expect(serializeCopilotDecision('PreToolUse', null)).toBe('{}')
    expect(
      serializeCopilotDecision('PermissionRequest', { permissionDecision: 'ask', by: 'x' })
    ).toBe('{}')
    expect(serializeCopilotDecision('PreToolUse', { additionalContext: 'x', by: 'x' })).toBe('{}')
  })

  it('never puts who decided on the wire', () => {
    expect(
      serializeCopilotDecision('PreToolUse', { permissionDecision: 'deny', by: 'secret' })
    ).not.toContain('secret')
  })
})

describe('the approval gate of an MCP call (stp-18)', () => {
  it('an MCP tool is held at permissionRequest on both events; a built-in is not marked', () => {
    expect(isCopilotMcpTool('preToolUse', 'stub-stub_ping')).toBe(true)
    expect(isCopilotMcpTool('permissionRequest', 'stub/stub_ping')).toBe(true)
    expect(isCopilotMcpTool('preToolUse', 'bash')).toBe(false)
    expect(isCopilotMcpTool('preToolUse', 'web_fetch')).toBe(false)
    expect(isCopilotMcpTool('permissionRequest', 'bash')).toBe(false)
    expect(isCopilotMcpTool('postToolUse', 'stub-stub_ping')).toBe(false)
    expect(isCopilotMcpTool('preToolUse', undefined)).toBe(false)
    const pre = normalizeCopilotHook('preToolUse', { sessionId: ID, toolName: 'stub-stub_ping' })
    const perm = normalizeCopilotHook('permissionRequest', { sessionId: ID, toolName: 'stub/x' })
    const bash = normalizeCopilotHook('preToolUse', { sessionId: ID, toolName: 'bash' })
    expect(pre?.approvalGate).toBe('PermissionRequest')
    expect(perm?.approvalGate).toBe('PermissionRequest')
    expect(bash && 'approvalGate' in bash).toBe(false)
  })

  it('permissionRequest Allow and Deny shapes', () => {
    expect(
      JSON.parse(
        serializeCopilotDecision('PermissionRequest', { permissionDecision: 'allow', by: 'x' })
      )
    ).toEqual({ behavior: 'allow' })
    expect(
      JSON.parse(
        serializeCopilotDecision('PermissionRequest', { permissionDecision: 'deny', by: 'x' })
      )
    ).toEqual({ behavior: 'deny', message: 'Denied in Harnu' })
  })
})
