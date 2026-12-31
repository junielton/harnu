/**
 * T545 D6, D-9: reading a Copilot CLI tick's `--output-format json` stream (JSONL, one event per
 * line, a final `result` event). The fixtures are two live runs of Copilot CLI 1.0.124 under a
 * scratch COPILOT_HOME, scrubbed: a plain reply, and a run that called an allowed MCP tool
 * (`harnu-notify`) while `harnu-get_fleet` and `bash` were left off its allowlist.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseCopilotHeadlessOutput } from '../src/main/providers/copilot/headless-output'
import { createCopilotAdapter } from '../src/main/providers/copilot/adapter'

const fixture = (name: string): string =>
  readFileSync(join(__dirname, 'fixtures', 'copilot', name), 'utf8')

describe('parseCopilotHeadlessOutput', () => {
  it('reads a plain reply: its text, one turn, its output tokens', () => {
    expect(parseCopilotHeadlessOutput(fixture('print-json-1.0.124-reply.jsonl'))).toEqual({
      ok: true,
      isError: false,
      text: 'ok',
      turns: 1,
      usage: { scope: 'session', outputTokens: 5 }
    })
  })

  it('reads a tool run: the last non-empty message is the result, turns counted', () => {
    const r = parseCopilotHeadlessOutput(fixture('print-json-1.0.124-tools.jsonl'))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.isError).toBe(false)
    expect(r.text).toMatch(/^The harnu-notify tool worked\./)
    expect(r.turns).toBe(2)
    expect(r.usage?.outputTokens).toBe(357)
  })

  it('a nonzero exitCode on the result event is an error run', () => {
    const out =
      '{"type":"assistant.message","data":{"content":"boom"}}\n{"type":"result","exitCode":1}\n'
    expect(parseCopilotHeadlessOutput(out)).toMatchObject({ ok: true, isError: true, text: 'boom' })
  })

  it('no result event (a killed or crashed run, or a plain error line) is unparseable', () => {
    expect(parseCopilotHeadlessOutput('')).toEqual({ ok: false, reason: 'unparseable' })
    expect(parseCopilotHeadlessOutput('Error: not signed in\n')).toEqual({
      ok: false,
      reason: 'unparseable'
    })
    expect(
      parseCopilotHeadlessOutput('{"type":"assistant.message","data":{"content":"half"}}\n')
    ).toEqual({ ok: false, reason: 'unparseable' })
  })

  it("a failed run with no reply says the CLI's own error (stderr rides the same stream)", () => {
    const out =
      '{"type":"session.start","data":{}}\nError: Model "claude-haiku-4.5" does not support reasoning effort configuration (requested: "low").\n{"type":"result","exitCode":1}\n'
    expect(parseCopilotHeadlessOutput(out)).toMatchObject({
      ok: true,
      isError: true,
      text: 'Error: Model "claude-haiku-4.5" does not support reasoning effort configuration (requested: "low").'
    })
  })

  it('skips a stray non-JSON line in the stream', () => {
    const out =
      'warning: something\n{"type":"assistant.message","data":{"content":"fine"}}\n{"type":"result","exitCode":0}\n'
    expect(parseCopilotHeadlessOutput(out)).toMatchObject({ ok: true, text: 'fine' })
  })

  it('the Copilot adapter reads its own ticks with it', () => {
    const a = createCopilotAdapter({
      resolveCommand: async () => '/usr/local/bin/copilot',
      resolveVersion: async () => '1.0.124'
    })
    // T545 D8: it is wrapped in a stall owner (P9), so compare what it returns, not the function.
    for (const out of [
      '{"type":"assistant.message","data":{"content":"fine"}}\n{"type":"result","exitCode":0}\n',
      '{"type":"result","exitCode":1}\n',
      ''
    ]) {
      expect(a.parseHeadlessOutput?.(out)).toEqual(parseCopilotHeadlessOutput(out))
    }
  })
})
