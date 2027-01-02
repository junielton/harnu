/**
 * What Harnu runs for one Codex session (T545 F5): the app-server it starts, one per session, and
 * the terminal that attaches to it. Pure: the paths and argv only.
 *
 * The server gets no `-c` override: what Harnu chooses for a session travels in `thread/start`
 * (`thread-params.ts`), where it applies to that thread and the operator's own settings stay whole.
 * The one thing it gets is the token of Harnu's MCP server, in its environment.
 */
import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { ServerSpec } from '../../../shared/agent-adapter'
import { stripReserved } from '../../../shared/client-settings'
import { CODEX_LAUNCH_CATALOG, CODEX_VALUE_SHORT_FLAGS } from './launch-catalog'
import { CODEX_PROVIDER_ID } from './provider-id'

/** macOS gives a Unix socket path 104 bytes with its terminator (Linux 108); Harnu keeps to 100. */
const MAX_SOCKET_PATH_BYTES = 100

/** The folder the sockets of Codex sessions live in. */
export function codexSocketDir(dataDir: string): string {
  return posix.join(dataDir, 'codex')
}

/** `<dataDir>/codex/<8 hex>.sock`, the same for the same token. */
export function codexSocketPath(dataDir: string, token: string): string {
  const name = createHash('sha256').update(token).digest('hex').slice(0, 8)
  const path = posix.join(codexSocketDir(dataDir), `${name}.sock`)
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH_BYTES) {
    throw new Error(
      `Harnu's data folder has too long a path to run Codex CLI from it: ${dataDir}. Start Harnu with a shorter --user-data-dir.`
    )
  }
  return path
}

export const codexServerKey = (harnuSessionId: string): string =>
  `${CODEX_PROVIDER_ID}:${harnuSessionId}`

/** Where Codex reads the token of Harnu's MCP server. The config names this variable, never the token. */
export const MCP_TOKEN_ENV = 'HARNU_MCP_TOKEN'

const remoteAddress = (socketPath: string): string => `unix://${socketPath}`

/** What a server is started with. */
export const codexListenArgs = (socketPath: string): string[] => [
  'app-server',
  '--listen',
  remoteAddress(socketPath)
]

export function codexServerSpec(o: {
  bin: string
  key: string
  cwd: string
  socketPath: string
  mcpToken?: string
}): ServerSpec {
  return {
    key: o.key,
    process: {
      command: o.bin,
      args: codexListenArgs(o.socketPath),
      cwd: o.cwd,
      env: o.mcpToken ? { [MCP_TOKEN_ENV]: o.mcpToken } : {},
      secretEnv: o.mcpToken ? [MCP_TOKEN_ENV] : []
    },
    socketPath: o.socketPath
  }
}

/**
 * The terminal's argv: attach to the session's server and open its thread. Extra arguments follow
 * Harnu's own, without the flags Harnu owns; the prompt is last, behind `--`, so one that starts with
 * a dash is not read as a flag.
 */
export function codexTerminalArgs(o: {
  socketPath: string
  nativeId: string
  /** The launch catalog's own (`launch-catalog.ts`). */
  options?: readonly string[]
  extraArgs?: readonly string[]
  prompt?: string
}): string[] {
  return [
    '--remote',
    remoteAddress(o.socketPath),
    'resume',
    o.nativeId,
    ...(o.options ?? []),
    ...stripReserved(
      [...(o.extraArgs ?? [])],
      CODEX_LAUNCH_CATALOG.reservedFlags,
      CODEX_VALUE_SHORT_FLAGS
    ),
    ...(o.prompt ? ['--', o.prompt] : [])
  ]
}
