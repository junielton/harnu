/**
 * Where a hook script finds Harnu's hook bridge (T545 D1). Provider-neutral.
 *
 * A CLI whose hooks Harnu ships as a constant command (Copilot's, `providers/copilot/hook-plugin.ts`)
 * cannot carry the bridge's per-boot port and token in its config. The bridge writes them here, one
 * line `<port> <token>`, readable by the operator only (0600), when it starts listening, and removes
 * the file when it closes. A launch hands the path to the CLI in an env var. With no file (Harnu
 * quit, the bridge down) the script fails closed for a gate.
 *
 * Beside it, the **proof key** (T545 E8): 32 random bytes as hex, 0600, new at every boot. A script
 * that must know a reply is Harnu's (`shared/agent-reply-proof.ts`) reads it there. Unlike the token,
 * it is never sent: not in a URL, a header, an argument, the environment or a log.
 */
import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { chmod, mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const FILE = 'hook-endpoint'

/** The proof key's file name, beside the endpoint file; the hook script looks for it there. */
export const HOOK_PROOF_KEY_FILE = 'hook-proof-key'

let current: string | null = null
let proofKey: string | null = null

/** Write `content` to `dir/name`, readable by the operator only; returns the path. */
async function writeOwnerOnly(dir: string, name: string, content: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const target = join(dir, name)
  const tmp = `${target}.${process.pid}.tmp`
  await writeFile(tmp, content, { mode: 0o600 })
  // `mode` is masked by the umask; set it outright.
  await chmod(tmp, 0o600)
  await rename(tmp, target)
  return target
}

/** Make this boot's proof key and write it under `dir`. */
export async function writeHookProofKey(dir: string): Promise<void> {
  proofKey = null
  const key = randomBytes(32).toString('hex')
  await writeOwnerOnly(dir, HOOK_PROOF_KEY_FILE, `${key}\n`)
  proofKey = key
}

/** The key the file under the endpoint holds now, or null when none was written. */
export function currentHookProofKey(): string | null {
  return proofKey
}

/** Write the endpoint file under `dir`; returns its path. */
export async function writeHookEndpoint(
  dir: string,
  endpoint: { port: number; token: string }
): Promise<string> {
  const target = await writeOwnerOnly(dir, FILE, `${endpoint.port} ${endpoint.token}\n`)
  current = target
  return target
}

/** Remove the endpoint file and the key beside it. Synchronous, for the quit path. Never throws. */
export function removeHookEndpointSync(path: string): void {
  for (const file of [path, join(dirname(path), HOOK_PROOF_KEY_FILE)]) {
    try {
      rmSync(file, { force: true })
    } catch {
      // Already gone, or unwritable: nothing more to do.
    }
  }
  proofKey = null
  if (current === path) current = null
}

/** The endpoint file of the bridge that is listening now, or null. */
export function currentHookEndpoint(): string | null {
  return current
}
