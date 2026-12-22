/**
 * T545 E7 (plan E7-3): the top-level keys of the vendor's `settings.json` schema, as the drift job
 * reads them. The fixture is the public schema, downloaded on 2026-12-21.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseAntigravitySettingsSchema } from '../src/main/providers/antigravity/contract/settings-schema'

const SCHEMA = readFileSync(join(__dirname, 'fixtures/antigravity/settings-schema-v1.json'), 'utf8')

describe('the settings schema', () => {
  it('lists its top-level properties, sorted', () => {
    const keys = parseAntigravitySettingsSchema(SCHEMA)!
    expect(keys).toHaveLength(42)
    expect(keys).toEqual([...keys].sort())
    expect(keys).toEqual(expect.arrayContaining(['agentMode', 'trustedWorkspaces']))
  })

  it.each([
    '<html><body>Not found</body></html>',
    '{}',
    '{"properties":[]}',
    '{"properties":{}}',
    'null',
    ''
  ])('is not read from %j', (text) => {
    expect(parseAntigravitySettingsSchema(text)).toBeNull()
  })
})
