// @vitest-environment jsdom
/**
 * T545 D6, D-10: the Scheduler names the client a worker runs on, only when it is not the default
 * one, and shows a save the client refuses inline instead of leaving the refused value on screen.
 */
import { describe, it, expect } from 'vitest'
import {
  workerClientName,
  clientRefusalCode,
  refusalMessageKey,
  WORKER_CLIENT_REFUSAL_CODES
} from '../src/renderer/src/lib/scheduler-client'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'

const COPILOT = { displayName: 'Copilot CLI', experimental: true }

describe('workerClientName', () => {
  it('is null for a worker with no provider: a Claude-only install renders as before', () => {
    expect(workerClientName(undefined, undefined)).toBeNull()
    expect(
      workerClientName('claude', { displayName: 'Claude Code', experimental: false })
    ).toBeNull()
  })
  it("names another client by its display name, or its id when the list doesn't know it", () => {
    expect(workerClientName('copilot', COPILOT)).toBe('Copilot CLI')
    expect(workerClientName('copilot', undefined)).toBe('copilot')
  })
})

describe('clientRefusalCode', () => {
  it("reads the refusal's code out of an IPC rejection, never main's English text", () => {
    const err = new Error(
      'Error invoking remote method \'scheduler:save\': WorkerClientRefusedError: MODEL_NOT_RECOGNIZED: Copilot CLI does not take the model "haiku".'
    )
    expect(clientRefusalCode(err)).toBe('MODEL_NOT_RECOGNIZED')
  })
  it('is null for any other error', () => {
    expect(clientRefusalCode(new Error('EACCES: permission denied'))).toBeNull()
    expect(clientRefusalCode('nope')).toBeNull()
  })
})

describe('refusalMessageKey', () => {
  it('every refusal code has a message in both locales', () => {
    const lookup = (dict: unknown, key: string): unknown =>
      key
        .split('.')
        .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict)
    for (const code of WORKER_CLIENT_REFUSAL_CODES) {
      const key = refusalMessageKey(code)
      expect(typeof lookup(en, key), `${key} in en`).toBe('string')
      expect(typeof lookup(ptBR, key), `${key} in pt-BR`).toBe('string')
    }
  })
})
