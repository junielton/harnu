import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * Memory U3 S-3 — the runner's one door to the app, held by two checks on its source: `seam.ts`
 * pins the type of everything it lets in (AC-35), and no other file of the runner imports a value
 * from outside the runner and the memory modules (AC-36).
 */

const MAIN = path.join(__dirname, '../../src/main')
const RUNNER = path.join(MAIN, 'memory-runner')

const sources = (): { file: string; source: string }[] =>
  readdirSync(RUNNER, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => ({ file, source: readFileSync(path.join(RUNNER, file), 'utf8') }))

interface Import {
  from: string
  /** The values it brings in; `['*']` when it brings a whole module. */
  values: string[]
}

const parse = (file: string, source: string): ts.SourceFile =>
  ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)

/** Every way a file can reach another module. A type-only import brings no value. */
function importsOf(file: string, source: string): Import[] {
  const out: Import[] = []
  const add = (specifier: ts.Node | undefined, values: string[]): void => {
    if (specifier && ts.isStringLiteralLike(specifier)) out.push({ from: specifier.text, values })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      const named = clause?.namedBindings
      let values: string[] = []
      if (!clause) values = ['*']
      else if (!clause.isTypeOnly) {
        if (clause.name) values.push(clause.name.text)
        if (named && ts.isNamespaceImport(named)) values.push('*')
        if (named && ts.isNamedImports(named)) {
          values.push(...named.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text))
        }
      }
      add(node.moduleSpecifier, values)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const clause = node.exportClause
      let values: string[] = []
      if (!node.isTypeOnly) {
        values =
          clause && ts.isNamedExports(clause)
            ? clause.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text)
            : ['*']
      }
      add(node.moduleSpecifier, values)
    } else if (ts.isImportEqualsDeclaration(node)) {
      const ref = node.moduleReference
      if (ts.isExternalModuleReference(ref)) add(ref.expression, node.isTypeOnly ? [] : ['*'])
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression
      const loads =
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === 'require')
      if (loads) add(node.arguments[0], ['*'])
    }
    ts.forEachChild(node, visit)
  }
  visit(parse(file, source))
  return out
}

/** A project module's path under `src/main/`, or null for a built-in or a package. */
function target(file: string, from: string): string | null {
  if (!from.startsWith('.')) return null
  return path.relative(MAIN, path.resolve(RUNNER, path.dirname(file), from)).replace(/\\/g, '/')
}

const INSIDE = /^(memory-runner\/|memory-[^/]*$|mcp\/memory-[^/]*$)/
const NEVER = /(^|\/)(automations(\/|$)|scheduler-[^/]*$)|^mcp\/(scope|server)(\.[jt]s)?$/

/** What the ratchet refuses in one file of the runner. */
function violations(file: string, source: string): string[] {
  return importsOf(file, source).flatMap(({ from, values }) => {
    const to = target(file, from)
    if (to === null) return []
    if (NEVER.test(to)) return [`${file}: never from ${from}`]
    if (file !== 'seam.ts' && !INSIDE.test(to) && values.length > 0) {
      return [`${file}: only seam.ts may import a value from ${from}`]
    }
    return []
  })
}

const IDENTITY =
  '(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false'

/** The values the adapter lets in from outside that have no exact-type assertion. */
function unpinned(source: string): string[] {
  const tree = parse('seam.ts', source)
  const written = new Set<string>()
  let identity = false
  for (const node of tree.statements) {
    if (!ts.isTypeAliasDeclaration(node)) continue
    const body = node.type.getText(tree).replace(/\s+/g, ' ')
    if (node.name.text === 'Exact') identity = body === IDENTITY
    else if (!body.includes('typeof')) written.add(node.name.text)
  }
  const pinned = new Set<string>()
  for (const node of tree.statements) {
    if (!ts.isVariableStatement(node)) continue
    for (const d of node.declarationList.declarations) {
      const type = d.type?.getText(tree).replace(/\s+/g, ' ')
      const m = /^Exact< ?typeof (\w+), (\w+),? ?>$/.exec(type ?? '')
      if (m && written.has(m[2]) && d.initializer?.kind === ts.SyntaxKind.TrueKeyword) {
        pinned.add(m[1])
      }
    }
  }
  return importsOf('seam.ts', source)
    .filter(({ from }) => {
      const to = target('seam.ts', from)
      return to !== null && !INSIDE.test(to)
    })
    .flatMap(({ values }) => values)
    .filter((name) => !identity || !pinned.has(name))
}

const seam = (): string => readFileSync(path.join(RUNNER, 'seam.ts'), 'utf8')

describe('every adapter import has an exact-type assertion', () => {
  it('lets in what the runner needs, and nothing unpinned', () => {
    const lets = importsOf('seam.ts', seam()).flatMap((i) => i.values)
    expect(lets).toEqual(
      expect.arrayContaining([
        'getFleetFolders',
        'getTaskState',
        'headlessArgv',
        'headlessFlag',
        'isChainParticipant',
        'isNoiseEntry',
        'resolveClaudePath',
        'resolveFolderRouting',
        'sanitizeSpawnEnv',
        'spawnChild'
      ])
    )
    expect(unpinned(seam())).toEqual([])
  })

  it('catches an import with no assertion, and a check weaker than identity', () => {
    const planted = `${seam()}\nimport { pickPageName } from '../roadmap-core'\n`
    expect(unpinned(planted)).toEqual(['pickPageName'])
    const weaker = seam().replace(
      /type Exact<A, B> =[\s\S]*?\? true : false/,
      'type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false'
    )
    expect(weaker).not.toBe(seam())
    expect(unpinned(weaker).length).toBeGreaterThanOrEqual(10)
  })
})

describe('the import ratchet catches a planted fault', () => {
  it('holds for every file of the runner', () => {
    const files = sources()
    expect(files.map((f) => f.file)).toContain('stage.ts')
    expect(files.flatMap((f) => violations(f.file, f.source))).toEqual([])
  })

  it.each([
    "import { getTaskState } from '../detect/task-state-hub'",
    "import pty from '../pty'",
    "import * as fleet from '../fleet-model'",
    "import '../hook-bridge'",
    "import { type A, b } from '../user-projects'",
    "export { spawnChild } from '../spawn-runner'",
    "export * from '../spawn-runner'",
    "const hub = await import('../detect/task-state-hub')",
    "const hub = require('../detect/task-state-hub')",
    "import hub = require('../detect/task-state-hub')"
  ])('refuses outside seam.ts: %s', (line) => {
    expect(violations('runtime.ts', line)).toHaveLength(1)
    expect(violations('seam.ts', line)).toEqual([])
  })

  it.each([
    "import { x } from '../automations/store'",
    "import type { X } from '../automations/types'",
    "import { x } from '../scheduler-core'",
    "import { x } from '../mcp/scope'",
    "import { x } from '../mcp/server'",
    "import { x } from '../mcp/scope.js'",
    "import { x } from '../mcp/server.js'"
  ])('refuses in every file, seam.ts included: %s', (line) => {
    for (const file of ['seam.ts', 'runtime.ts']) {
      expect(violations(file, line)).toHaveLength(1)
    }
  })

  it.each([
    "import path from 'node:path'",
    "import { app } from 'electron'",
    "import { bodyHash } from './core'",
    "import { lintSecrets } from '../mcp/memory-core'",
    "import { x } from '../memory-digest'",
    "import type { TranscriptEntry } from '../transcript-truth'",
    "import { type FolderEntry } from '../folder-model'"
  ])('allows: %s', (line) => {
    expect(violations('runtime.ts', line)).toEqual([])
  })
})
