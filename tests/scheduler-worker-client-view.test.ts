// @vitest-environment jsdom
/**
 * T545 D6, D-10: the Scheduler names the client a worker runs on, only when it is not the default
 * one, and shows a save the client refuses inline instead of leaving the refused value on screen.
 */
import { describe, it, expect } from 'vitest'
import { workerClientName, clientRefusalText } from '../src/renderer/src/lib/scheduler-client'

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

describe('clientRefusalText', () => {
  it('reads the refusal out of an IPC rejection', () => {
    const err = new Error(
      'Error invoking remote method \'scheduler:save\': WorkerClientRefusedError: MODEL_NOT_RECOGNIZED: Copilot CLI does not take the model "haiku".'
    )
    expect(clientRefusalText(err)).toBe('Copilot CLI does not take the model "haiku".')
  })
  it('is null for any other error', () => {
    expect(clientRefusalText(new Error('EACCES: permission denied'))).toBeNull()
    expect(clientRefusalText('nope')).toBeNull()
  })
})
