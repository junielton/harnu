import { describe, it, expect } from 'vitest'
import { resolve } from 'node:path'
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
