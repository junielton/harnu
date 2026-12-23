/**
 * Memory U3 S-4 — who answered in a transcript. A provider picked for one session, or exported in a
 * shell, is written in no settings file: what answered is what is left of it, the model's name and
 * the message's id. Nothing here sends anything.
 */

import { createReadStream } from 'node:fs'

/**
 * The names Anthropic's models have: `claude-<family>-<version>`, the older `claude-3-…-<family>`,
 * each with or without a date.
 */
const ANTHROPIC_MODEL =
  /^claude-(?:(?:opus|sonnet|haiku|fable|mythos)(?:-\d{1,2}){1,2}|3(?:-\d)?-(?:opus|sonnet|haiku))(?:-\d{8}|-latest)?$/

/**
 * The id Anthropic's own API writes on a message. Bedrock (`msg_bdrk_…`) and Vertex (`msg_vrtx_…`)
 * can answer under the same model names, and their ids say where the session ran.
 */
const ANTHROPIC_ID = /^msg_[A-Za-z0-9]+$/

/**
 * Whether Anthropic gave this answer directly: its name and its id both say so. `<synthetic>` marks
 * an answer the CLI wrote itself. Anything that is not known is another's.
 */
export function isAnthropicAnswer(model: unknown, id: unknown): boolean {
  if (model === '<synthetic>') return true
  if (typeof model !== 'string' || typeof id !== 'string') return false
  return ANTHROPIC_MODEL.test(model) && ANTHROPIC_ID.test(id)
}

/** Whether a line is an answer Anthropic did not give directly. */
function otherAnswer(line: Buffer): boolean {
  // Most lines are not answers, and are not worth parsing.
  if (!line.includes('"assistant"')) return false
  let entry: { type?: unknown; message?: { model?: unknown; id?: unknown } } | null
  try {
    entry = JSON.parse(line.toString('utf8'))
  } catch {
    return false
  }
  if (entry?.type !== 'assistant' || !entry.message) return false
  return !isAnthropicAnswer(entry.message.model, entry.message.id)
}

/**
 * Whether any answer in the whole transcript was not given by Anthropic directly: a session can
 * change where it runs half way. Read a piece at a time, so the app's main process stays free. Throws when
 * the file cannot be read.
 */
export async function answeredElsewhere(file: string): Promise<boolean> {
  // The pieces of a line that is not finished yet.
  let partial: Buffer[] = []
  for await (const chunk of createReadStream(file, { highWaterMark: 256 * 1024 })) {
    const bytes = chunk as Buffer
    let from = 0
    for (let end = bytes.indexOf(10); end >= 0; end = bytes.indexOf(10, from)) {
      const rest = bytes.subarray(from, end)
      const line = partial.length > 0 ? Buffer.concat([...partial, rest]) : rest
      if (otherAnswer(line)) return true
      partial = []
      from = end + 1
    }
    if (from < bytes.length) partial.push(bytes.subarray(from))
  }
  return partial.length > 0 && otherAnswer(Buffer.concat(partial))
}
