/** A real MCP client for tests that grade a verb through the transport, the way a session calls it. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

export interface Reply {
  isError: boolean
  text: string
  body: Record<string, unknown>
}

export async function connectMcp(url: string, bearer: string): Promise<Client> {
  const client = new Client({ name: 'harnu-test', version: '0.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } }
    })
  )
  return client
}

/** A refusal (or an unknown tool) is a reply, never a throw. */
export async function callVerb(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<Reply> {
  try {
    const res = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean
      content: Array<{ type: string; text?: string }>
    }
    const text = res.content[0]?.text ?? ''
    let body: Record<string, unknown> = {}
    try {
      body = JSON.parse(text) as Record<string, unknown>
    } catch {
      /* a refusal is plain text */
    }
    return { isError: res.isError === true, text, body }
  } catch (err) {
    return { isError: true, text: String(err instanceof Error ? err.message : err), body: {} }
  }
}

export const listedVerbs = async (client: Client): Promise<string[]> =>
  (await client.listTools()).tools.map((t) => t.name).sort()
