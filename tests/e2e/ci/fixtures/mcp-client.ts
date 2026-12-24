import { expect } from '@playwright/test'

/**
 * A tiny MCP client over Harnu's loopback HTTP server, for the e2e specs that call verbs as an agent does (the
 * canvas tools, the agent tabs). Switch the server on through the preload bridge (`mcpSetEnabled(true)`), read the
 * token from `harnu.mcp.json`, then `connectMcp(port, token)`.
 */

/** One block of a verb's answer: text, or an image (a canvas picture). */
export interface McpContent {
  type: string
  text?: string
  data?: string
  mimeType?: string
}

export interface McpClient {
  call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>
  /** A call the server is expected to REFUSE: returns the refusal text (`CODE: message`). */
  callRefused(name: string, args: Record<string, unknown>): Promise<string>
  /** A call whose answer may be a refusal: returns it either way, without an assertion. */
  send(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ isError: boolean; text: string; content: McpContent[] }>
}

/** A streamable-HTTP response is either plain JSON or an SSE stream of `data:` lines. */
function parseRpc(text: string): { result?: unknown; error?: unknown } {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) return JSON.parse(trimmed)
  const data = trimmed
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
    .filter(Boolean)
  return JSON.parse(data[data.length - 1] ?? '{}')
}

export async function connectMcp(port: number, token: string): Promise<McpClient> {
  const url = `http://127.0.0.1:${port}/mcp`
  const base = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`
  }
  const init = await fetch(url, {
    method: 'POST',
    headers: base,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'e2e', version: '0' }
      }
    })
  })
  expect(init.ok, `MCP initialize answered ${init.status}`).toBe(true)
  await init.text()
  const sid = init.headers.get('mcp-session-id')
  const headers: Record<string, string> = sid ? { ...base, 'mcp-session-id': sid } : base
  await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
  }).then((r) => r.text())

  let id = 1
  const send = async (
    name: string,
    args: Record<string, unknown>
  ): Promise<{ isError: boolean; text: string; content: McpContent[] }> => {
    id += 1
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    })
    const rpc = parseRpc(await res.text()) as {
      result?: { isError?: boolean; content?: McpContent[] }
      error?: unknown
    }
    expect(rpc.error, `${name} RPC error`).toBeUndefined()
    const content = rpc.result?.content ?? []
    return { isError: !!rpc.result?.isError, text: content[0]?.text ?? '', content }
  }
  return {
    send,
    async call(name, args) {
      const { isError, text } = await send(name, args)
      expect(isError, `${name} refused: ${text}`).toBe(false)
      return JSON.parse(text) as Record<string, unknown>
    },
    async callRefused(name, args) {
      const { isError, text } = await send(name, args)
      expect(isError, `${name} was expected to be refused, answered: ${text}`).toBe(true)
      return text
    }
  }
}
