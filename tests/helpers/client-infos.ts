/**
 * `ClientInfo` rows for renderer tests, built from each adapter's own statics and manifest defaults,
 * so a test sees what `clients:list` answers in the app (T545 D5).
 */
import type { ClientInfo } from '../../src/shared/agent-adapter'
import {
  CLAUDE_CLIENT_STATICS,
  CLAUDE_MANIFEST_DEFAULTS,
  CLAUDE_PROVIDER_ID
} from '../../src/main/providers/claude/adapter'
import {
  COPILOT_CLIENT_STATICS,
  COPILOT_MANIFEST_DEFAULTS
} from '../../src/main/providers/copilot/adapter'
import {
  CODEX_CLIENT_STATICS,
  CODEX_MANIFEST_DEFAULTS
} from '../../src/main/providers/codex/adapter'

export function claudeClientInfoForTests(cliVersion = '2.1.300'): ClientInfo {
  return {
    ...CLAUDE_CLIENT_STATICS,
    provider: CLAUDE_PROVIDER_ID,
    experimental: false,
    enabled: true,
    enabledAfterRestart: true,
    unverifiedHere: false,
    unsupportedHere: null,
    installed: true,
    cliVersion,
    manifest: { ...structuredClone(CLAUDE_MANIFEST_DEFAULTS), cliVersion }
  }
}

export function copilotClientInfoForTests(cliVersion = '1.0.124'): ClientInfo {
  return {
    ...COPILOT_CLIENT_STATICS,
    provider: 'copilot',
    experimental: true,
    enabled: true,
    enabledAfterRestart: true,
    unverifiedHere: false,
    unsupportedHere: null,
    installed: true,
    cliVersion,
    manifest: { ...structuredClone(COPILOT_MANIFEST_DEFAULTS), cliVersion }
  }
}

export function codexClientInfoForTests(cliVersion = '0.180.0'): ClientInfo {
  return {
    ...CODEX_CLIENT_STATICS,
    provider: 'codex',
    experimental: true,
    enabled: true,
    enabledAfterRestart: true,
    unverifiedHere: false,
    unsupportedHere: null,
    installed: true,
    cliVersion,
    manifest: { ...structuredClone(CODEX_MANIFEST_DEFAULTS), cliVersion }
  }
}
