/**
 * BUG-1 (spec 2026-12-04-macos-test-suite S-3, AC-7/AC-8) — the ask-mode gate judges a folder on
 * its real path. `knownRoots` and `denyFolders` are real paths (projects.json stores them
 * resolved); the folder a call names is whatever spelling the agent sent. The shell resolves it
 * with `realPathLookup` and hands the lookup to `planToolCall`, which stays pure.
 *
 * Every case uses a REAL symlink on disk, so Linux CI pins the behavior too (on macOS the temp dir
 * itself sits behind `/var -> /private/var`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import * as os from 'node:os'
import { join } from 'node:path'
import { planToolCall } from '../src/main/mcp/plan-tool-call'
import { realPathLookup } from '../src/main/mcp/real-paths'
import type { Policy } from '../src/main/mcp/permission-core'
import { mkRealTmp } from './helpers/tmp'

let root = ''
/** A known folder, by its real path. */
let known = ''
/** A folder outside every known root. */
let outside = ''
/** `<root>/known-link` -> `known`. */
let linkToKnown = ''
/** `<known>/escape-link` -> `outside`: lexically inside a known root, really outside it. */
let linkOut = ''

beforeAll(() => {
  root = mkRealTmp('harnu-symgate-')
  known = join(root, 'known')
  outside = join(root, 'outside')
  mkdirSync(known)
  mkdirSync(outside)
  linkToKnown = join(root, 'known-link')
  symlinkSync(known, linkToKnown)
  linkOut = join(known, 'escape-link')
  symlinkSync(outside, linkOut)
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

const askPolicy = (over: Partial<Policy> = {}): Policy => ({
  serverEnabled: true,
  ask: true,
  allowFolders: [known],
  knownRoots: [known],
  denyFolders: [],
  ...over
})

/** Plan the mutation `spawn_terminal` on `folder`, resolved the way the shell does. */
async function plan(
  folder: string,
  policy: Policy = askPolicy()
): Promise<{
  verdict: string
  result: string
}> {
  const realFolder = await realPathLookup([folder], os.homedir())
  const p = planToolCall({
    tool: 'spawn_terminal',
    input: { worktreePath: folder },
    policy,
    now: 1,
    homeDir: os.homedir(),
    realFolder
  })
  return { verdict: p.verdict, result: p.auditRecord.result }
}

describe('ask mode: a folder is judged where it really lives', () => {
  it('link spelling is within roots', async () => {
    const p = await plan(linkToKnown)
    expect(p.verdict).toBe('confirm')
    expect(p.result).not.toContain('PATH_ESCAPE')
  })

  it('link outside roots escapes', async () => {
    // Lexically under a known root, so a lexical check let it through; its real path is outside.
    const p = await plan(linkOut)
    expect(p.verdict).toBe('deny')
    expect(p.result).toContain('PATH_ESCAPE')
  })

  it('the real spelling of a known folder is still within roots, and an unrelated one escapes', async () => {
    expect((await plan(known)).verdict).toBe('confirm')
    expect((await plan(outside)).result).toContain('PATH_ESCAPE')
  })

  it('a folder that does not exist keeps its spelling, so an unknown one is refused as before', async () => {
    expect((await plan(join(outside, 'gone'))).result).toContain('PATH_ESCAPE')
    expect((await plan(join(known, 'not-yet'))).verdict).toBe('confirm')
  })

  it('a block on the real path covers the link spelling too', async () => {
    const p = await plan(linkToKnown, askPolicy({ ask: false, denyFolders: [known] }))
    expect(p.verdict).toBe('deny')
    expect(p.result).toContain('FOLDER_NOT_ALLOWED')
  })

  it('the audit keeps the spelling the agent sent', async () => {
    const realFolder = await realPathLookup([linkToKnown], os.homedir())
    const p = planToolCall({
      tool: 'spawn_terminal',
      input: { worktreePath: linkToKnown },
      policy: askPolicy(),
      now: 1,
      homeDir: os.homedir(),
      realFolder
    })
    expect(p.auditRecord.folder).toBe(linkToKnown)
  })
})
