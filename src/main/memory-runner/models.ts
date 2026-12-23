/**
 * Memory U3 S-4 — which models answered in a transcript. A provider picked for one session, or
 * exported in a shell, is written in no settings file: the name of the model that answered is what
 * is left of it. Nothing here sends anything.
 */

import { createReadStream } from 'node:fs'

/**
 * The names the CLI writes on an answer from Anthropic: `claude-<family>-<version>`, the older
 * `claude-3-…-<family>`, each with or without a date. Bedrock and Vertex write their own forms,
 * which do not match: the closed call would not go where those sessions did.
 */
const ANTHROPIC_MODEL =
  /^claude-(?:(?:opus|sonnet|haiku|fable|mythos)(?:-\d{1,2}){1,2}|3(?:-\d)?-(?:opus|sonnet|haiku))(?:-\d{8}|-latest)?$/

/** `<synthetic>` marks an answer the CLI wrote itself. A name that is not known is another's. */
export const isAnthropicModel = (name: unknown): boolean =>
  typeof name === 'string' && (name === '<synthetic>' || ANTHROPIC_MODEL.test(name))

/** Whether a line is an answer of a model that is not Anthropic's. */
function otherAnswer(line: Buffer): boolean {
  // Most lines are not answers, and are not worth parsing.
  if (!line.includes('"assistant"')) return false
  let entry: { type?: unknown; message?: { model?: unknown } } | null
  try {
    entry = JSON.parse(line.toString('utf8'))
  } catch {
    return false
  }
  if (entry?.type !== 'assistant' || !entry.message) return false
  return !isAnthropicModel(entry.message.model)
}

/**
 * Whether any answer in the whole transcript is from a model that is not Anthropic's: a session can
 * change models half way. Read a piece at a time, so the app's main process stays free. Throws when
 * the file cannot be read.
 */
export async function anotherModelAnswered(file: string): Promise<boolean> {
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
