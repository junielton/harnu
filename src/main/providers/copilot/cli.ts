/**
 * Finding the `copilot` binary and its version (T545 D1). Mirrors `claude-cli.ts`: a Dock-launched
 * Electron on macOS has a PATH of `/usr/bin:/bin`, so `which` runs with the login shell's PATH
 * (`spawnEnvOnce`), then a few well-known install locations are tried. Both results are cached for
 * the life of the process; a probe that failed is retried on the next call. Every process goes
 * through the shared spawn runner (P11).
 *
 * Windows (T545 D8, plan D-8): `where.exe copilot`, then the npm prefix under `%APPDATA%`. ConPTY
 * cannot start a `.cmd` and the spawn runner uses no shell, so an npm shim is never returned: it is
 * mapped to the native binary the npm package's loader would start, from
 * `@github/copilot-win32-<arch>` (nested under `@github/copilot`, or hoisted beside it). A shim with
 * neither reads as "not installed". The binary's file name on Windows is
 * {@link COPILOT_WINDOWS_BINARY}, unverified until the Windows checklist pins it
 * (`docs/dev/windows-check-T545-copilot.md`, item W-2).
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { sanitizeSpawnEnv, spawnEnvOnce } from '../../appimage-env'
import { runFile } from '../../spawn-runner'
import { parseCopilotVersion } from './version'

/**
 * The native binary in `@github/copilot-win32-<arch>` (1.0.124 ships `copilot` in the darwin
 * package; the Windows name is expected to carry `.exe`). Unverified on a Windows machine.
 */
export const COPILOT_WINDOWS_BINARY = 'copilot.exe'

let cachedPath: string | null | undefined
let cachedVersion: Promise<string | null> | null = null

/** macOS and Linux install locations: POSIX paths, built as such whatever platform runs this. */
function commonPathsPosix(home: string): string[] {
  return [
    posix.join(home, '.local', 'bin', 'copilot'),
    posix.join(home, '.npm-global', 'bin', 'copilot'),
    '/opt/homebrew/bin/copilot',
    '/usr/local/bin/copilot',
    '/usr/bin/copilot'
  ]
}

/** The native binary of the npm package under `prefix`, nested first, then hoisted. */
function npmNativeCandidates(prefix: string, arch: string): string[] {
  const pkg = `copilot-win32-${arch}`
  return [
    win32.join(
      prefix,
      'node_modules',
      '@github',
      'copilot',
      'node_modules',
      '@github',
      pkg,
      COPILOT_WINDOWS_BINARY
    ),
    win32.join(prefix, 'node_modules', '@github', pkg, COPILOT_WINDOWS_BINARY)
  ]
}

/**
 * A `where.exe` hit on Windows, as something ConPTY and the spawn runner can start: an `.exe` as it
 * is, an npm shim (`copilot.cmd`, `copilot.ps1`, the extension-less one) as the native binary beside
 * it, or `null` when there is none. Never the shim.
 */
export function resolveCopilotWindowsExe(
  hit: string,
  arch: string,
  exists: (p: string) => boolean
): string | null {
  if (/\.exe$/i.test(hit)) return hit
  return npmNativeCandidates(win32.dirname(hit), arch).find(exists) ?? null
}

export interface CopilotPathDeps {
  platform: NodeJS.Platform
  arch: string
  home: string
  env: Record<string, string | undefined>
  /** The lines `which copilot` (or `where.exe copilot`) printed; empty when it found nothing. */
  which: () => Promise<string[]>
  exists: (p: string) => boolean
}

/** Where the Copilot CLI is, or null. Pure apart from `deps`. */
export async function findCopilotPath(deps: CopilotPathDeps): Promise<string | null> {
  const hits = (await deps.which().catch(() => [] as string[]))
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && deps.exists(l))
  if (deps.platform !== 'win32') {
    return hits[0] ?? commonPathsPosix(deps.home).find(deps.exists) ?? null
  }
  const direct = hits.find((l) => /\.exe$/i.test(l))
  if (direct) return direct
  for (const hit of hits) {
    const exe = resolveCopilotWindowsExe(hit, deps.arch, deps.exists)
    if (exe) return exe
  }
  const appData = deps.env.APPDATA ?? win32.join(deps.home, 'AppData', 'Roaming')
  return npmNativeCandidates(win32.join(appData, 'npm'), deps.arch).find(deps.exists) ?? null
}

export async function resolveCopilotPath(): Promise<string | null> {
  if (cachedPath !== undefined) return cachedPath
  const isWin = process.platform === 'win32'
  const found = await findCopilotPath({
    platform: process.platform,
    arch: process.arch,
    home: homedir(),
    env: process.env,
    which: async () => {
      // The login shell's PATH matters on macOS and Linux only; Windows apps inherit the user's.
      const env = isWin ? undefined : await spawnEnvOnce()
      const { stdout } = await runFile(isWin ? 'where.exe' : 'which', ['copilot'], {
        ...(env ? { env } : {}),
        timeout: 5_000
      })
      return String(stdout).split(/\r?\n/)
    },
    exists: existsSync
  })
  cachedPath = found
  return found
}

/** `copilot --version`, at most once per process unless it failed. Never rejects. */
export function resolveCopilotVersion(): Promise<string | null> {
  if (cachedVersion) return cachedVersion
  const probe = (async (): Promise<string | null> => {
    const bin = await resolveCopilotPath()
    if (!bin) return null
    try {
      const { stdout } = await runFile(bin, ['--version'], {
        cwd: homedir(),
        timeout: 5_000,
        maxBuffer: 1 << 16,
        env: {
          ...sanitizeSpawnEnv(process.env, { execPath: process.execPath }),
          COPILOT_AUTO_UPDATE: 'false'
        }
      })
      return parseCopilotVersion(String(stdout))
    } catch {
      return null
    }
  })()
  cachedVersion = probe
  void probe.then((v) => {
    if (v === null && cachedVersion === probe) cachedVersion = null
  })
  return probe
}
