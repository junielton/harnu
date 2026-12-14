/**
 * T545 D6 on automations: `provider` lives on the stored automation. Absent reads as the default
 * client and the default client is never written, so a store of Claude automations is unchanged by
 * the field; the Worker projection the engine runs on carries it both ways.
 */
import { describe, expect, it } from 'vitest'
import { fromWorker, migrateSchedulers, toWorker } from '../../src/main/automations/migrate'
import { parseAutomationsFile } from '../../src/main/automations/store'
import { newWorker } from '../../src/main/scheduler-core'

const worker = (over: Record<string, unknown> = {}): ReturnType<typeof newWorker> => ({
  ...newWorker('w1'),
  folder: '/org/www',
  ...over
})

describe('provider on an automation', () => {
  it('a default-client worker becomes an automation with no provider field', () => {
    expect(Object.keys(fromWorker(worker()))).not.toContain('provider')
    expect(Object.keys(fromWorker(worker({ provider: 'claude' })))).not.toContain('provider')
  })

  it('another client is written, and the projection reads it back', () => {
    const a = fromWorker(worker({ provider: 'copilot', model: 'auto' }))
    expect(a.provider).toBe('copilot')
    expect(toWorker(a)?.provider).toBe('copilot')
    expect(toWorker(fromWorker(worker()))).not.toHaveProperty('provider')
  })

  it('moving a worker back to the default client drops the field from the automation', () => {
    const onCopilot = fromWorker(worker({ provider: 'copilot', model: 'auto' }))
    const back = fromWorker(worker({ model: 'haiku' }), onCopilot)
    expect(Object.keys(back)).not.toContain('provider')
  })

  it('schedulers.json workers keep their client through the migration', () => {
    const text = JSON.stringify({
      workers: [
        { ...worker({ id: 'a' }) },
        { ...worker({ id: 'b', provider: 'copilot', model: 'auto' }) }
      ]
    })
    const { automations } = migrateSchedulers(text)
    expect(automations.find((a) => a.id === 'a')).not.toHaveProperty('provider')
    expect(automations.find((a) => a.id === 'b')?.provider).toBe('copilot')
  })

  it('the store keeps a stored client as it is, and drops a value that is not one', () => {
    const one = fromWorker(worker({ provider: 'copilot', model: 'auto' }))
    const read = (provider: unknown): unknown =>
      parseAutomationsFile(JSON.stringify({ version: 1, automations: [{ ...one, provider }] }))
        .state.automations[0]
    expect((read('copilot') as { provider?: string }).provider).toBe('copilot')
    // An unknown client is kept: a run is skipped with the reason, never rewritten on load.
    expect((read('nope') as { provider?: string }).provider).toBe('nope')
    expect(read(42)).not.toHaveProperty('provider')
    expect(read('')).not.toHaveProperty('provider')
  })
})
