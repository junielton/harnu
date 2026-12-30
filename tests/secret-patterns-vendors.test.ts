/**
 * Vendor keys with a prefix and a length of their own, and the neighbours that only look like one.
 * Every value is built here at run time.
 */
import { describe, expect, it } from 'vitest'
import { maskCapture } from '../src/main/mcp/prompt-mask-core'
import { findSecret } from '../src/main/mcp/secret-patterns'
import { body, j } from './helpers/secret-fixtures'

const hex = (n: number): string => body(n, '0a9f3c7b5e1d')
const upper = (n: number): string => body(n, 'QPZRY9X8GF2T')
const mixed = (n: number): string => body(n, 'aB3dE5gH7k')

/** `[kind, prefix, the rest]`, the rest as long as the vendor documents. */
const KEYS: [string, string, string][] = [
  ['twilio-api-key', j('S', 'K'), hex(32)],
  ['shopify-token', j('shp', 'at_'), hex(32)],
  ['shopify-token', j('shp', 'ss_'), hex(32)],
  ['digitalocean-token', j('dop', '_v1_'), hex(64)],
  ['databricks-token', j('da', 'pi'), hex(32)],
  ['age-secret-key', j('AGE-SECRET-', 'KEY-1'), upper(58)],
  ['linear-key', j('lin_', 'api_'), mixed(40)],
  ['newrelic-user-key', j('NR', 'AK-'), upper(27)],
  ['grafana-service-token', j('gl', 'sa_'), j(mixed(32), '_', hex(8))],
  ['doppler-token', j('dp.', 'pt.'), mixed(43)],
  ['postman-key', j('PM', 'AK-'), j(hex(24), '-', hex(34))],
  ['rubygems-key', j('ruby', 'gems_'), hex(48)],
  ['sentry-user-token', j('snt', 'ryu_'), hex(64)],
  ['perplexity-key', j('pp', 'lx-'), mixed(48)],
  ['shippo-token', j('shippo_', 'live_'), hex(40)],
  ['heroku-key', j('HRKU-', 'AA'), mixed(58)],
  ['gitlab-other-token', j('gl', 'dt-'), mixed(20)],
  ['gitlab-other-token', j('gl', 'rt-'), mixed(20)]
]

describe('a vendor key with a fixed prefix and length', () => {
  it.each(KEYS)('%s is refused and hidden', (kind, prefix, rest) => {
    const key = prefix + rest
    for (const line of [key, `the key is ${key}.`, `"${key}"`, `VALUE=${key}`]) {
      expect(findSecret(line)).toBe(kind)
      expect(maskCapture(line)).not.toContain(rest)
    }
  })

  it.each(KEYS)('%s: one character short or one too many is not it', (kind, prefix, rest) => {
    expect(findSecret(prefix + rest.slice(1))).not.toBe(kind)
    expect(findSecret(prefix + rest + 'a')).not.toBe(kind)
  })

  it.each([
    hex(34),
    `commit ${hex(40)}`,
    `${j('S', 'KU')}-${hex(32)}`,
    `${j('S', 'K')}${hex(40)}`,
    `${j('S', 'K')}${hex(32).toUpperCase()}`,
    `task_${j('S', 'K')}${hex(32)}`,
    `the ${j('da', 'pi')} folder`,
    `${j('lin_', 'api_')}client.ts`
  ])('a neighbour stays: %j', (line) => {
    expect(findSecret(line)).toBeNull()
    expect(maskCapture(line)).toBe(line)
  })
})
