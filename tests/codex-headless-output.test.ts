/**
 * T545 F9: reading a `codex exec --json` run (JSONL, one event per line). The recording is one
 * signed-in run of Codex CLI 0.174.0 (2026-12-14); the other shapes were seen live on 0.180.0 with
 * the fake model of `evals/t545-codex`.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseCodexHeadlessOutput } from '../src/main/providers/codex/headless-output'

const RESULTS = join(__dirname, '../evals/t545-codex/results')
const lines = (...events: unknown[]): string =>
  events.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n'

const thread = { type: 'thread.started', thread_id: '01a2749d-6653-7da3-8b8c-acb38f5368b4' }
const started = { type: 'turn.started' }
const says = (text: string, phase?: string): unknown => ({
  type: 'item.completed',
  item: { id: 'item_0', type: 'agent_message', text, ...(phase ? { phase } : {}) }
})
const done = (input = 1001, output = 11): unknown => ({
  type: 'turn.completed',
  usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: output }
})
const failed = (message?: string): unknown => ({
  type: 'turn.failed',
  error: message === undefined ? null : { message }
})
const UNREADABLE = { ok: false, reason: 'unparseable' }

describe('parseCodexHeadlessOutput', () => {
  it('reads the signed-in 0.174.0 recording: its answer, one turn, its usage', () => {
    const recorded = readFileSync(join(RESULTS, '2026-12-14-exec-json.jsonl'), 'utf8')
    expect(parseCodexHeadlessOutput(recorded)).toEqual({
      ok: true,
      isError: false,
      text: 'ok',
      turns: 1,
      usage: {
        scope: 'session',
        inputTokens: 11227,
        outputTokens: 5,
        reasoningTokens: 0,
        cacheReadTokens: 8960,
        cacheWriteTokens: 0
      }
    })
  })

  it('a failed turn is an error run that says why', () => {
    const why = 'stream disconnected before completion: the mock failed on purpose'
    const out = lines(thread, started, says('half'), { type: 'error', message: why }, failed(why))
    expect(parseCodexHeadlessOutput(out)).toEqual({ ok: true, isError: true, text: why, turns: 1 })
  })

  it('a failed turn with no reason still reads as a failure', () => {
    const r = parseCodexHeadlessOutput(lines(thread, started, failed()))
    expect(r).toMatchObject({ ok: true, isError: true })
    expect(r.ok && r.text).toBeTruthy()
  })

  it('a stream cut off before its turn ended is never a success', () => {
    expect(parseCodexHeadlessOutput('')).toEqual(UNREADABLE)
    expect(parseCodexHeadlessOutput(lines(thread))).toEqual(UNREADABLE)
    expect(parseCodexHeadlessOutput(lines(thread, started, says('half')))).toEqual(UNREADABLE)
    // Cut inside a line.
    const whole = lines(thread, started, says('ok'), done())
    expect(parseCodexHeadlessOutput(whole.slice(0, -20))).toEqual(UNREADABLE)
    // The first turn ended, the second did not.
    expect(
      parseCodexHeadlessOutput(lines(thread, started, says('one'), done(), started, says('tw')))
    ).toEqual(UNREADABLE)
  })

  it('an error that no turn end follows is the reason of the failure', () => {
    const out = lines(thread, started, { type: 'error', message: 'usage limit reached' })
    expect(parseCodexHeadlessOutput(out)).toEqual({
      ok: true,
      isError: true,
      text: 'usage limit reached'
    })
  })

  it('an error Codex recovered from does not fail the run', () => {
    const out = lines(
      thread,
      started,
      { type: 'error', message: 'Reconnecting... 1/5' },
      says('fine'),
      done()
    )
    expect(parseCodexHeadlessOutput(out)).toMatchObject({ ok: true, isError: false, text: 'fine' })
  })

  it('the count of the last turn is the whole run (usage is cumulative)', () => {
    const out = lines(
      thread,
      started,
      says('one'),
      done(1002, 12),
      started,
      says('two'),
      done(2005, 25)
    )
    expect(parseCodexHeadlessOutput(out)).toMatchObject({
      text: 'two',
      turns: 2,
      usage: { scope: 'session', inputTokens: 2005, outputTokens: 25 }
    })
  })

  it('the final answer wins over commentary, before or after it', () => {
    const answer = says('the answer', 'final_answer')
    const aloud = says('thinking aloud', 'commentary')
    for (const said of [
      [aloud, answer],
      [answer, aloud]
    ]) {
      expect(parseCodexHeadlessOutput(lines(thread, started, ...said, done()))).toMatchObject({
        text: 'the answer'
      })
    }
    // Without phases the last one that says something counts.
    expect(
      parseCodexHeadlessOutput(lines(thread, started, says('one'), says('two'), says(' '), done()))
    ).toMatchObject({ text: 'two' })
  })

  it('skips unknown events, broken fields and lines that are not events, without throwing', () => {
    const out = lines(
      'WARNING: This thread is configured to ask a human for approval.',
      '{not json',
      'null',
      '[]',
      '{}',
      thread,
      { type: 'something.new', item: 7 },
      started,
      { type: 'item.completed' },
      { type: 'item.completed', item: null },
      { type: 'item.completed', item: { type: 'agent_message', text: 5 } },
      { type: 'item.completed', item: { type: 'a_new_item', text: 'not an answer' } },
      { type: 'item.completed', item: { type: 'error', message: 'only a warning' } },
      says('fine'),
      { type: 'turn.completed', usage: { input_tokens: 'many', output_tokens: -1 } }
    )
    expect(parseCodexHeadlessOutput(out)).toEqual({
      ok: true,
      isError: false,
      text: 'fine',
      turns: 1
    })
  })
})
