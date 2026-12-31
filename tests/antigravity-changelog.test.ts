/**
 * T545 E6: which release notes the drift report quotes. The fixture is the 1.6.1 to 1.5.30 sections
 * of `agy changelog` on 1.6.1, captured signed out under a scratch HOME.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { changelogSince } from '../src/main/providers/antigravity/contract/changelog'

const FIXTURE = readFileSync(
  join(__dirname, 'fixtures/antigravity/changelog-1.6.1-excerpt.txt'),
  'utf8'
)

describe('changelogSince', () => {
  it('keeps the newer versions, newest first, with only the bullets that name a term', () => {
    const since = changelogSince(FIXTURE, '1.5.30', ['hook'])
    expect(since.map((s) => s.version)).toEqual(['1.6.1', '1.6.0', '1.5.32', '1.5.31'])
    for (const section of since) {
      expect(section.lines.length, section.version).toBeGreaterThan(0)
      for (const line of section.lines) expect(line.toLowerCase()).toContain('hook')
    }
    expect(since[0].lines.some((l) => l.includes('Agent Plugins 1.1.0'))).toBe(true)
    expect(since[0].lines[0].startsWith('· ')).toBe(false)
  })

  it('matches a term in any case', () => {
    expect(changelogSince('2.0.0:\n· A new HOOK.\n', '1.0.0', ['Hook'])).toEqual([
      { version: '2.0.0', lines: ['A new HOOK.'] }
    ])
  })

  it('leaves out a version with no matching bullet', () => {
    const text = '2.1.0:\n· Nothing of note.\n\n2.0.0:\n· A hook.\n'
    expect(changelogSince(text, '1.0.0', ['hook']).map((s) => s.version)).toEqual(['2.0.0'])
  })

  it('is empty at the newest version, and for no changelog', () => {
    expect(changelogSince(FIXTURE, '1.6.1', ['hook'])).toEqual([])
    expect(changelogSince('', '1.5.30', ['hook'])).toEqual([])
    expect(changelogSince('agy changelog failed: exit 2\n', '1.5.30', ['hook'])).toEqual([])
  })
})
