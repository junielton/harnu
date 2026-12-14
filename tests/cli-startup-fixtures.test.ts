/**
 * The recorded startup output of Claude Code, Codex and Antigravity (spec 2026-12-09 typing path,
 * S-1, AC-3), written by `scripts/dev/bench/record-cli-startup.mjs` on a signed-in machine.
 *
 * A signed-in CLI prints who is signed in and where it runs, and this repository is public. This
 * suite fails on an email address, a home path or a host name in the three files, and on the id of
 * a session of that account (Claude Code prints its remote-control link). It reads each one
 * both as bytes with the escape sequences removed and as the screen a terminal draws from them,
 * so a word split by a cursor move is still found.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import { resolve } from 'node:path'
import { Terminal } from '@xterm/headless'

const CLIS = ['claude', 'codex', 'agy']

const fixture = (cli: string): string =>
  readFileSync(resolve(__dirname, 'fixtures/cli-startup', `${cli}.txt`), 'utf8')

/* eslint-disable no-control-regex */
const withoutEscapes = (raw: string): string =>
  raw.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]/g, '')
/* eslint-enable no-control-regex */

async function drawn(raw: string): Promise<string> {
  const term = new Terminal({ cols: 120, rows: 40, scrollback: 2000, allowProposedApi: true })
  await new Promise<void>((done) => term.write(raw, done))
  const buffer = term.buffer.active
  return Array.from(
    { length: buffer.length },
    (_, i) => buffer.getLine(i)?.translateToString(true) ?? ''
  ).join('\n')
}

/** What in `text` names a person or their machine. */
function identifiersIn(text: string): string[] {
  const found: string[] = []
  for (const [email] of text.matchAll(/[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g)) {
    if (!email.endsWith('@example.com')) found.push(`email ${email}`)
  }
  for (const [home] of text.matchAll(/(?:\/home\/|\/Users\/|[A-Z]:\\Users\\)(?!user\b)[\w.-]+/g)) {
    found.push(`home path ${home}`)
  }
  for (const [host] of text.matchAll(/\b[\w-]+\.(?:local|lan)(?![\w.-])/g)) {
    found.push(`host name ${host}`)
  }
  const host = os.hostname()
  if (host.length >= 4 && text.toLowerCase().includes(host.toLowerCase())) {
    found.push('host name of this machine')
  }
  // An id of zeros is the recorder's placeholder; any other one belongs to a real account.
  for (const [id] of text.matchAll(/session_(?!0+(?![A-Za-z0-9]))[A-Za-z0-9]{10,}/g)) {
    found.push(`session id ${id}`)
  }
  for (const [uuid] of text.matchAll(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi
  )) {
    if (/[1-9a-f]/i.test(uuid)) found.push(`uuid ${uuid}`)
  }
  return found
}

describe('CLI startup recordings', () => {
  it('the committed startup recordings carry no email, home path or host name', async () => {
    for (const cli of CLIS) {
      // The raw bytes too: a link's address sits inside an escape sequence, which both readings drop.
      const raw = fixture(cli)
      // An empty or plain-text file would pass the checks below while recording nothing.
      expect(raw.length, `${cli}.txt`).toBeGreaterThan(500)
      expect(raw, `${cli}.txt`).toContain('\x1b[')
      expect(
        identifiersIn(`${raw}\n${withoutEscapes(raw)}\n${await drawn(raw)}`),
        `${cli}.txt`
      ).toEqual([])
    }
  })
})
