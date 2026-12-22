/**
 * T545 E6 (design.md "Untested version line"): a session of an experimental client running a version
 * Harnu was not tested against says so. Never for the default client.
 */
import { describe, expect, it, vi } from 'vitest'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import { sessionLimits, untestedVersionLine } from '../src/renderer/src/lib/session-limits'
import { capabilityGates } from '../src/shared/capability-gates'
import type { ClientInfo } from '../src/shared/agent-adapter'
import { ANTIGRAVITY_MANIFEST_DEFAULTS } from '../src/main/providers/antigravity/adapter'

vi.mock('electron', () => ({ app: { getPath: () => '' } }))

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
const t = (key: string, p?: Record<string, unknown>): string => i18n.global.t(key, p ?? {})

type Info = Pick<ClientInfo, 'displayName' | 'cliVersion' | 'manifest' | 'experimental'>

const info = (over: Partial<Info> = {}, within = false): Info => ({
  displayName: 'Antigravity CLI',
  experimental: true,
  cliVersion: '1.6.1',
  manifest: {
    ...structuredClone(ANTIGRAVITY_MANIFEST_DEFAULTS),
    cliVersion: '1.6.1',
    withinTestedRange: within
  },
  ...over
})

describe('untestedVersionLine', () => {
  it('names the installed version and the tested one', () => {
    expect(untestedVersionLine(info(), t)).toBe('Antigravity CLI 1.6.1, tested up to 1.5.30')
  })

  it.each([
    ['inside the range', info({}, true)],
    ['no version read', info({ cliVersion: null })],
    ['not probed yet', info({ manifest: null })],
    ['the default client', info({ experimental: false })],
    ['no client', undefined]
  ])('says nothing: %s', (_name, value) => {
    expect(untestedVersionLine(value, t)).toBeNull()
  })
})

// T545 E8: an Antigravity row's preview no longer says "no environment doc" while Harnu's hook group
// is installed. The adapter declares `none` while it is not.
describe('the environment doc in the limits line (Antigravity)', () => {
  const limits = (over: Partial<typeof ANTIGRAVITY_MANIFEST_DEFAULTS> = {}): string[] =>
    sessionLimits(
      capabilityGates({
        ...structuredClone(ANTIGRAVITY_MANIFEST_DEFAULTS),
        cliVersion: '1.5.30',
        ...over
      }),
      t,
      'antigravity'
    )

  it('is not named with the group installed', () => {
    expect(limits()).not.toContain('no environment doc')
  })

  it('is named while the group is not', () => {
    expect(limits({ instructionInjection: 'none' })).toContain('no environment doc')
  })
})
