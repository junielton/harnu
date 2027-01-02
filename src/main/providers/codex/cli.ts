/**
 * Finding the `codex` binary, stamping it, and running it (T545 F4). Mirrors Antigravity's
 * `cli.ts`: a Dock-launched Electron on macOS has a PATH of `/usr/bin:/bin`, so both `which` and
 * the CLI itself run with the login shell's PATH (`spawnEnvOnce`): the npm launcher is
 * `#!/usr/bin/env node`. Every process goes through the shared spawn runner.
 *
 * Codex writes under its home even for `--version`, so every run gets a home Harnu owns
 * (`paths.ts#codexProbeHome`), never the operator's `~/.codex`.
 *
 * Windows is F11: only an `.exe` that `where.exe` names is taken for now.
 */
import { existsSync } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { spawnEnvOnce } from '../../appimage-env'
import { runFile } from '../../spawn-runner'
import type { CodexProbeHome } from './paths'

let cachedPath: string | null = null

const COMMON_PATHS_POSIX = ['/opt/homebrew/bin/codex', '/usr/local/bin/codex', '/usr/bin/codex']

export interface CodexPathDeps {
  platform: NodeJS.Platform
  /** The lines `which codex` (or `where.exe codex`) printed; empty when it found nothing. */
  which: () => Promise<string[]>
  exists: (p: string) => boolean
}

/** Where Codex CLI is, or null. Pure apart from `deps`. */
export async function findCodexPath(deps: CodexPathDeps): Promise<string | null> {
  const hits = (await deps.which().catch(() => [] as string[]))
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && deps.exists(l))
  if (deps.platform === 'win32') return hits.find((l) => /\.exe$/i.test(l)) ?? null
  return hits[0] ?? COMMON_PATHS_POSIX.find(deps.exists) ?? null
}

/** The resolved `codex`, cached for the process once found: Harnu tells the operator to install it and try again. */
export async function resolveCodexPath(): Promise<string | null> {
  if (cachedPath) return cachedPath
  const isWin = process.platform === 'win32'
  cachedPath = await findCodexPath({
    platform: process.platform,
    which: async () => {
      const env = isWin ? undefined : await spawnEnvOnce()
      const { stdout } = await runFile(isWin ? 'where.exe' : 'which', ['codex'], {
        ...(env ? { env } : {}),
        timeout: 5_000
      })
      return String(stdout).split(/\r?\n/)
    },
    exists: existsSync
  })
  return cachedPath
}

/**
 * What identifies one installed binary: `path|size|mtimeMs`. An upgrade replaces the file, which
 * changes the size or the mtime. Null when the file cannot be read.
 */
export async function codexBinaryStamp(
  path: string,
  statFn: (p: string) => Promise<{ size: number; mtimeMs: number }> = stat
): Promise<string | null> {
  try {
    const s = await statFn(path)
    return `${path}|${s.size}|${s.mtimeMs}`
  } catch {
    return null
  }
}

const RUN_TIMEOUT_MS = 10_000

/** Run `codex` inside `probeHome` and return what it printed. */
export async function runCodex(
  bin: string,
  args: string[],
  probeHome: CodexProbeHome
): Promise<string> {
  await mkdir(probeHome.codexHome, { recursive: true })
  await mkdir(probeHome.home, { recursive: true })
  const env = { ...(await spawnEnvOnce()) }
  // Every CODEX_* variable goes: some (CODEX_SQLITE_HOME) name folders of their own.
  for (const key of Object.keys(env)) if (key.startsWith('CODEX_')) delete env[key]
  const { stdout } = await runFile(bin, args, {
    cwd: probeHome.home,
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 1 << 20,
    env: { ...env, HOME: probeHome.home, CODEX_HOME: probeHome.codexHome }
  })
  return String(stdout)
}
