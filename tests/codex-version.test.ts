import { describe, expect, it } from 'vitest'
import { codexHome, codexProbeHome } from '../src/main/providers/codex/paths'
import { parseCodexVersion, withinCodexRange } from '../src/main/providers/codex/version'
import { CODEX_TESTED_RANGE } from '../src/main/providers/codex/contract/contract'

describe('Codex CLI version strings', () => {
  it('parses the version out of `codex --version`', () => {
    expect(parseCodexVersion('codex-cli 0.180.0\n')).toBe('0.180.0')
    expect(parseCodexVersion('codex-cli 0.181.0-alpha.2')).toBe('0.181.0-alpha.2')
    expect(parseCodexVersion('nothing')).toBeNull()
  })

  it('knows the tested range, and a prerelease sorts before its release', () => {
    expect(withinCodexRange('0.180.0', CODEX_TESTED_RANGE)).toBe(true)
    expect(withinCodexRange('0.180.1', CODEX_TESTED_RANGE)).toBe(false)
    expect(withinCodexRange('0.179.9', CODEX_TESTED_RANGE)).toBe(false)
    expect(withinCodexRange('0.180.0-alpha.1', CODEX_TESTED_RANGE)).toBe(false)
  })
})

describe('Codex CLI home paths', () => {
  it('takes CODEX_HOME when it is set, else <home>/.codex', () => {
    expect(codexHome({ CODEX_HOME: '/x' }, '/h', 'darwin')).toBe('/x')
    expect(codexHome({ CODEX_HOME: '' }, '/h', 'darwin')).toBe('/h/.codex')
    expect(codexHome({}, 'C:\\U', 'win32')).toBe('C:\\U\\.codex')
  })

  it('keeps the probe home inside userData', () => {
    expect(codexProbeHome('/ud')).toEqual({
      codexHome: '/ud/codex/probe-home',
      home: '/ud/codex/probe-home/home'
    })
  })
})
