/**
 * Reading a Copilot CLI headless run (T545 D6, D-9). `--output-format json` writes JSONL: one event
 * per line, the run's messages as `assistant.message`, each turn closed by `assistant.turn_end`, and
 * a final `result` event with the process's `exitCode`. The tick's stderr rides the same stream, so
 * a line that is not JSON is the CLI's own text; a failed run with no reply reports it. Pinned against live 1.0.124 captures
 * (`tests/fixtures/copilot/print-json-1.0.124-*.jsonl`).
 *
 * The result text is the last non-empty message. A run with no `result` event (killed, crashed, or
 * an error printed before the stream started) is unparseable, never a successful empty run. Copilot
 * reports no input tokens or cost in dollars, and a tool off the allowlist is simply absent rather
 * than refused, so there are no denials to roll up.
 */
import type { HeadlessResult } from '../../../shared/agent-adapter'

export function parseCopilotHeadlessOutput(stdout: string): HeadlessResult {
  let text = ''
  let turns = 0
  let outputTokens: number | undefined
  let exitCode: number | undefined
  let sawResult = false
  const plain: string[] = []
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    let ev: Record<string, unknown>
    try {
      if (!trimmed.startsWith('{')) throw new Error('not an event')
      ev = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      plain.push(trimmed)
      continue
    }
    const data = (ev.data && typeof ev.data === 'object' ? ev.data : {}) as Record<string, unknown>
    switch (ev.type) {
      case 'assistant.message':
        if (typeof data.content === 'string' && data.content.trim() !== '') text = data.content
        if (typeof data.outputTokens === 'number')
          outputTokens = (outputTokens ?? 0) + data.outputTokens
        break
      case 'assistant.turn_end':
        turns++
        break
      case 'result':
        sawResult = true
        if (typeof ev.exitCode === 'number') exitCode = ev.exitCode
        break
    }
  }
  if (!sawResult) return { ok: false, reason: 'unparseable' }
  const isError = exitCode !== undefined && exitCode !== 0
  if (isError && text === '' && plain.length > 0) text = plain.slice(-5).join('\n')
  return {
    ok: true,
    isError,
    text,
    ...(turns > 0 ? { turns } : {}),
    ...(outputTokens !== undefined ? { usage: { scope: 'session' as const, outputTokens } } : {})
  }
}
