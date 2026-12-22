/**
 * T545 E7: what Antigravity's config tab may edit (plan E7-2), and that a save leaves every other
 * byte of `settings.json` as it was. Temp copies of a fixture only, never the real home.
 */
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import { patchClientConfig } from '../src/main/client-config-writer'
import { antigravityConfigDescriptor } from '../src/main/providers/antigravity/config-descriptor'
import { ANTIGRAVITY_CLIENT_STATICS } from '../src/main/providers/antigravity/adapter'
import { realTmpdir } from './helpers/tmp'

// `USERPROFILE` too: on Windows `HOME` is not read, and the real profile would be resolved.
const d = antigravityConfigDescriptor({ HOME: '/h', USERPROFILE: '/h' }, '/h')
// A Windows checkout may hand the fixture over with CRLF; the edits below are written with LF.
const FIXTURE = readFileSync(
  join(__dirname, 'fixtures/antigravity/settings.sample.json'),
  'utf8'
).replace(/\r\n/g, '\n')
const EDITABLE = [
  'model',
  'agentMode',
  'toolPermission',
  'allowNonWorkspaceAccess',
  'enableTerminalSandbox',
  'notifications',
  'showThinking',
  'verbosity',
  'colorScheme',
  'editorMode',
  'historySize'
]

function copy(): string {
  const file = join(mkdtempSync(join(realTmpdir(), 'harnu-agy-config-')), 'settings.json')
  writeFileSync(file, FIXTURE)
  return file
}

function lookup(messages: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], messages)
}

describe("Antigravity's config descriptor", () => {
  it('names the settings file under $HOME', () => {
    expect(d.files).toEqual([
      {
        id: 'settings',
        path: join('/h', '.gemini', 'antigravity-cli', 'settings.json'),
        format: 'json'
      }
    ])
  })

  it('may write the eleven keys of E7-2, never permissions or trustedWorkspaces', () => {
    expect(d.writable).toEqual(EDITABLE)
    expect(d.known.map((k) => k.path)).toEqual(EDITABLE)
    expect(d.ownedKeys).toEqual([])
  })

  it('puts every key in a declared group', () => {
    expect(d.groups).toEqual(['general', 'permissions', 'interface'])
    for (const k of d.known) expect(d.groups).toContain(k.group)
  })

  it('has the values agy 1.6.1 accepts, with the dangerous one marked', () => {
    const options = (path: string) => d.known.find((k) => k.path === path)!.options
    expect(options('agentMode')!.map((o) => o.value)).toEqual(['', 'accept-edits', 'auto', 'plan'])
    expect(
      options('toolPermission')!
        .filter((o) => o.danger)
        .map((o) => o.value)
    ).toEqual(['always-proceed'])
    expect(options('colorScheme')).toHaveLength(9)
    expect(d.known.find((k) => k.path === 'historySize')).toMatchObject({ type: 'number', min: -1 })
  })

  it('has every label, description and option label in both locales', () => {
    const keys = d.known.flatMap((k) => [
      k.labelKey,
      k.descKey,
      ...(k.options?.map((o) => o.labelKey) ?? []).filter((x): x is string => x !== undefined),
      `claudeConfig.groups.${k.group}`
    ])
    for (const key of keys) {
      expect(typeof lookup(en, key), `en ${key}`).toBe('string')
      expect(typeof lookup(ptBR, key), `pt-BR ${key}`).toBe('string')
    }
  })

  it('is what the client statics declare', () => {
    expect(ANTIGRAVITY_CLIENT_STATICS.settings?.config?.writable).toEqual(EDITABLE)
  })
})

describe('a save from the tab (byte for byte)', () => {
  it('adds only the edited key: a custom color scheme and every other byte stay', async () => {
    const file = copy()
    const r = await patchClientConfig(file, d.writable, { set: { verbosity: 'low' } })
    expect(r.ok).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(
      FIXTURE.replace('"someFutureKey": 1\n', '"someFutureKey": 1,\n  "verbosity": "low"\n')
    )
  })

  it.each(['permissions', 'trustedWorkspaces'])('refuses to write %s', async (key) => {
    const file = copy()
    const r = await patchClientConfig(file, d.writable, { set: { [key]: [] } })
    expect(r.ok).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe(FIXTURE)
  })

  it('writes the default agent mode as the empty string', async () => {
    const file = copy()
    writeFileSync(file, FIXTURE.replace('"agentMode": ""', '"agentMode": "plan"'))
    const r = await patchClientConfig(file, d.writable, { set: { agentMode: '' } })
    expect(r.ok).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(FIXTURE)
  })
})
