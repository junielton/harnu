/**
 * Finding the `agy` binary, reading its version, and stamping it (T545 E2). Mirrors Copilot's
 * `cli.ts`: a Dock-launched Electron on macOS has a PATH of `/usr/bin:/bin`, so `which` runs with
 * the login shell's PATH (`spawnEnvOnce`), then the installer's default location is tried
 * (`~/.local/bin/agy`, vendor README; where A6 and E0 found it). Every process goes through the
 * shared spawn runner (P11).
 *
 * The path is cached for the life of the process. The version is NOT: `agy` replaces its binary in
 * place in the background at launch, with no switch to stop it (E0, P-13), so the version watch
 * re-reads it whenever the binary's {@link agyBinaryStamp} changes (one async `stat`, no process).
 *
 * On Windows (T545 E10, unverified on a Windows machine) only an `.exe` is taken: the one `where.exe`
 * names, else the installer's default, `%LOCALAPPDATA%\agy\bin\agy.exe` (vendor README).
 */
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { sanitizeSpawnEnv, spawnEnvOnce } from '../../appimage-env'
import { runFile } from '../../spawn-runner'
import { parseAntigravityVersion } from './version'

let cachedPath: string | null | undefined

/** macOS and Linux install locations: the installer's default first. */
function commonPathsPosix(home: string): string[] {
  return [
    posix.join(home, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
    '/usr/bin/agy'
  ]
}

export interface AgyPathDeps {
  platform: NodeJS.Platform
  home: string
  /** `%LOCALAPPDATA%`, read on Windows only; this process's when absent. */
  localAppData?: string
  /** The lines `which agy` (or `where.exe agy`) printed; empty when it found nothing. */
  which: () => Promise<string[]>
  exists: (p: string) => boolean
}

/** Where the Antigravity CLI is, or null. Pure apart from `deps`. */
export async function findAgyPath(deps: AgyPathDeps): Promise<string | null> {
  const hits = (await deps.which().catch(() => [] as string[]))
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && deps.exists(l))
  if (deps.platform === 'win32') {
    const onPath = hits.find((l) => /\.exe$/i.test(l))
    if (onPath) return onPath
    const localAppData = deps.localAppData ?? process.env.LOCALAPPDATA
    if (!localAppData) return null
    const installed = win32.join(localAppData, 'agy', 'bin', 'agy.exe')
    return deps.exists(installed) ? installed : null
  }
  return hits[0] ?? commonPathsPosix(deps.home).find(deps.exists) ?? null
}

/** The resolved `agy`, cached for the process (a failed lookup too, as Copilot's). */
export async function resolveAgyPath(): Promise<string | null> {
  if (cachedPath !== undefined) return cachedPath
  const isWin = process.platform === 'win32'
  cachedPath = await findAgyPath({
    platform: process.platform,
    home: homedir(),
    which: async () => {
      const env = isWin ? undefined : await spawnEnvOnce()
      const { stdout } = await runFile(isWin ? 'where.exe' : 'which', ['agy'], {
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
 * What identifies one installed binary: `path|size|mtimeMs`. `agy update` (or the background
 * update at launch) replaces the file at the same path, which changes the size or the mtime. Null
 * when the file cannot be read.
 */
export async function agyBinaryStamp(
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

/** Run `agy` with Harnu's sanitized environment, from the home folder; returns stdout then stderr. */
export async function runAgy(bin: string, args: string[]): Promise<string> {
  // Both streams: agy is a Go CLI, and Go's flag package prints `--help` on stderr.
  const { stdout, stderr } = await runFile(bin, args, {
    cwd: homedir(),
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 1 << 20,
    env: sanitizeSpawnEnv(process.env, { execPath: process.execPath })
  })
  return String(stdout) + String(stderr)
}

/** `agy --version` of `bin`, or null when it cannot be read. Never rejects. */
export async function readAgyVersion(bin: string): Promise<string | null> {
  try {
    return parseAntigravityVersion(await runAgy(bin, ['--version']))
  } catch {
    return null
  }
}

/**
 * The installed version, or null when there is no `agy` (T545 E7). Settings → Clients asks it for a
 * client that is off: one `--version`, no adapter.
 */
export async function resolveAntigravityVersion(
  resolve: () => Promise<string | null> = resolveAgyPath
): Promise<string | null> {
  const bin = await resolve()
  return bin ? readAgyVersion(bin) : null
}
