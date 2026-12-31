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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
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
  removeHarnuGroup,
  unsafeForCmd
} from '../src/main/providers/antigravity/hook-file'
import {
  antigravityHookEnv,
  prepareAntigravityHooks
} from '../src/main/providers/antigravity/hook-launch'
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
  // Not the `mkdir` program: Windows has none to run.
  mkdirSync(join(dir, 'config'), { recursive: true })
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
    const g = harnuHookGroup(SCRIPT, 'darwin') as Record<string, unknown[]>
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

// T545 E10 (plan E10-1): on Windows `agy` runs a command through `cmd.exe`, which cannot run a `.sh`.
describe("Harnu's group on Windows", () => {
  const WIN = "C:\\Users\\Jos\u00e9 O'Neil\\AppData\\Roaming\\Harnu\\antigravity\\harnu-hook.sh"
  const PS1 = WIN.replace(/\.sh$/, '.ps1')
  type Group = Record<string, Array<{ hooks?: Array<{ command: string }>; command?: string }>>

  // Delta 1: `cmd.exe` looks in the current folder first, so a bare `powershell` could be a project's.
  const ROOT = 'C:\\Windows'
  const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  const commands = (g: Group): string[] =>
    Object.values(g).flatMap((entries) =>
      entries.flatMap((e) => (e.hooks ?? [e]).map((h) => h.command!))
    )
  /** The group the branch wrote before delta 1. */
  const bare = (): string =>
    JSON.stringify({
      harnu: JSON.parse(
        JSON.stringify(harnuHookGroup(WIN, 'win32', ROOT)).replace(
          /C:(\\\\[^"\\]+){4}\\\\powershell\.exe /g,
          'powershell '
        )
      ) as unknown
    })

  it('runs the PowerShell twin with Windows PowerShell by its full path', () => {
    const g = harnuHookGroup(WIN, 'win32', ROOT) as Group
    expect(g.PreToolUse[0].hooks![0].command).toBe(
      `${PS} -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${PS1}" PreToolUse`
    )
    expect(g.Stop[0].command).toBe(
      `${PS} -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${PS1}" Stop`
    )
  })

  it('names no program by a bare name anywhere in the group', () => {
    const all = commands(harnuHookGroup(WIN, 'win32', ROOT) as Group)
    expect(all).toHaveLength(ANTIGRAVITY_HOOK_EVENTS.length)
    for (const command of all) {
      expect(command.startsWith(`${PS} `)).toBe(true)
      expect(command.slice(PS.length)).not.toMatch(/powershell(\.exe)?(\s|$)/i)
    }
  })

  it('a SystemRoot with a trailing backslash gives the same path', () => {
    expect(harnuHookGroup(WIN, 'win32', `${ROOT}\\`)).toEqual(harnuHookGroup(WIN, 'win32', ROOT))
  })

  it.each([
    ['empty', ''],
    ['relative', 'Windows'],
    ['with no drive', '\\Windows'],
    ['relative to a drive', 'C:Windows'],
    ['on a share', '\\\\server\\share\\Windows'],
    ['holding a space', 'C:\\Win dows'],
    ['holding a cmd.exe sign', 'C:\\a&b']
  ])('a SystemRoot that is %s writes no group, never a bare name', async (_, root) => {
    expect(harnuHookGroup(WIN, 'win32', root)).toBeNull()
    write(OTHER)
    const lines: string[] = []
    expect(await ensureHarnuGroup(file, WIN, 'win32', (l) => lines.push(l), root)).toBe('missing')
    expect(readFileSync(file, 'utf8')).toBe(OTHER)
    expect(lines).toEqual([
      "[antigravity] not writing Harnu's hook group: SystemRoot does not give a full path to PowerShell that cmd.exe can run unquoted"
    ])
  })

  it('with no SystemRoot in the environment there is no group', () => {
    vi.stubEnv('SystemRoot', undefined)
    try {
      expect(harnuHookGroup(WIN, 'win32')).toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('a group with the old bare command is not current, and is rewritten', async () => {
    expect(bare()).toContain('"powershell -NoProfile')
    write(bare())
    expect(await checkHarnuGroup(file, WIN, 'win32', ROOT)).toBe('changed')
    expect(await checkHarnuGroup(file, WIN, 'win32', '')).toBe('changed')
    expect(await ensureHarnuGroup(file, WIN, 'win32', () => {}, ROOT)).toBe('installed')
    expect(readFileSync(file, 'utf8')).not.toContain('"powershell ')
  })

  it('macOS and Linux are unchanged', () => {
    const g = harnuHookGroup('/opt/harnu/antigravity/harnu-hook.sh', 'darwin') as Group
    expect(g.PreToolUse[0].hooks![0].command).toMatchInlineSnapshot(
      `"bash '/opt/harnu/antigravity/harnu-hook.sh' PreToolUse"`
    )
    expect(harnuHookGroup(SCRIPT, 'linux')).toEqual(harnuHookGroup(SCRIPT, 'darwin'))
  })

  it('a group written for Windows reads as installed on Windows, and as changed elsewhere', async () => {
    expect(await ensureHarnuGroup(file, WIN, 'win32', () => {}, ROOT)).toBe('installed')
    expect(await checkHarnuGroup(file, WIN, 'win32', ROOT)).toBe('installed')
    expect(await checkHarnuGroup(file, WIN, 'darwin')).toBe('changed')
  })

  it.each([
    ['%', 'percent'],
    ['"', 'quote']
  ])('a path holding %s cannot pass cmd.exe: no group is written', async (sign, reason) => {
    const path = `C:\\Users\\a${sign}b\\harnu-hook.sh`
    expect(unsafeForCmd(path)).toBe(reason)
    write(OTHER)
    const lines: string[] = []
    expect(await ensureHarnuGroup(file, path, 'win32', (l) => lines.push(l), ROOT)).toBe('missing')
    expect(readFileSync(file, 'utf8')).toBe(OTHER)
    expect(lines).toEqual([
      `[antigravity] not writing Harnu's hook group: the script path holds a ${reason} sign, which cmd.exe cannot pass`
    ])
    // Only cmd.exe has that limit.
    expect(await ensureHarnuGroup(file, path, 'darwin')).toBe('installed')
  })

  it('a path with a space and an apostrophe is safe for cmd.exe', () => {
    expect(unsafeForCmd(PS1)).toBeNull()
  })

  it('the launch wiring writes the twin and hands over the endpoint', async () => {
    const scriptDir = join(dir, 'antigravity')
    const deps = {
      hooksFile: file,
      scriptDir,
      markerFile: join(scriptDir, 'hook-group.json'),
      endpoint: () => join(dir, 'hook-endpoint'),
      platform: 'win32' as const,
      systemRoot: ROOT
    }
    expect(await prepareAntigravityHooks(deps, () => {})).toBe('installed')
    expect(existsSync(join(scriptDir, 'harnu-hook.ps1'))).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain(`${JSON.stringify(PS).slice(1, -1)} -NoProfile`)
    const { state, env } = await antigravityHookEnv(deps, () => {})
    expect(state).toBe('installed')
    expect(env.HARNU_ANTIGRAVITY_ENDPOINT).toBe(join(dir, 'hook-endpoint'))
  })
})
