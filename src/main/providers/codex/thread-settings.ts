/**
 * Changes the settings of a thread that is already open (T545 stp-10). Codex ignores them on a
 * `thread/resume` of such a thread, and `thread/settings/update` is experimental: it goes over a short
 * connection of its own, so what it does to a connection never touches the session's. Whoever can live
 * without it calls it: a Codex that refuses it, or no longer has it, rejects here.
 */
import { codexHandshake, createCodexRpcClient, type CodexRpcClientOptions } from './rpc-client'

/** Nothing waits long for it: the operator may be typing the first prompt. */
const TIMEOUT_MS = 5_000

export interface ThreadSettingsDeps extends Pick<
  CodexRpcClientOptions,
  'socketPath' | 'openSocket' | 'log' | 'requestTimeoutMs'
> {
  clientVersion: string
}

export async function updateThreadSettings(
  { clientVersion, requestTimeoutMs = TIMEOUT_MS, ...deps }: ThreadSettingsDeps,
  threadId: string,
  settings: Record<string, unknown>
): Promise<void> {
  const client = createCodexRpcClient({
    ...deps,
    requestTimeoutMs: Math.min(requestTimeoutMs, TIMEOUT_MS),
    reconnectDelaysMs: [],
    handshake: codexHandshake(clientVersion),
    // The session's connection hears both, and only the operator answers a request.
    onNotification: () => {},
    onServerRequest: () => {}
  })
  try {
    await client.connect()
    await client.request('thread/settings/update', { threadId, ...settings })
  } finally {
    client.close()
  }
}
