import * as fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { anotherModelAnswered, isAnthropicModel } from '../../src/main/memory-runner/models'
import { mkRealTmp } from '../helpers/tmp'

/**
 * Memory U3 S-4 — a provider picked for one session, or exported in a shell, leaves nothing on disk
 * but the name of the model that answered, in the transcript.
 */

let root = ''
beforeEach(() => {
  root = mkRealTmp('harnu-runner-models-')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const answer = (model: unknown, text = 'ok'): string =>
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', model, content: text } })
const said = (text: string): string =>
  JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
const transcript = (...lines: string[]): string => {
  const file = path.join(root, 't.jsonl')
  fs.writeFileSync(file, lines.join('\n') + '\n')
  return file
}

describe('which names are Anthropic models', () => {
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
  ])('%s is one, as the CLI writes it', (name) => expect(isAnthropicModel(name)).toBe(true))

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
  ])('%s is not', (name) => expect(isAnthropicModel(name)).toBe(false))
})

describe('the models of a whole transcript', () => {
  it('is false for Anthropic answers and the markers the CLI adds', async () => {
    const file = transcript(said('hi'), answer('claude-opus-5-6'), answer('<synthetic>'))
    expect(await anotherModelAnswered(file)).toBe(false)
  })

  it('finds one answer of another model, however far back', async () => {
    const later = Array.from({ length: 3_000 }, () => answer('claude-opus-5-6', 'x'.repeat(2_000)))
    const file = transcript(answer('qwen3-coder:30b'), ...later)
    expect(await anotherModelAnswered(file)).toBe(true)
  })

  it('finds one in the last line, which may have no line break', async () => {
    const file = path.join(root, 't.jsonl')
    fs.writeFileSync(file, `${answer('claude-opus-5-6')}\n${answer('glm-4.6')}`)
    expect(await anotherModelAnswered(file)).toBe(true)
  })

  it('reads a line longer than one read of the file', async () => {
    const file = transcript(answer('glm-4.6', 'é'.repeat(3 * 1024 * 1024)))
    expect(await anotherModelAnswered(file)).toBe(true)
  })

  it('counts an answer that names no model', async () => {
    expect(await anotherModelAnswered(transcript(answer(undefined)))).toBe(true)
  })

  it('takes no model name from what somebody typed, or from a line that is not JSON', async () => {
    const file = transcript(said(answer('glm-4.6')), '{ "type": "assistant", half')
    expect(await anotherModelAnswered(file)).toBe(false)
  })
})
