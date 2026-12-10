/**
 * T545 D1: the experimental-clients flag. A client other than Claude is off until the operator
 * names it in `settings.json` (`experimentalClients`) or, for development and the live check, in
 * `HARNU_EXPERIMENTAL_CLIENTS`. Read once at boot; anything malformed is ignored, never an error.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  enabledExperimentalClients,
  isClientEnabled,
  loadExperimentalClients,
  parseExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'

const read = (value: unknown) => async (): Promise<unknown> => value

describe('experimental clients flag', () => {
  beforeEach(() => resetExperimentalClientsForTests())

  it('is off before load', () => {
    expect(isClientEnabled('copilot')).toBe(false)
    expect(enabledExperimentalClients()).toEqual([])
  })

  it('is off for a settings file without the key and an empty environment', async () => {
    await loadExperimentalClients(read(undefined), {})
    expect(isClientEnabled('copilot')).toBe(false)
  })

  it('enables exactly the clients settings names', async () => {
    await loadExperimentalClients(read(['copilot']), {})
    expect(isClientEnabled('copilot')).toBe(true)
    expect(isClientEnabled('opencode')).toBe(false)
    expect(enabledExperimentalClients()).toEqual(['copilot'])
  })

  it('enables a client named in HARNU_EXPERIMENTAL_CLIENTS with no settings key', async () => {
    await loadExperimentalClients(read(undefined), { HARNU_EXPERIMENTAL_CLIENTS: ' copilot , ' })
    expect(isClientEnabled('copilot')).toBe(true)
  })

  it('unions settings and the environment without duplicates', async () => {
    await loadExperimentalClients(read(['copilot']), {
      HARNU_EXPERIMENTAL_CLIENTS: 'copilot,codex'
    })
    expect(enabledExperimentalClients()).toEqual(['copilot', 'codex'])
  })

  it('keeps the previous state when reading settings throws', async () => {
    await loadExperimentalClients(async () => {
      throw new Error('EACCES')
    }, {})
    expect(isClientEnabled('copilot')).toBe(false)
  })

  it.each([
    ['a string', 'copilot'],
    ['a number in a list', [1]],
    ['a path', ['../x']],
    ['an upper-case id', ['Copilot']],
    ['an object', { copilot: true }]
  ])('ignores %s', (_label, value) => {
    expect(parseExperimentalClients(value)).toEqual([])
  })

  it('never enables claude as an experimental client', () => {
    expect(parseExperimentalClients(['claude', 'copilot'])).toEqual(['copilot'])
  })
})
