/**
 * T545 E4, plan D-1: Harnu's own `harnu` group in Antigravity's global `hooks.json`.
 *
 * The file is the operator's (another tool already keeps its own group there on the maintainer's
 * machine), so Harnu edits only the span of its `harnu` key through `jsonc-parser`: every other
 * byte (comments, CRLF, trailing commas, other groups) stays as it was, no `.backup` is left beside
 * it, an unparseable file is never touched, and a group the operator switched off stays off.
 *
 * Temp directories only: nothing here resolves the real home.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { parse } from 'jsonc-parser'
import { realTmpdir } from './helpers/tmp'
import {
  HARNU_HOOK_GROUP,
  checkHarnuGroup,
  ensureHarnuGroup,
  harnuHookGroup,
  removeHarnuGroup
} from '../src/main/providers/antigravity/hook-file'
import {
  ANTIGRAVITY_HOOK_EVENTS,
  HOOK_GROUP_TIMEOUT_S
} from '../src/main/providers/antigravity/hook-script'

let dir: string
let file: string
const SCRIPT = '/Users/someone/Library/Application Support/Harnu/antigravity/harnu-hook.sh'

beforeEach(() => {
  dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-hookfile-'))
  file = join(dir, 'config', 'hooks.json')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function write(text: string): void {
  execFileSync('mkdir', ['-p', join(dir, 'config')])
  writeFileSync(file, text)
}

const OTHER =
  '{\r\n' +
  '  // another tool keeps its own env-gated group here\r\n' +
  '  "other-tool": {\r\n' +
  '    "PreToolUse": [{ "matcher": "*", "hooks": [{ "command": "other-hook" }] }],\r\n' +
  '  },\r\n' +
  '}\r\n'

describe('harnuHookGroup', () => {
  it('the vendor shape: matcher entries for the tool events, bare handlers for the rest', () => {
    const g = harnuHookGroup(SCRIPT) as Record<string, unknown[]>
    expect(Object.keys(g).sort()).toEqual([...ANTIGRAVITY_HOOK_EVENTS].sort())
    const q = `'${SCRIPT}'`
    for (const event of ANTIGRAVITY_HOOK_EVENTS) {
      const handler = {
        type: 'command',
        command: `bash ${q} ${event}`,
        timeout: HOOK_GROUP_TIMEOUT_S
      }
      if (event === 'PreToolUse' || event === 'PostToolUse') {
        expect(g[event]).toEqual([{ matcher: '*', hooks: [handler] }])
      } else {
        expect(g[event]).toEqual([handler])
      }
    }
  })

  it.skipIf(process.platform === 'win32')(
    'quotes a path with a space and a quote so sh -c runs the script',
    () => {
      const scriptDir = join(dir, "it's here")
      execFileSync('mkdir', ['-p', scriptDir])
      const script = join(scriptDir, 'harnu-hook.sh')
      writeFileSync(script, 'printf "ran:%s" "$1"\n')
      const g = harnuHookGroup(script) as Record<string, Array<{ command: string }>>
      const out = execFileSync('sh', ['-c', g.Stop[0].command], { encoding: 'utf8' })
      expect(out).toBe('ran:Stop')
    }
  )
})

describe('ensureHarnuGroup', () => {
  it('creates a missing file holding only the group, and no backup', async () => {
    expect(await checkHarnuGroup(file, SCRIPT)).toBe('missing')
    expect(await ensureHarnuGroup(file, SCRIPT)).toBe('installed')
    expect(parse(readFileSync(file, 'utf8'))).toEqual({
      [HARNU_HOOK_GROUP]: harnuHookGroup(SCRIPT)
    })
    expect(readdirSync(join(dir, 'config'))).toEqual(['hooks.json'])
    expect(await checkHarnuGroup(file, SCRIPT)).toBe('installed')
  })

  it('keeps every byte of the operator file outside its own key, and remove restores it exactly', async () => {
    write(OTHER)
    expect(await ensureHarnuGroup(file, SCRIPT)).toBe('installed')
    const after = readFileSync(file, 'utf8')
    expect(after.startsWith(OTHER.slice(0, OTHER.lastIndexOf('}')).trimEnd())).toBe(true)
    expect(after).toContain('// another tool keeps its own env-gated group here')
    expect(after).toContain('\r\n')
    const parsed = parse(after) as Record<string, unknown>
    expect(Object.keys(parsed)).toEqual(['other-tool', HARNU_HOOK_GROUP])
    expect(await removeHarnuGroup(file)).toBe('removed')
    expect(parse(readFileSync(file, 'utf8'))).toEqual(parse(OTHER))
    expect(readdirSync(join(dir, 'config'))).toEqual(['hooks.json'])
  })

  it('remove leaves an untouched file byte for byte when the group was added and removed', async () => {
    const plain = '{\n  "other-tool": {\n    "Stop": [{ "command": "x" }]\n  }\n}\n'
    write(plain)
    await ensureHarnuGroup(file, SCRIPT)
    await removeHarnuGroup(file)
    expect(readFileSync(file, 'utf8')).toBe(plain)
  })

  it('a second ensure does not rewrite the file', async () => {
    write(OTHER)
    await ensureHarnuGroup(file, SCRIPT)
    const before = readFileSync(file, 'utf8')
    const mtime = statSync(file).mtimeMs
    await new Promise((r) => setTimeout(r, 20))
    expect(await ensureHarnuGroup(file, SCRIPT)).toBe('installed')
    expect(readFileSync(file, 'utf8')).toBe(before)
    expect(statSync(file).mtimeMs).toBe(mtime)
  })

  it('leaves a group the operator switched off alone, and reads it as disabled', async () => {
    write(JSON.stringify({ harnu: { ...harnuHookGroup(SCRIPT), enabled: false } }, null, 2))
    const before = readFileSync(file, 'utf8')
    expect(await checkHarnuGroup(file, SCRIPT)).toBe('disabled')
    expect(await ensureHarnuGroup(file, SCRIPT)).toBe('disabled')
    expect(readFileSync(file, 'utf8')).toBe(before)
  })

  it('an explicit enabled: true still reads as installed', async () => {
    write(JSON.stringify({ harnu: { ...harnuHookGroup(SCRIPT), enabled: true } }))
    expect(await checkHarnuGroup(file, SCRIPT)).toBe('installed')
  })

  it('a hand-edited group reads as changed and ensure restores it', async () => {
    const g = harnuHookGroup(SCRIPT) as Record<string, unknown>
    write(JSON.stringify({ harnu: { ...g, PreToolUse: [] } }))
    expect(await checkHarnuGroup(file, SCRIPT)).toBe('changed')
    expect(await ensureHarnuGroup(file, SCRIPT)).toBe('installed')
    expect((parse(readFileSync(file, 'utf8')) as Record<string, unknown>).harnu).toEqual(g)
  })

  it('a group pointing at another script reads as changed', async () => {
    await ensureHarnuGroup(file, '/elsewhere/harnu-hook.sh')
    expect(await checkHarnuGroup(file, SCRIPT)).toBe('changed')
  })

  it('an unparseable file is never touched', async () => {
    write('{ "other-tool": ')
    expect(await checkHarnuGroup(file, SCRIPT)).toBe('corrupt')
    expect(await ensureHarnuGroup(file, SCRIPT)).toBe('corrupt')
    expect(await removeHarnuGroup(file)).toBe('corrupt')
    expect(readFileSync(file, 'utf8')).toBe('{ "other-tool": ')
    expect(readdirSync(join(dir, 'config'))).toEqual(['hooks.json'])
  })

  it('a top level that is not an object is corrupt', async () => {
    write('[]')
    expect(await ensureHarnuGroup(file, SCRIPT)).toBe('corrupt')
    expect(readFileSync(file, 'utf8')).toBe('[]')
  })
})

describe('removeHarnuGroup', () => {
  it('a missing file or a file with no group is absent, and nothing is written', async () => {
    expect(await removeHarnuGroup(file)).toBe('absent')
    expect(existsSync(file)).toBe(false)
    write(OTHER)
    expect(await removeHarnuGroup(file)).toBe('absent')
    expect(readFileSync(file, 'utf8')).toBe(OTHER)
  })
})
