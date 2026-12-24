import * as fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { answeredElsewhere, isAnthropicAnswer } from '../../src/main/memory-runner/models'
import { mkRealTmp } from '../helpers/tmp'

/**
 * Memory U3 S-4 — a provider picked for one session, or exported in a shell, leaves nothing on disk
 * but what answered: the model's name and the message's id, in the transcript.
 */

let root = ''
beforeEach(() => {
  root = mkRealTmp('harnu-runner-models-')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

/** The id Anthropic's own API writes on a message. */
const ID = 'msg_01AbCdEfGhIjKlMnOpQrStUv'
const answer = (model: unknown, text = 'ok', id: unknown = ID): string =>
  JSON.stringify({ type: 'assistant', message: { id, role: 'assistant', model, content: text } })
const said = (text: string): string =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
const transcript = (...lines: string[]): string => {
  const file = path.join(root, 't.jsonl')
  fs.writeFileSync(file, lines.join('\n') + '\n')
  return file
}

describe('which answers came from Anthropic directly', () => {
  it.each([
    'claude-opus-5-6',
    'claude-sonnet-5-6',
    'claude-haiku-5-5',
    'claude-fable-5-2',
    'claude-mythos-5-2',
    'claude-fable-5',
    'claude-opus-4-20250514',
    'claude-sonnet-4-5-20250929',
    'claude-3-opus-20240229',
    'claude-3-5-haiku-20241022',
    'claude-3-7-sonnet-latest',
    '<synthetic>'
  ])('%s is one, as the CLI writes it', (name) => expect(isAnthropicAnswer(name, ID)).toBe(true))

  it.each([
    'qwen3-coder:30b',
    'llama-3.3-70b',
    'gpt-5.1',
    'glm-4.6',
    'claude',
    'claude-local',
    'claude-opus-5-6:latest',
    'anthropic/claude-sonnet-5-6',
    // Bedrock and Vertex write their own forms: the call would not go where the session did.
    'anthropic.claude-sonnet-4-5-20250929-v1:0',
    'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
    'claude-sonnet-4-5@20250929',
    'synthetic',
    '',
    undefined,
    7
  ])('%s is not', (name) => expect(isAnthropicAnswer(name, ID)).toBe(false))

  it.each([
    // Bedrock and Vertex can answer with a plain name. Their ids say where the session ran.
    'msg_bdrk_01Fake000000000000000000',
    'msg_vrtx_01Fake000000000000000000',
    'msg_01_b',
    'msg_',
    'chatcmpl-123',
    'gen-1700000000',
    '',
    undefined,
    7
  ])('an Anthropic name with the id %s is not', (id) => {
    expect(isAnthropicAnswer('claude-sonnet-4-5-20250929', id)).toBe(false)
  })

  it('takes the marker the CLI writes itself by its name, whatever the id', () => {
    expect(isAnthropicAnswer('<synthetic>', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11')).toBe(true)
  })
})

describe('a whole transcript', () => {
  it('is false for Anthropic answers and the markers the CLI adds', async () => {
    const file = transcript(said('hi'), answer('claude-opus-5-6'), answer('<synthetic>'))
    expect(await answeredElsewhere(file)).toBe(false)
  })

  it('finds one answer of another model, however far back', async () => {
    const later = Array.from({ length: 3_000 }, () => answer('claude-opus-5-6', 'x'.repeat(2_000)))
    const file = transcript(answer('qwen3-coder:30b'), ...later)
    expect(await answeredElsewhere(file)).toBe(true)
  })

  it('finds one in the last line, which may have no line break', async () => {
    const file = path.join(root, 't.jsonl')
    fs.writeFileSync(file, `${answer('claude-opus-5-6')}\n${answer('glm-4.6')}`)
    expect(await answeredElsewhere(file)).toBe(true)
  })

  it('reads a line longer than one read of the file', async () => {
    const file = transcript(answer('glm-4.6', 'é'.repeat(3 * 1024 * 1024)))
    expect(await answeredElsewhere(file)).toBe(true)
  })

  it('finds an answer Bedrock gave under a plain name', async () => {
    const bedrock = answer(
      'claude-sonnet-4-5-20250929',
      'pong',
      'msg_bdrk_01Fake000000000000000000'
    )
    expect(await answeredElsewhere(transcript(said('say pong'), bedrock))).toBe(true)
  })

  it('counts an answer that names no model', async () => {
    expect(await answeredElsewhere(transcript(answer(undefined)))).toBe(true)
  })

  it('takes no model name from what somebody typed, or from a line that is not JSON', async () => {
    const file = transcript(said(answer('glm-4.6')), '{ "type": "assistant", half')
    expect(await answeredElsewhere(file)).toBe(false)
  })
})
