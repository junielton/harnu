/**
 * The credential of one ordinary spawn (ADR-0031). Attribution only: it lets the MCP server read which
 * terminal is calling, and grants exactly what the shared credential grants.
 *
 * The payload is the terminal's `ptyId` and nothing else. It names the spawn, never a session: a
 * session's id changes while the process lives (the real id lands late, `/clear` opens another), so the
 * server asks the session index at call time. Signed with the server's secret, as a scoped credential is
 * (`scope.ts`), under its own prefix and HMAC domain so neither can pass for the other.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { LaunchRequest, ProviderId } from '../../shared/agent-adapter'
import { canonicalSessionId, parseSessionId } from '../../shared/session-id'
import { buildHarnuMcpConfig, MCP_SERVER_NAME } from './config-file'

const PREFIX = 'ssb_'

function macOf(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(`session:${payload}`).digest('hex')
}

export function mintSessionBearer(secret: string, ptyId: string): string {
  const payload = Buffer.from(ptyId, 'utf8').toString('base64url')
  return `${PREFIX}${payload}.${macOf(secret, payload)}`
}

/** The `ptyId` a presented session bearer proves, or `null`. Constant-time on the signature. */
export function verifySessionBearer(secret: string, presented: string): string | null {
  if (!presented.startsWith(PREFIX)) return null
  const [payload, mac, ...rest] = presented.slice(PREFIX.length).split('.')
  if (!payload || !mac || rest.length > 0) return null
  const expected = Buffer.from(macOf(secret, payload))
  const got = Buffer.from(mac)
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null
  return Buffer.from(payload, 'base64url').toString('utf8')
}

/**
 * The registration of one spawn in the provider-neutral shape. How it reaches the CLI (a file, an
 * inline config, an environment variable) belongs to the adapter; the secret never goes in argv.
 */
export function sessionRegistration(
  endpoint: { port: number; secret: string },
  ptyId: string
): NonNullable<LaunchRequest['mcp']> {
  const { url, headers } = buildHarnuMcpConfig({
    port: endpoint.port,
    token: mintSessionBearer(endpoint.secret, ptyId)
  }).mcpServers.harnu
  return { name: MCP_SERVER_NAME, url, headers }
}

/**
 * The id a proven spawn's session is stored under: bare for Claude, `provider:nativeId` for any other
 * provider, the row id (`synthetic-…`) until the native one is known. `key` is what the session index
 * holds for the terminal now.
 */
export function openerIdOf(provider: ProviderId, key: string | undefined): string | undefined {
  const parsed = key ? parseSessionId(key) : null
  if (!key || !parsed) return undefined
  if (parsed.shape === 'synthetic') return key
  return canonicalSessionId(parsed.qualified ? key : `${provider}:${key}`)
}
