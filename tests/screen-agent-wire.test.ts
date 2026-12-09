import { describe, it, expect } from 'vitest'
import {
  reduceDetect,
  wireAgentId,
  INITIAL_DETECT_STATE
} from '../src/main/detect/detect-orchestrate-core'
import { parseManifest } from '../src/main/detect/manifest-load-core'
import type { CompiledManifest } from '../src/main/detect/screen-detect-core'

/**
 * T544 (spec 2026-12-09-t544-terminal-only-tier, G-1, AC-6): the detector tells the renderer WHICH
 * CLI it classified, not only the state, so a folder terminal can become and stop being Unmanaged.
 * `send` fires when the state or the wire id changes; an out-of-pattern id travels as `other`.
 */

const compile = (raw: unknown): CompiledManifest => {
  const r = parseManifest(raw)
  if (!r.ok) throw new Error(`bad test manifest: ${r.error}`)
  return r.manifest
}

const manifest = (agent: string, marker: string): CompiledManifest =>
  compile({
    agent,
    match: { contentAny: [marker] },
    scan: { lines: 30 },
    rules: [{ state: 'working', any: ['Thinking'] }],
    fallback: 'idle'
  })

const codex = manifest('codex', 'codex>')
const aider = manifest('aider', 'aider>')
const weird = manifest('my fancy/agent!', 'weird>')
const NOW = 1_700_000_000_000
const snap = (lines: string[]): { lines: string[]; title: null } => ({ lines, title: null })

describe('reduceDetect agent wire (T544)', () => {
  it('sends on an agent change alone', () => {
    const first = reduceDetect(INITIAL_DETECT_STATE, snap(['codex>']), [codex, aider], NOW)
    expect(first.agent).toBe('codex')
    expect(first.send).toBe(true)
    // Same idle state, different CLI: the TaskState does not change, the agent does.
    const second = reduceDetect(first.state, snap(['aider>']), [codex, aider], NOW + 1)
    expect(second.state.taskState).toBe(first.state.taskState)
    expect(second.emit).toBeUndefined()
    expect(second.agent).toBe('aider')
    expect(second.send).toBe(true)
  })

  it('does not send when neither the agent nor the state changes', () => {
    const first = reduceDetect(INITIAL_DETECT_STATE, snap(['codex>']), [codex], NOW)
    const again = reduceDetect(first.state, snap(['codex>']), [codex], NOW + 1)
    expect(again.send).toBe(false)
    expect(again.agent).toBe('codex')
  })

  it('sends agent null when the pane stops being recognized', () => {
    const first = reduceDetect(INITIAL_DETECT_STATE, snap(['codex>']), [codex], NOW)
    const gone = reduceDetect(first.state, snap(['$ ']), [codex], NOW + 1)
    expect(gone.agent).toBeNull()
    expect(gone.send).toBe(true)
    // A plain shell that was never recognized sends nothing.
    const plain = reduceDetect(INITIAL_DETECT_STATE, snap(['$ ']), [codex], NOW)
    expect(plain.send).toBe(false)
    expect(plain.agent).toBeNull()
  })

  it('maps an out-of-pattern id to other, and keeps the raw id in the explain trace', () => {
    const out = reduceDetect(INITIAL_DETECT_STATE, snap(['weird>']), [weird], NOW)
    expect(out.agent).toBe('other')
    expect(out.state.agent).toBe('other')
    expect(out.explain?.agent).toBe('my fancy/agent!')
  })

  it('wireAgentId keeps ids of [A-Za-z0-9._-]{1,40} and maps the rest', () => {
    expect(wireAgentId('codex')).toBe('codex')
    expect(wireAgentId('open-code_2.x')).toBe('open-code_2.x')
    expect(wireAgentId('a'.repeat(40))).toBe('a'.repeat(40))
    expect(wireAgentId('a'.repeat(41))).toBe('other')
    expect(wireAgentId('has space')).toBe('other')
    expect(wireAgentId('')).toBe('other')
  })
})
