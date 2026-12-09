/**
 * T545 D1: what the operator sees for an idle Copilot session. Interactive Copilot sends no hook
 * until the first prompt, so the adapter's boot signal (its event log appearing) is what keeps a
 * healthy session out of "no signal" (spec §5.7, ADR-0028 §5). One that never boots still shows it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { createCopilotAdapter } from '../src/main/providers/copilot/adapter'
import { createSignalMonitor, type SessionSignalWire } from '../src/main/session-signal'
import type { AdapterEvent } from '../src/shared/agent-adapter'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const ROW = 'synthetic-1'
let dir = ''

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

async function launchIdle(writeLog: boolean): Promise<SessionSignalWire[]> {
  dir = mkdtempSync(join(realTmpdir(), 'harnu-copilot-nosignal-'))
  const root = join(dir, 'session-state')
  const changes: SessionSignalWire[] = []
  let fire: (() => void) | null = null
  const monitor = createSignalMonitor({
    deadlineMs: () => 5_000,
    setTimer: (fn) => ((fire = fn), 1),
    clearTimer: () => undefined,
    onChange: (w) => changes.push(w)
  })
  const a = createCopilotAdapter({
    resolveCommand: async () => '/usr/local/bin/copilot',
    resolveVersion: async () => '1.0.124',
    runHelp: async () => '',
    sessionStateExists: async () => false,
    sessionStateRoot: () => root,
    bootSignal: { pollMs: 5, timeoutMs: 1000 },
    log: () => undefined
  })
  await a.start({
    emit: (event: AdapterEvent) =>
      monitor.observe({ provider: 'copilot', address: `copilot:${ID}`, event }),
    dataDir: dir,
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    runFile: async () => ({ stdout: '', stderr: '' })
  })
  await a.launch({ harnuSessionId: ROW, cwd: '/w', nativeId: ID })
  // Copilot boots and waits at its prompt: it writes session.start, and no hook comes.
  if (writeLog) {
    mkdirSync(join(root, ID), { recursive: true })
    writeFileSync(join(root, ID, 'events.jsonl'), '{"type":"session.start"}\n')
  }
  await new Promise((r) => setTimeout(r, 60))
  // The deadline M passes with nobody typing.
  ;(fire as (() => void) | null)?.()
  await a.dispose()
  return changes
}

describe('an idle Copilot session and the no-signal deadline', () => {
  it('booted and waiting at its prompt: never "no signal"', async () => {
    expect((await launchIdle(true)).some((w) => w.noSignal)).toBe(false)
  })

  it('never wrote its event log (not signed in, crashed at boot): "no signal"', async () => {
    expect((await launchIdle(false)).at(-1)).toMatchObject({ harnuSessionId: ROW, noSignal: true })
  })
})
