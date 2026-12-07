/**
 * T545 C2: the seam rule of ADR-0028 §1, enforced. Code outside `src/main/providers/` never imports
 * a provider directory and never compares a provider id to a literal; it reads the manifest.
 *
 * Imports: `adapter-registry.ts` is the one door to the adapters. Track B (B1) put the Claude
 * projects-root helper in `providers/claude/paths.ts` before any adapter existed, so the files that
 * import it are listed below by name. The list is a ratchet: a new importer fails, and a file that
 * stops importing must leave the list (C3, C4 and C6 move these behind the adapter).
 *
 * Literals: a comparison of a provider-named expression (`provider`, `providerId`, `x.provider`) to a
 * string literal, in either order, a literal list tested for one (`['claude'].includes(provider)`,
 * `new Set(['claude']).has(provider)`), and a `case` literal inside a `switch` on one, fail with their
 * file:line, anywhere in `src/` outside `src/main/providers/`.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import * as path from 'node:path'

const ROOT = path.resolve(__dirname, '..')
const SRC = path.join(ROOT, 'src')
const PROVIDERS = path.join(SRC, 'main/providers')

/** The door: the only file outside `providers/` that may import an adapter. */
const DOOR = 'main/adapter-registry.ts'

/** B1's importers of `providers/claude/paths.ts`, before the adapter existed. Only ever shrinks. */
const B1_PATHS_IMPORTERS = [
  'main/claude-reader.ts',
  'main/claude-watcher.ts',
  'main/companion/host.ts',
  'main/fleet-model.ts',
  'main/gc/gc-ipc.ts',
  'main/gc/gc-orphan-shell.ts',
  'main/gc/gc-orphan-transcripts.ts',
  'main/gc/gc-transcripts.ts',
  'main/orchestrator-guard.ts',
  'main/session-ops.ts',
  'main/statusline-fallback.ts',
  'main/usage-cost.ts',
  'main/your-move/ipc.ts'
]

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) return walk(p)
    return /\.(ts|vue)$/.test(p) ? [p] : []
  })
}

/** Strip block and `//` comments so prose about providers is not a finding. */
function code(src: string): string[] {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((l) => l.replace(/(^|\s)\/\/.*$/, '$1'))
}

const outside = (): string[] => walk(SRC).filter((f) => !f.startsWith(PROVIDERS + path.sep))
const rel = (f: string): string => path.relative(SRC, f).split(path.sep).join('/')

/** An import (static, dynamic or require) whose specifier passes through a `providers/` directory. */
const IMPORTS_PROVIDER =
  /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"`][^'"`]*\/providers\/[^'"`]*['"`]/

/** Only `paths` is grandfathered for the B1 list. */
const IMPORTS_CLAUDE_PATHS = /['"`][^'"`]*\/providers\/claude\/paths['"`]/

const LIT = String.raw`(?:'[^']*'|"[^"]*"|\`[^\`$]*\`)`
const PROVIDER_EXPR = String.raw`[\w$.?!\]\[)]*\bprovider(?:Id)?\b`
const OP = String.raw`(?:===|!==|==|!=)`
const COMPARES_PROVIDER_TO_LITERAL = new RegExp(
  String.raw`${PROVIDER_EXPR}\s*${OP}\s*${LIT}|${LIT}\s*${OP}\s*${PROVIDER_EXPR}`,
  'i'
)
/** A literal list tested for a provider id: `['claude'].includes(p)`, `new Set(['claude']).has(p)`. */
const LIT_LIST = String.raw`\[\s*${LIT}(?:\s*,\s*${LIT})*\s*,?\s*\]`
const TESTS_PROVIDER_MEMBERSHIP = new RegExp(
  String.raw`(?:${LIT_LIST}\s*\.\s*includes|new\s+Set\s*(?:<[^>]*>)?\s*\(\s*${LIT_LIST}\s*\)\s*\.\s*has)\s*\(\s*${PROVIDER_EXPR}\s*\)`,
  'i'
)
const SWITCH_ON_PROVIDER = new RegExp(String.raw`switch\s*\(\s*${PROVIDER_EXPR}\s*\)`, 'i')

/** Every `case '<literal>'` of a `switch` on a provider expression, as 1-based line numbers. */
function providerSwitchCases(lines: string[]): number[] {
  const hits: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!SWITCH_ON_PROVIDER.test(lines[i])) continue
    let depth = 0
    for (let j = i; j < lines.length; j++) {
      if (j > i && new RegExp(String.raw`^\s*case\s+${LIT}\s*:`).test(lines[j]) && depth === 1)
        hits.push(j + 1)
      depth += (lines[j].match(/{/g) ?? []).length - (lines[j].match(/}/g) ?? []).length
      if (j > i && depth <= 0) break
    }
  }
  return hits
}

describe('provider directories are reached only through the registry (ADR-0028 §1)', () => {
  it('no file outside providers/ imports one, except the door and the B1 paths list', () => {
    const offenders: string[] = []
    for (const f of outside()) {
      const r = rel(f)
      if (r === DOOR) continue
      code(readFileSync(f, 'utf8')).forEach((line, i) => {
        if (!IMPORTS_PROVIDER.test(line)) return
        if (B1_PATHS_IMPORTERS.includes(r) && IMPORTS_CLAUDE_PATHS.test(line)) return
        offenders.push(`${r}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(
      offenders,
      `reach the adapter through adapterFor() in adapter-registry.ts:\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it('the B1 list only shrinks: every file on it still imports providers/claude/paths', () => {
    const stale = B1_PATHS_IMPORTERS.filter(
      (r) =>
        !code(readFileSync(path.join(SRC, r), 'utf8')).some((l) => IMPORTS_CLAUDE_PATHS.test(l))
    )
    expect(stale, `remove these from B1_PATHS_IMPORTERS:\n${stale.join('\n')}`).toEqual([])
  })

  it('the import detector catches every import form', () => {
    for (const bad of [
      "import { createClaudeAdapter } from './providers/claude/adapter'",
      "import type { X } from '../providers/opencode/adapter'",
      "const m = await import('./providers/claude/adapter')",
      "const m = require('../main/providers/claude/paths')"
    ]) {
      expect(
        code(bad).some((l) => IMPORTS_PROVIDER.test(l)),
        bad
      ).toBe(true)
    }
    expect(code("// from './providers/claude/adapter'").some((l) => IMPORTS_PROVIDER.test(l))).toBe(
      false
    )
  })
})

describe('no provider id is compared to a literal outside providers/ (ADR-0028 §1)', () => {
  it('finds no comparison and no switch case on a provider id', () => {
    const offenders: string[] = []
    for (const f of outside()) {
      const lines = code(readFileSync(f, 'utf8'))
      lines.forEach((line, i) => {
        if (COMPARES_PROVIDER_TO_LITERAL.test(line) || TESTS_PROVIDER_MEMBERSHIP.test(line))
          offenders.push(`${rel(f)}:${i + 1}: ${line.trim()}`)
      })
      for (const n of providerSwitchCases(lines))
        offenders.push(`${rel(f)}:${n}: ${lines[n - 1].trim()}`)
    }
    expect(
      offenders,
      `read the capability manifest (capabilityGates) instead of the provider id:\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it('the detector catches every form of the comparison', () => {
    for (const bad of [
      "if (session.provider === 'claude') {",
      "if (provider !== 'opencode') return",
      "const isClaude = 'claude' === row.provider",
      'if (m.providerId == "copilot") x()',
      "return parsed?.provider === 'claude'",
      'if (manifest.provider === `claude`) {}'
    ]) {
      expect(COMPARES_PROVIDER_TO_LITERAL.test(bad), bad).toBe(true)
    }
    for (const bad of [
      "if (['claude'].includes(row.provider)) {",
      "if (['claude', 'opencode'].includes(providerId)) return",
      "const ok = new Set(['claude']).has(m.provider)",
      "if (new Set<ProviderId>(['claude']).has(provider)) {}"
    ]) {
      expect(TESTS_PROVIDER_MEMBERSHIP.test(bad), bad).toBe(true)
    }
    expect(
      providerSwitchCases(code("switch (session.provider) {\n  case 'claude':\n    break\n}")),
      'switch case'
    ).toEqual([2])
  })

  it('leaves alone what is not a provider-id comparison', () => {
    for (const fine of [
      "if (pane.type === 'claude') {",
      "if (kind === 'claude-new') {",
      'if (m.provider === DEFAULT_SESSION_PROVIDER) {',
      "const provider = 'claude'",
      "// if (session.provider === 'claude')"
    ]) {
      expect(
        code(fine).some((l) => COMPARES_PROVIDER_TO_LITERAL.test(l)),
        fine
      ).toBe(false)
    }
    for (const fine of [
      'ACT_WORKER_PROVIDERS.includes(m.provider)',
      "if (['claude-new', 'claude-resume'].includes(kind)) {",
      "if (hiddenChips.has('provider')) {}"
    ]) {
      expect(TESTS_PROVIDER_MEMBERSHIP.test(fine), fine).toBe(false)
    }
    expect(providerSwitchCases(code("switch (kind) {\n  case 'claude-new':\n}"))).toEqual([])
  })
})
