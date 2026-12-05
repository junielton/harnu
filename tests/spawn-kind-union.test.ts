import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

/**
 * T545 B3: the spawn kind (what a PTY is started as) is one union. This test pins its members as
 * every process sees them, through the TypeScript checker, so a refactor that moves the
 * declaration cannot change what main, preload or the renderer accepts. It resolves each alias
 * to its string-literal members; a type that widens to `string` or loses a member fails here.
 */

const ROOT = resolve(__dirname, '..')

const FILES = {
  pty: 'src/main/pty.ts',
  fleetPolicy: 'src/main/fleet-policy.ts',
  orchestratorGuard: 'src/main/orchestrator-guard.ts',
  preload: 'src/preload/index.ts',
  spawnSpec: 'src/renderer/src/components/spawn-spec.ts',
  paneRegistry: 'src/renderer/src/lib/pane-registry.ts',
  shared: 'src/shared/spawn-kind.ts'
} as const

const EXPECTED = ['claude-fork', 'claude-new', 'claude-resume', 'shell']

function buildProgram(): ts.Program {
  const exists = (p: string): boolean => ts.sys.fileExists(resolve(ROOT, p))
  const roots = Object.values(FILES)
    .filter(exists)
    .map((p) => resolve(ROOT, p))
  // `noResolve` keeps the program to these files (no electron, no node-pty graph); an import
  // between them still resolves because every target is a root.
  return ts.createProgram(roots, {
    noResolve: true,
    noEmit: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
    types: []
  })
}

const program = buildProgram()
const checker = program.getTypeChecker()

function sourceOf(rel: string): ts.SourceFile {
  const sf = program.getSourceFile(resolve(ROOT, rel))
  if (!sf) throw new Error(`not in program: ${rel}`)
  return sf
}

function members(type: ts.Type): string[] {
  const parts = type.isUnion() ? type.types : [type]
  return parts
    .map((t) => {
      if (!t.isStringLiteral()) throw new Error(`not a string literal: ${checker.typeToString(t)}`)
      return t.value
    })
    .sort()
}

/** Members of a top-level `type <name> = …` in `rel` (exported or not). */
function aliasMembers(rel: string, name: string): string[] {
  const sf = sourceOf(rel)
  const decl = sf.statements.find(
    (s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === name
  )
  if (!decl) throw new Error(`type ${name} not found in ${rel}`)
  return members(checker.getTypeAtLocation(decl.name))
}

/** Members of the `kind` property of `shouldArmAtSpawn`'s input. */
function shouldArmKindMembers(): string[] {
  const sf = sourceOf(FILES.orchestratorGuard)
  const fn = sf.statements.find(
    (s): s is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(s) && s.name?.text === 'shouldArmAtSpawn'
  )
  if (!fn) throw new Error('shouldArmAtSpawn not found')
  const param = fn.parameters[0]!
  const inputType = checker.getTypeAtLocation(param)
  const kind = inputType.getProperty('kind')
  if (!kind) throw new Error('shouldArmAtSpawn input has no kind')
  return members(checker.getTypeOfSymbolAtLocation(kind, param))
}

describe('spawn kind union (T545 B3)', () => {
  it('main pty.ts PtyKind', () => {
    expect(aliasMembers(FILES.pty, 'PtyKind')).toEqual(EXPECTED)
  })
  it('main fleet-policy.ts FleetKind', () => {
    expect(aliasMembers(FILES.fleetPolicy, 'FleetKind')).toEqual(EXPECTED)
  })
  it('main orchestrator-guard.ts shouldArmAtSpawn input kind', () => {
    expect(shouldArmKindMembers()).toEqual(EXPECTED)
  })
  it('preload PtyKind', () => {
    expect(aliasMembers(FILES.preload, 'PtyKind')).toEqual(EXPECTED)
  })
  it('renderer spawn-spec.ts SpawnKind', () => {
    expect(aliasMembers(FILES.spawnSpec, 'SpawnKind')).toEqual(EXPECTED)
  })
  it('renderer pane-registry.ts HelperPtyKind', () => {
    expect(aliasMembers(FILES.paneRegistry, 'HelperPtyKind')).toEqual(EXPECTED)
  })
})

/** Every `.ts` / `.vue` file under `src/`. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(ts|vue)$/.test(name) ? [full] : []
  })
}

describe('spawn kind is declared once (T545 B3)', () => {
  it('no file under src/ but src/shared/spawn-kind.ts spells the union out', () => {
    // Any member list of these four literals, in any order, joined by `|`.
    const literal = `'(?:shell|claude-new|claude-resume|claude-fork)'`
    const union = new RegExp(`${literal}(?:\\s*\\|\\s*${literal}){3}`)
    const hits = sourceFiles(resolve(ROOT, 'src'))
      .filter((f) => union.test(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f).split('\\').join('/'))
    expect(hits).toEqual([FILES.shared])
  })
})
