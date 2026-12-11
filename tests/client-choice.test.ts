/**
 * T545 D4 (spec §5.14, D-8): which client the New session dialog preselects, how a choice is
 * remembered per folder, and what a client's chip says it lacks.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { ALL_OFF_MANIFEST, capabilityGates } from '../src/shared/capability-gates'
import { COPILOT_MANIFEST_DEFAULTS } from '../src/main/providers/copilot/adapter'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'
import {
  CLIENT_FEATURES,
  LAST_CLIENT_KEY,
  clientLaunchFields,
  isPickableClient,
  missingFeatures,
  preselectClient,
  readLastClients,
  rememberClient
} from '../src/renderer/src/lib/client-choice'

const t = (key: string): string => key.split('.').pop()!

function memoryStorage(): Storage {
  const m = new Map<string, string>()
  return {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v))
  }
}

describe('isPickableClient', () => {
  it('takes another client only once its check says installed', () => {
    expect(isPickableClient({ provider: 'copilot', installed: true })).toBe(true)
    expect(isPickableClient({ provider: 'copilot', installed: null })).toBe(false)
    expect(isPickableClient({ provider: 'copilot', installed: false })).toBe(false)
  })

  it('takes the default client before its manifest loads, never once it says not installed', () => {
    expect(isPickableClient({ provider: 'claude', installed: null })).toBe(true)
    expect(isPickableClient({ provider: 'claude', installed: true })).toBe(true)
    expect(isPickableClient({ provider: 'claude', installed: false })).toBe(false)
  })
})

describe('preselectClient', () => {
  const enabled = ['claude', 'copilot']

  it('takes the folder last-used client first', () => {
    expect(preselectClient('/r', enabled, { '/r': 'copilot' }, 'claude')).toBe('copilot')
  })

  it('then the folder default, then Claude', () => {
    expect(preselectClient('/r', enabled, {}, 'copilot')).toBe('copilot')
    expect(preselectClient('/r', enabled, {})).toBe('claude')
    expect(preselectClient('/r', enabled, { '/other': 'copilot' })).toBe('claude')
  })

  it('never picks the default client when it cannot run: the first pickable one instead', () => {
    expect(preselectClient('/r', ['copilot'], {})).toBe('copilot')
  })

  it('skips a last-used client that is now off, falling back to the folder default', () => {
    expect(preselectClient('/r', ['claude'], { '/r': 'copilot' }, 'copilot')).toBe('claude')
    expect(preselectClient('/r', ['claude', 'other'], { '/r': 'copilot' }, 'other')).toBe('other')
  })

  it('never answers an unknown or disabled folder default', () => {
    expect(preselectClient('/r', ['claude'], {}, 'nope')).toBe('claude')
  })
})

describe('rememberClient', () => {
  let storage: Storage
  beforeEach(() => {
    storage = memoryStorage()
  })

  it('keeps one client per folder under om2tab.lastClient', () => {
    rememberClient('/a', 'copilot', storage)
    rememberClient('/b', 'claude', storage)
    expect(LAST_CLIENT_KEY).toBe('om2tab.lastClient')
    expect(readLastClients(storage)).toEqual({ '/a': 'copilot', '/b': 'claude' })
  })

  it('reads a corrupt or foreign value as nothing remembered', () => {
    storage.setItem(LAST_CLIENT_KEY, '{ nope')
    expect(readLastClients(storage)).toEqual({})
    storage.setItem(LAST_CLIENT_KEY, JSON.stringify({ '/a': 7, '/b': 'copilot', '/c': 'Bad Id' }))
    expect(readLastClients(storage)).toEqual({ '/b': 'copilot' })
  })
})

describe('missingFeatures', () => {
  it("lists what Copilot lacks, fork and usage included, in the matrix's order", () => {
    const gates = capabilityGates({ ...COPILOT_MANIFEST_DEFAULTS, cliVersion: '1.0.124' })
    const list = missingFeatures(gates, t)
    expect(list).toContain('fork')
    expect(list).toContain('usagePanels')
    const order = CLIENT_FEATURES.filter((k) => list.includes(k))
    expect(list).toEqual(order)
  })

  it('is empty for Claude', () => {
    const gates = capabilityGates({ ...CLAUDE_MANIFEST_DEFAULTS, cliVersion: '2.1.300' })
    expect(missingFeatures(gates, t)).toEqual([])
  })

  it('names every feature for an all-off manifest', () => {
    expect(missingFeatures(capabilityGates(ALL_OFF_MANIFEST), t)).toHaveLength(
      CLIENT_FEATURES.length
    )
  })
})

describe('clientLaunchFields', () => {
  it("offers Copilot's model as free text, effort, and only its postures", () => {
    const gates = capabilityGates({ ...COPILOT_MANIFEST_DEFAULTS, cliVersion: '1.0.124' })
    expect(clientLaunchFields(gates)).toEqual({
      model: 'free-text',
      effort: true,
      postures: ['ask', 'plan', 'bypass']
    })
  })
})
