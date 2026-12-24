/**
 * The files in Harnu's data folder that hold a server credential, by name, in one place.
 *
 * Two readers: the modules that write them build their paths from here, and the bot gate
 * (`bots/gate-core.ts`) denies a bot reading them. A credential file that is not in
 * {@link credentialPaths} is one a bot can read, so a new one is added here first
 * (`tests/bots/gate-core.test.ts` starts the server and fails on a file it does not know).
 *
 * Pure: names and `path.join` only.
 */

import * as path from 'node:path'

/** The `--mcp-config` document of an ordinary session (the server's own bearer). */
export const MCP_CONFIG_FILE = 'harnu.mcp.json'
/** The same document under the name an older Harnu wrote. Never read, only removed. */
export const LEGACY_MCP_CONFIG_FILE = 'capy.mcp.json'
/** One config per scoped caller, each with a live bearer. */
export const SCOPED_MCP_DIR = 'scoped-mcp'
/** The server's secret and its last port. */
export const MCP_TOKEN_FILE = 'mcp-token.json'
/** The companion host's folder, and the file in it that carries a token of its own. */
export const COMPANION_DIR = 'companion'
export const COMPANION_ENDPOINT_FILE = 'endpoint.json'

export interface CredentialPath {
  path: string
  kind: 'file' | 'folder'
}

/** Every path under `userData` that holds a credential. */
export function credentialPaths(userData: string): CredentialPath[] {
  return [
    { path: path.join(userData, MCP_CONFIG_FILE), kind: 'file' },
    { path: path.join(userData, LEGACY_MCP_CONFIG_FILE), kind: 'file' },
    { path: path.join(userData, SCOPED_MCP_DIR), kind: 'folder' },
    { path: path.join(userData, MCP_TOKEN_FILE), kind: 'file' },
    { path: path.join(userData, COMPANION_DIR, COMPANION_ENDPOINT_FILE), kind: 'file' }
  ]
}
