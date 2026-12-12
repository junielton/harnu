/**
 * Finding the `copilot` binary and its version (T545 D1). Mirrors `claude-cli.ts`: a Dock-launched
 * Electron on macOS has a PATH of `/usr/bin:/bin`, so `which` runs with the login shell's PATH
 * (`spawnEnvOnce`), then a few well-known install locations are tried. Both results are cached for
 * the life of the process; a probe that failed is retried on the next call. Every process goes
 * through the shared spawn runner (P11). Linux and macOS only: Windows is checked before the flag is
 * lifted (spec §9).
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { sanitizeSpawnEnv, spawnEnvOnce } from '../../appimage-env'
import { runFile } from '../../spawn-runner'
import { parseCopilotVersion } from './version'

let cachedPath: string | null | undefined
let cachedVersion: Promise<string | null> | null = null

function commonPaths(home: string): string[] {
  return [
    join(home, '.local', 'bin', 'copilot'),
    join(home, '.npm-global', 'bin', 'copilot'),
    '/opt/homebrew/bin/copilot',
    '/usr/local/bin/copilot',
    '/usr/bin/copilot'
  ]
}

export async function resolveCopilotPath(): Promise<string | null> {
  if (cachedPath !== undefined) return cachedPath
  let found: string | null = null
  if (process.platform !== 'win32') {
    try {
      const env = await spawnEnvOnce()
      const { stdout } = await runFile('which', ['copilot'], { env, timeout: 5_000 })
      found =
        String(stdout)
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.length > 0 && existsSync(l)) ?? null
    } catch {
      // not on PATH
    }
    found ??= commonPaths(homedir()).find((p) => existsSync(p)) ?? null
  }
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
