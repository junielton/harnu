/**
 * T545 E7: Antigravity's launch options as data. Every flag a row names is declared, every reserved
 * flag is one `agy` really has, every string exists in both locales, and the posture row offers what
 * `launch-args.ts` can build.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import { catalogRows } from '../src/shared/client-settings'
import { ANTIGRAVITY_CLIENT_STATICS } from '../src/main/providers/antigravity/adapter'
import { ANTIGRAVITY_DECLARED_FLAGS } from '../src/main/providers/antigravity/contract/contract'
import { parseAntigravityHelp } from '../src/main/providers/antigravity/contract/surface'
import {
  ANTIGRAVITY_LAUNCH_CATALOG,
  ANTIGRAVITY_VALUE_SHORT_FLAGS
} from '../src/main/providers/antigravity/launch-catalog'
import { ANTIGRAVITY_POSTURES } from '../src/main/providers/antigravity/launch-args'

const rows = catalogRows(ANTIGRAVITY_LAUNCH_CATALOG)
const help = (version: string): string[] =>
  parseAntigravityHelp(
    readFileSync(join(__dirname, 'fixtures/antigravity', version, 'help.txt'), 'utf8')
  ).options

function lookup(messages: unknown, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], messages)
}

describe("Antigravity's launch catalog", () => {
  it('has the rows of the plan, in order, and no endpoint registry', () => {
    expect(
      ANTIGRAVITY_LAUNCH_CATALOG.sections.map((s) => [s.eyebrow, s.rows.map((r) => r.key)])
    ).toEqual([
      ['model', ['model', 'effort', 'posture']],
      ['context', ['addDirs', 'agent']],
      ['tools', ['sandbox']],
      ['advanced', ['extraArgs']]
    ])
    expect(ANTIGRAVITY_LAUNCH_CATALOG.endpoints).toBe(false)
    expect(ANTIGRAVITY_LAUNCH_CATALOG.eyebrowPrefix).toBe('clientLaunch.sections')
  })

  it('names only declared flags', () => {
    const declared = new Set(ANTIGRAVITY_DECLARED_FLAGS.map((f) => f.flag))
    const flagged = rows.filter((r) => r.flag)
    expect(flagged.map((r) => r.flag)).toEqual(['--add-dir', '--agent', '--sandbox'])
    for (const r of flagged) expect(declared).toContain(r.flag)
  })

  it('reserves only flags `agy` lists (1.5.30 or 1.6.1), or the unlisted --version and --help', () => {
    const listed = new Set([...help('1.5.30'), ...help('1.6.1'), '--version', '--help', '-h'])
    const reserved = ANTIGRAVITY_LAUNCH_CATALOG.reservedFlags
    expect(reserved.filter((f) => !listed.has(f))).toEqual([])
    expect(new Set(reserved).size).toBe(reserved.length)
  })

  it('reserves every flag Harnu sets and every mode that is not an interactive session', () => {
    expect(ANTIGRAVITY_LAUNCH_CATALOG.reservedFlags).toEqual([
      '--conversation',
      '-r',
      '--resume',
      '-c',
      '--continue',
      '--prompt-interactive',
      '-i',
      '--settings',
      '--server',
      '--no-server',
      '-p',
      '--print',
      '--prompt',
      '--print-timeout',
      '--output-format',
      '--input-format',
      '--json-schema',
      '--hub',
      '--hub-port',
      '--remote-agent',
      '--remote-control',
      '--version',
      '--help',
      '-h'
    ])
    expect(ANTIGRAVITY_VALUE_SHORT_FLAGS).toEqual(['-i', '-r'])
  })

  it('has every label and hint in both locales', () => {
    const keys = [
      ...rows.flatMap((r) => [r.labelKey, r.hintKey]),
      ...rows.flatMap((r) => r.options?.map((o) => o.labelKey) ?? []),
      ...ANTIGRAVITY_LAUNCH_CATALOG.sections.map((s) => `clientLaunch.sections.${s.eyebrow}`)
    ].filter((k): k is string => k !== undefined)
    for (const key of keys) {
      expect(typeof lookup(en, key), `en ${key}`).toBe('string')
      expect(typeof lookup(ptBR, key), `pt-BR ${key}`).toBe('string')
    }
  })

  it('offers exactly the postures the launch args can build, bypass marked dangerous', () => {
    const posture = rows.find((r) => r.normalized === 'posture')!
    expect(posture.options!.map((o) => o.value)).toEqual([...ANTIGRAVITY_POSTURES])
    for (const o of posture.options!) expect(o.posture).toBe(o.value)
    expect(posture.options!.filter((o) => o.danger).map((o) => o.value)).toEqual(['bypass'])
  })

  it('is what the client statics declare', () => {
    expect(ANTIGRAVITY_CLIENT_STATICS.settings?.launch).toBe(ANTIGRAVITY_LAUNCH_CATALOG)
  })
})
