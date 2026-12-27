/**
 * T545 F2: the approval wire for a request a client raised over its own protocol (an event row). It
 * keys on the routed address, has no Harnu deadline, and says which buttons the client's options allow.
 */
import { describe, expect, it } from 'vitest'
import {
  parseApprovalBody,
  parseEventApproval,
  type EventApprovalInput
} from '../src/main/approval-parse'

const E: EventApprovalInput = {
  provider: 'fake-server',
  address: 'fake-server:t-1',
  ref: { nativeId: 't-1' },
  adapterRequestId: '7',
  tool: 'shell',
  input: { command: 'touch x', cwd: '/w' },
  options: ['allow-once', 'deny']
}
const META = { requestId: 'r-1', createdAtMs: 10 }

describe('parseEventApproval', () => {
  it('an event row keys on the address and has no deadline', () => {
    expect(parseEventApproval(E, META)).toMatchInlineSnapshot(`
      {
        "answers": [
          "allow",
          "deny",
        ],
        "createdAtMs": 10,
        "cwd": "/w",
        "deadlineMs": null,
        "provider": "fake-server",
        "requestId": "r-1",
        "sessionId": "fake-server:t-1",
        "summary": "shell(touch x)",
        "toolInput": {
          "command": "touch x",
          "cwd": "/w",
        },
        "toolName": "shell",
        "view": "part",
      }
    `)
  })

  it('options map to buttons', () => {
    const answers = (options: EventApprovalInput['options']): unknown =>
      parseEventApproval({ ...E, options }, META).answers
    expect(answers(['deny'])).toEqual(['deny'])
    expect(answers(['allow-always'])).toEqual([])
    expect(answers([])).toEqual([])
    expect(answers(['deny', 'allow-once'])).toEqual(['allow', 'deny'])
  })

  it('a non-string cwd and a non-object input are tolerated', () => {
    expect(parseEventApproval({ ...E, input: 'raw' }, META)).toMatchObject({
      cwd: '',
      toolInput: {},
      summary: 'shell'
    })
    expect(parseEventApproval({ ...E, input: { cwd: 3 } }, META).cwd).toBe('')
  })

  it('an input the row cannot show takes no Allow, only the Deny the client offers', () => {
    for (const input of ['rm -rf /', ['rm', '-rf', '/'], null, undefined, 7]) {
      const wire = parseEventApproval({ ...E, input }, META)
      expect(wire.summary).toBe('shell')
      expect(wire.answers).toEqual(['deny'])
      expect(parseEventApproval({ ...E, input, options: ['allow-once'] }, META).answers).toEqual([])
    }
    // A readable call with no arguments still takes both.
    expect(parseEventApproval({ ...E, input: {} }, META).answers).toEqual(['allow', 'deny'])
  })

  it('the hook parser is unchanged', () => {
    const wire = parseApprovalBody(
      {
        session_id: 'copilot:s',
        tool_name: 'bash',
        tool_input: { command: 'ls' },
        cwd: '/w'
      },
      { requestId: 'r', provider: 'copilot', createdAtMs: 1, deadlineMs: 3501 }
    )
    expect(wire).not.toHaveProperty('answers')
    expect(wire.deadlineMs).toBe(3501)
  })
})
