/**
 * What a person typed in a transcript record, as against what a program wrote there, pure
 * (ADR-0001: no I/O, no clock). One rule for every reader of transcripts that must not take a
 * program's text for the operator's: the memory runner and the prompt index.
 */

export type Obj = Record<string, unknown>

export const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Text that reaches a user line without the operator writing it: a command's output, a background
 * job's notice, another agent's message, or a turn Harnu injected (`[capy-…]` in older
 * transcripts), some of which carry what a page wrote. It is staged as tool output.
 */
export const WRITTEN_BY_SOMETHING_ELSE =
  /^\s*(?:<(?:local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|task-notification|teammate-message)\b|Another Claude session sent a message\b|\[(?:harnu|capy)-[a-z-]+\])/

/**
 * A multi-line paste as the CLI records it, inside a turn the operator otherwise typed. Harnu
 * pastes its own turns the same way, and what a person pastes can be a web page or a log, so none
 * of it counts as typed. The two tags carry one random id: the text inside cannot close it, and a
 * paste with no closing tag runs to the end. Splitting on it leaves the typed parts at every third
 * index and the pasted text two further on.
 */
const PASTE = /<pasted_content\b([^>]*)>([\s\S]*?)(?:<\/pasted_content\1>|$)/

/** A user turn's text as the parts the operator typed and the parts that are tool output. */
export function userParts(
  text: string,
  typed: boolean
): [source: 'operator' | 'tool', text: string][] {
  if (!typed || WRITTEN_BY_SOMETHING_ELSE.test(text)) return [['tool', text]]
  const split = text.split(PASTE)
  const parts: [source: 'operator' | 'tool', text: string][] = []
  for (let i = 0; i < split.length; i += 3) {
    const own = split[i].trim()
    parts.push([WRITTEN_BY_SOMETHING_ELSE.test(own) ? 'tool' : 'operator', own])
    parts.push(['tool', (split[i + 2] ?? '').trim()])
  }
  return parts
}

/**
 * Whether the CLI records the entry as typed by the operator (older lines record nothing). A
 * scheduled turn and a prompt a program sent carry no `origin` either, and nobody typed them: the
 * first was stored earlier, often by the model itself.
 */
export function fromOperator(entry: Obj): boolean {
  if (entry.turnOrigin === 'scheduled') return false
  const origin = entry.origin
  if (origin === undefined || origin === null) return entry.turnOrigin !== 'sdk'
  return isObj(origin) && origin.kind === 'human'
}

function blocksOf(content: unknown): Obj[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content.filter(isObj) : []
}

export function contentBlocks(entry: Obj): Obj[] {
  return blocksOf(isObj(entry.message) ? entry.message.content : undefined)
}

/**
 * A message that arrived while the session was working is not a turn: it is an attachment. The same
 * record carries notices nobody typed, so it is the operator's only when it says so.
 */
export function queuedMessage(entry: Obj): { blocks: Obj[]; typed: boolean } | null {
  const a = entry.type === 'attachment' && entry.uuid ? entry.attachment : null
  if (!isObj(a) || a.type !== 'queued_command') return null
  const typed =
    a.commandMode === 'prompt' && a.isMeta !== true && isObj(a.origin) && a.origin.kind === 'human'
  return { blocks: blocksOf(a.prompt), typed }
}
