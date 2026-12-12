// Plays Harnu's hook bridge for the constant Codex hook (`harnu-hook.sh`): an HTTP listener on
// the route /agent/codex/<token>/<event>, an endpoint file the script reads, a log of every call,
// and a settable answer. Answers "<mode>\n<body>"; see harnu-hook.sh for the modes.
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

export const DENY = JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: 'Harnu guard: denied by the spike'
  }
})

export async function startHookListener(userDataCodexDir) {
  const token = crypto.randomBytes(8).toString('hex')
  const calls = []
  let mode = 'allow' // allow | deny | exit1 | exit2 | empty | sleep | badjson
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = new URL(req.url, 'http://x')
      const parts = url.pathname.split('/')
      let input = null
      try {
        input = JSON.parse(body)
      } catch {
        // best effort
      }
      const okToken = parts[3] === token
      calls.push({
        t: Date.now(),
        event: parts[4],
        src: url.searchParams.get('src'),
        okToken,
        mode,
        input
      })
      if (!okToken) {
        res.writeHead(403).end('deny\n' + DENY)
        return
      }
      const out = mode === 'deny' ? DENY : mode === 'allow' ? '' : ''
      res.writeHead(200, { 'content-type': 'text/plain' }).end(`${mode}\n${out}`)
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  await fs.mkdir(userDataCodexDir, { recursive: true })
  const endpointFile = path.join(userDataCodexDir, 'endpoint')
  await fs.writeFile(endpointFile, `${port} ${token}\n`)
  return {
    port,
    token,
    calls,
    endpointFile,
    setMode: (m) => (mode = m),
    close: () => new Promise((r) => server.close(r))
  }
}

// The constant entry, as Harnu would pass it with -c on the app-server it starts (plan §5.2).
// Everything in it is fixed per install: event, matcher, timeout, failure policy, command.
export function hookEntryArg(scriptPath, { onFailure = 'block', timeout = 5 } = {}) {
  const fail = onFailure ? `,onFailure="${onFailure}"` : ''
  return `hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command="'${scriptPath}' preToolUse",timeout=${timeout}${fail}}]}]`
}
