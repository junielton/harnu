/**
 * Where a hook script finds Harnu's hook bridge (T545 D1). Provider-neutral.
 *
 * A CLI whose hooks Harnu ships as a constant command (Copilot's, `providers/copilot/hook-plugin.ts`)
 * cannot carry the bridge's per-boot port and token in its config. The bridge writes them here, one
 * line `<port> <token>`, readable by the operator only (0600), when it starts listening, and removes
 * the file when it closes. A launch hands the path to the CLI in an env var. With no file (Harnu
 * quit, the bridge down) the script fails closed for a gate.
 */
import { rmSync } from 'node:fs'
import { chmod, mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const FILE = 'hook-endpoint'

let current: string | null = null

/** Write the endpoint file under `dir`; returns its path. */
export async function writeHookEndpoint(
  dir: string,
  endpoint: { port: number; token: string }
): Promise<string> {
  await mkdir(dir, { recursive: true })
  const target = join(dir, FILE)
  const tmp = `${target}.${process.pid}.tmp`
  await writeFile(tmp, `${endpoint.port} ${endpoint.token}\n`, { mode: 0o600 })
  // `mode` is masked by the umask; set it outright.
  await chmod(tmp, 0o600)
  await rename(tmp, target)
  current = target
  return target
}

/** Remove the endpoint file. Synchronous, for the quit path. Never throws. */
export function removeHookEndpointSync(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch {
    // Already gone, or unwritable: nothing more to do.
  }
  if (current === path) current = null
}

/** The endpoint file of the bridge that is listening now, or null. */
export function currentHookEndpoint(): string | null {
  return current
}
