/**
 * T545 D1: what the operator sees for an idle Copilot session. Interactive Copilot sends no hook
 * until the first prompt, so the adapter's boot signal (Copilot's lock on its session folder) is what keeps a
 * healthy session out of "no signal" (spec §5.7, ADR-0028 §5); hooks that stay dark after the first
 * prompt show as unknown. One that never boots still shows "no signal".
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

async function launchIdle(booted: boolean, promptWithNoHook = false): Promise<SessionSignalWire[]> {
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
    bootSignal: { pollMs: 5, timeoutMs: 1000, promptPollMs: 5, promptHookMs: 30 },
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
  // Copilot boots and claims the session, then waits at its prompt: no hook comes.
  if (booted) {
    mkdirSync(join(root, ID), { recursive: true })
    writeFileSync(join(root, ID, 'inuse.4242.lock'), '')
  }
  await new Promise((r) => setTimeout(r, 60))
  // The operator types; the log appears; a working hook would answer within ~80 ms.
  if (promptWithNoHook) {
    writeFileSync(join(root, ID, 'events.jsonl'), '{"type":"session.start"}\n')
    await new Promise((r) => setTimeout(r, 120))
  }
  // The deadline M passes with nobody typing.
  ;(fire as (() => void) | null)?.()
  await a.dispose()
  return changes
}

describe('an idle Copilot session and the no-signal deadline', () => {
  it('booted and waiting at its prompt: never "no signal"', async () => {
    expect((await launchIdle(true)).some((w) => w.noSignal)).toBe(false)
  })

  it('booted, then a prompt no hook answers (the hooks are dark): unknown', async () => {
    const changes = await launchIdle(true, true)
    expect(changes.some((w) => w.noSignal)).toBe(false)
    expect(changes.at(-1)).toMatchObject({ harnuSessionId: ROW, unknown: true })
  })

  it('never claimed its session (the CLI did not start): "no signal"', async () => {
    expect((await launchIdle(false)).at(-1)).toMatchObject({ harnuSessionId: ROW, noSignal: true })
  })
})
