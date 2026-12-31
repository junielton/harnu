/**
 * Reading a headless Codex run (T545 F9). `codex exec --json` writes JSONL, one event per line:
 * `thread.started`, then for each turn `turn.started`, its items, and `turn.completed` with the usage
 * or `turn.failed` with the reason. Pinned against a signed-in run of 0.174.0 and runs of 0.180.0
 * with a fake model (`evals/t545-codex/results/`).
 *
 * A run whose last turn has no end was killed or crashed: unparseable, never a successful empty run.
 * An `error` event alone is not a failure, since Codex also reports what it recovers from; it is the
 * reason when no turn end follows it. Codex writes warnings as plain lines and as items of type
 * `error`, and a newer one may add events: all of those are skipped.
 */
import type { HeadlessResult, UsageReading } from '../../../shared/agent-adapter'

type Obj = Record<string, unknown>

const obj = (v: unknown): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {}

const words = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v : undefined

/** One line as an event; empty for a line that is not one. */
function eventOf(line: string): Obj {
  if (!line.trimStart().startsWith('{')) return {}
  try {
    return obj(JSON.parse(line))
  } catch {
    return {}
  }
}

/** Codex counts the whole thread, the earlier turns included, and its input has the cached tokens. */
function usageOf(raw: unknown): UsageReading | undefined {
  const u = obj(raw)
  const fields = {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    reasoningTokens: u.reasoning_output_tokens,
    cacheReadTokens: u.cached_input_tokens,
    cacheWriteTokens: u.cache_write_input_tokens
  }
  const counts = Object.entries(fields).filter(
    ([, v]) => typeof v === 'number' && Number.isFinite(v) && v >= 0
  )
  return counts.length ? { scope: 'session', ...Object.fromEntries(counts) } : undefined
}

export function parseCodexHeadlessOutput(stdout: string): HeadlessResult {
  let text = ''
  /** The turn gave its final answer: what it says after that is commentary. */
  let answered = false
  let turns = 0
  let running = false
  let failure: string | undefined
  /** An `error` that no turn end has followed yet. */
  let error: string | undefined
  let usage: UsageReading | undefined

  for (const line of stdout.split('\n')) {
    const event = eventOf(line)
    switch (event.type) {
      case 'turn.started':
        running = true
        answered = false
        break
      case 'item.completed': {
        const item = obj(event.item)
        const said = item.type === 'agent_message' ? words(item.text) : undefined
        const final = item.phase === 'final_answer'
        if (said !== undefined && (final || !answered)) text = said
        if (said !== undefined && final) answered = true
        break
      }
      case 'error':
        error = words(event.message) ?? error
        break
      case 'turn.completed':
        turns++
        running = false
        failure = undefined
        error = undefined
        usage = usageOf(event.usage) ?? usage
        break
      case 'turn.failed':
        turns++
        running = false
        failure =
          words(obj(event.error).message) ?? error ?? 'The Codex turn failed and gave no reason.'
        error = undefined
        break
    }
  }

  const why = error ?? failure
  if (why === undefined && (running || turns === 0)) return { ok: false, reason: 'unparseable' }
  return {
    ok: true,
    isError: why !== undefined,
    text: why ?? text,
    ...(turns > 0 ? { turns } : {}),
    ...(usage ? { usage } : {})
  }
}
