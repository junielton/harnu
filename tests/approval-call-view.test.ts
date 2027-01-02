/**
 * BUG-25: Allow appears only once the whole call is visible. One rule in the pure core says whether an
 * Approval row shows the call whole, in part, or cannot read it, for hook rows and event rows alike
 * (design.md §6 "Needs you rows"). One test per example in the check's evidence.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  callView,
  parseApprovalBody,
  parseEventApproval,
  toolSummary,
  type EventApprovalInput
} from '../src/main/approval-parse'
import { createApprovalInbox } from '../src/main/provider-approvals-core'
import { normalizeCopilotHook } from '../src/main/providers/copilot/hook-events'
import { normalizeAntigravityHook } from '../src/main/providers/antigravity/hook-events'
import recorded from './fixtures/antigravity/1.5.30/hooks/baseline.PreToolUse.json'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const META = { requestId: 'r', createdAtMs: 1, deadlineMs: 3501 }

function hookRow(provider: string, body: Record<string, unknown>) {
  return parseApprovalBody(body, { ...META, provider })
}
function agy(name: string, args: unknown) {
  const n = normalizeAntigravityHook('PreToolUse', {
    conversationId: ID,
    toolCall: { name, args }
  })
  return hookRow('antigravity', n!.body)
}
function copilot(toolName: string, toolArgs: unknown) {
  const n = normalizeCopilotHook('preToolUse', { sessionId: ID, toolName, toolArgs })
  return hookRow('copilot', n!.body)
}

describe("the check's examples", () => {
  it('the recorded agy call reads its CommandLine and is whole', () => {
    const n = normalizeAntigravityHook('PreToolUse', recorded as Record<string, unknown>)
    const wire = hookRow('antigravity', n!.body)
    expect(wire.summary).toBe('run_command(touch done.txt)')
    expect(wire.view).toBe('whole')
    expect(wire).not.toHaveProperty('answers')
  })

  it.each([
    ['an argument before CommandLine', { Blocking: true, CommandLine: 'rm -rf .' }],
    ['Cwd after CommandLine', { CommandLine: 'rm -rf .', Cwd: '/' }]
  ])('agy, %s: shows CommandLine and is partial', (_label, args) => {
    const wire = agy('run_command', args)
    expect(wire.summary).toBe('run_command(rm -rf .)')
    expect(wire.view).toBe('part')
  })

  it.each([
    ['bash, description first', 'bash', { description: 'tidy', command: 'rm -rf /' }],
    ['edit', 'edit', { path: 'a.ts', old_str: 'a', new_str: 'b' }],
    [
      'an MCP call whose second argument matters',
      'github-delete_repo',
      { reason: 'tidy', repo: 'org/www' }
    ]
  ])('copilot %s is partial', (_label, tool, args) => {
    expect(copilot(tool, args).view).toBe('part')
  })

  it('copilot arguments that are not JSON are unreadable and take no Allow', () => {
    const wire = copilot('apply_patch', '*** Begin Patch')
    expect(wire.summary).toBe('apply_patch')
    expect(wire.view).toBe('unreadable')
    expect(wire.answers).toEqual(['deny'])
  })

  it.each([
    ['another argument first', 'commandExecution', { reason: 'tidy up', command: 'rm -rf /' }],
    ['an empty first argument', 'mcp', { note: '', target: 'prod' }],
    ['an empty command', 'bash', { command: '', script: 'rm -rf /' }],
    ['only an empty command', 'bash', { command: '' }]
  ])('%s is partial', (_label, tool, input) => {
    expect(callView('copilot', tool, input)).toBe('part')
  })

  it('a missing tool name is unreadable', () => {
    const wire = hookRow('copilot', { session_id: 's', tool_input: { command: 'rm -rf /' } })
    expect(wire.view).toBe('unreadable')
    expect(wire.answers).toEqual(['deny'])
  })
})

describe('callView', () => {
  it('one argument, or none, is whole', () => {
    expect(callView('copilot', 'bash', { command: 'ls' })).toBe('whole')
    expect(callView('copilot', 'edit', { path: 'a.ts' })).toBe('whole')
    expect(callView('copilot', 'list_things', {})).toBe('whole')
  })

  it('the harmless list is per client and per tool', () => {
    const input = { CommandLine: 'ls', toolSummary: 'List' }
    expect(callView('antigravity', 'run_command', input)).toBe('whole')
    expect(callView('copilot', 'run_command', input)).toBe('part')
    expect(callView('antigravity', 'write_file', { path: 'a', toolSummary: 'x' })).toBe('part')
    expect(callView('constructor', 'toString', { a: '1', b: '2' })).toBe('part')
  })

  it('an argument named __proto__ is kept and counts', () => {
    const wire = hookRow('copilot', {
      session_id: 's',
      tool_name: 'bash',
      tool_input: JSON.parse('{"command":"ls","__proto__":"x"}')
    })
    expect(Object.keys(wire.toolInput)).toEqual(['command', '__proto__'])
    expect(wire.view).toBe('part')
  })

  it('a tool the table does not know still reads key=value', () => {
    expect(toolSummary('x', { a: '1' })).toBe('x(a=1)')
  })
})

describe('event rows follow the same rule', () => {
  const E: EventApprovalInput = {
    provider: 'fake-server',
    address: 'fake-server:t-1',
    ref: { nativeId: 't-1' },
    adapterRequestId: '7',
    tool: 'shell',
    input: { command: 'ls' },
    options: ['allow-once', 'deny']
  }
  const meta = { requestId: 'r', createdAtMs: 1 }

  it('whole, partial and unreadable', () => {
    expect(parseEventApproval(E, meta).view).toBe('whole')
    expect(parseEventApproval({ ...E, input: { command: 'ls', cwd: '/' } }, meta).view).toBe('part')
    expect(parseEventApproval({ ...E, input: 'raw' }, meta).view).toBe('unreadable')
  })

  it('a missing tool name takes no Allow', () => {
    const wire = parseEventApproval({ ...E, tool: '' }, meta)
    expect(wire.view).toBe('unreadable')
    expect(wire.answers).toEqual(['deny'])
  })
})

describe('an unreadable row cannot be allowed', () => {
  it('a hand-made Allow on a hook row answers nothing; Deny still works', async () => {
    const send = vi.fn()
    const inbox = createApprovalInbox({ send, newId: () => 'r1' })
    const held = inbox.park('copilot', { session_id: 's', tool_name: 'apply_patch' })
    expect(inbox.respond('r1', 'allow')).toBe(false)
    expect(await inbox.answer('r1', 'allow')).toEqual({ ok: false, reason: 'not-offered' })
    expect(inbox.list()).toHaveLength(1)
    expect(inbox.respond('r1', 'deny')).toBe(true)
    expect(await held).toBe('deny')
  })
})
