import { expect, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Shared seeding and probes for the Return here e2e specs (spec
 * docs/specs/2026-12-02-your-move-by-session). A throwaway HOME with invented sessions and Your
 * move cards only; the operator's store is never read. Neutral vocabulary only.
 */

export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR

export const PANEL = '[data-dock="return-here"]'
export const HEAD = `${PANEL} [data-dock-head]`

export interface SeedCard {
  age: number
  kind: string
  ask: string
  id?: string
  extra?: Record<string, unknown>
}
export interface SeedSession {
  id: string
  folder: string
  title: string
  cards: SeedCard[]
}
export interface World {
  root: string
  home: string
  bin: string
  dirs: Record<string, string>
}

/** A world whose folders are `folders` (aliases) under `Workspace/org/`, with `sessions` waiting. */
export function seedYourMoveWorld(folders: string[], sessions: SeedSession[]): World {
  const root = mkdtempSync(join(tmpdir(), 'harnu-return-here-'))
  const home = join(root, 'home')
  const bin = join(root, 'bin')
  const dirs: Record<string, string> = {}
  for (const f of folders) dirs[f] = join(root, 'Workspace', 'org', f)
  for (const dir of [home, bin, ...Object.values(dirs)]) mkdirSync(dir, { recursive: true })

  const now = Date.now()
  const addedAt = new Date(now - 30 * DAY).toISOString()
  writeFileSync(
    join(home, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: folders.map((f) => ({ path: dirs[f], alias: f, addedAt, worktrees: [] })),
      hiddenPaths: []
    })
  )
  let n = 0
  const cards: Record<string, unknown>[] = []
  for (const s of sessions) {
    const cwd = dirs[s.folder]
    const dir = join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(dir, { recursive: true })
    const base = { sessionId: s.id, cwd, gitBranch: '', entrypoint: 'cli', timestamp: addedAt }
    const lines = [
      // An operator entry: boot closes the judge cards of sessions nobody typed in (BUG-300).
      {
        ...base,
        type: 'user',
        origin: { kind: 'human' },
        message: { role: 'user', content: s.title }
      },
      {
        ...base,
        type: 'assistant',
        message: {
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Waiting on you.' }]
        }
      }
    ]
    writeFileSync(join(dir, `${s.id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    for (const c of s.cards) {
      cards.push({
        id: c.id ?? `card-${++n}`,
        sessionId: s.id,
        folder: cwd,
        kind: c.kind,
        ask: c.ask,
        source: 'judge',
        lane: 'live',
        // `openedAt` is the age the panel shows and orders by. `updatedAt` is the card's last
        // activity: the seed moment, one value for every card, so a world of 10 to 90 day old
        // asks is not closed at boot as idle (7 days without activity, BUG-308) nor as an older
        // turn of its own session.
        openedAt: now - c.age,
        updatedAt: now,
        ...c.extra
      })
    }
  }
  writeFileSync(join(home, 'your-move.json'), JSON.stringify({ version: 1, cards, cursors: {} }))
  writeFileSync(
    join(home, 'your-move-prefs.json'),
    JSON.stringify({
      version: 1,
      mode: 'live',
      disabledFolders: [],
      firstRunNoticeSeen: true,
      midTurnLive: false
    })
  )
  const shim = (name: string, body: string): void => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  // A stand-in `claude` that never answers a judge: nothing files or closes a card by itself.
  shim('claude', 'if [ -t 0 ]; then exec sleep 600; fi\nexit 1')
  shim('docker', 'exit 1')
  shim('gh', 'exit 1')
  return { root, home, bin, dirs }
}

/** A streamable-HTTP response is either plain JSON or an SSE stream of `data:` lines. */
function parseRpc(text: string): { result?: { isError?: boolean; content?: { text: string }[] } } {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) return JSON.parse(trimmed)
  const data = trimmed
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).trim())
    .filter(Boolean)
  return JSON.parse(data[data.length - 1] ?? '{}')
}

export type CallVerb = (name: string, args: Record<string, unknown>) => Promise<string>

/** Turn the control server on and return a caller for its verbs (cards arrive the real way). */
export async function connectControlServer(page: Page, world: World): Promise<CallVerb> {
  const status = (await page.evaluate(() =>
    (
      window as unknown as { api: { mcpSetEnabled(v: boolean): Promise<unknown> } }
    ).api.mcpSetEnabled(true)
  )) as { enabled: boolean; port: number }
  expect(status.enabled).toBe(true)
  const cfg = JSON.parse(readFileSync(join(world.home, 'harnu.mcp.json'), 'utf8')) as {
    mcpServers: Record<string, { headers?: Record<string, string> }>
  }
  const token = String(cfg.mcpServers.harnu?.headers?.Authorization ?? '').replace(/^Bearer /, '')
  const url = `http://127.0.0.1:${status.port}/mcp`
  const base: Record<string, string> = {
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
        clientInfo: { name: 'e2e-return-here', version: '0' }
      }
    })
  })
  await init.text()
  const sid = init.headers.get('mcp-session-id')
  const headers = sid ? { ...base, 'mcp-session-id': sid } : base
  await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
  }).then((r) => r.text())
  let id = 1
  return async (name, args) => {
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
    const rpc = parseRpc(await res.text())
    const text = rpc.result?.content?.[0]?.text ?? ''
    expect(rpc.result?.isError, `${name} refused: ${text}`).toBeFalsy()
    return text
  }
}

/** Start recording, every animation frame, the unrounded top of every row and of the dock head. */
export function startFrames(page: Page): Promise<void> {
  return page.evaluate((panel) => {
    const w = window as unknown as { __ymFrames: Record<string, number>[]; __ymRec: boolean }
    w.__ymFrames = []
    w.__ymRec = true
    const tick = (): void => {
      if (!w.__ymRec) return
      const f: Record<string, number> = {}
      for (const el of document.querySelectorAll<HTMLElement>(`${panel} [data-ym-row]`)) {
        f[el.dataset.ymKey!] = el.getBoundingClientRect().top
      }
      const head = document.querySelector(`${panel} [data-dock-head]`)
      if (head) f.__head = head.getBoundingClientRect().top
      w.__ymFrames.push(f)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, PANEL)
}

/** Stop recording: per key, every distinct top it took, and how many frames were seen. */
export function stopFrames(
  page: Page
): Promise<{ frames: number; tops: Record<string, number[]> }> {
  return page.evaluate(() => {
    const w = window as unknown as { __ymFrames: Record<string, number>[]; __ymRec: boolean }
    w.__ymRec = false
    const tops: Record<string, number[]> = {}
    for (const f of w.__ymFrames) {
      for (const [k, v] of Object.entries(f)) {
        const list = (tops[k] ??= [])
        if (!list.includes(v)) list.push(v)
      }
    }
    return { frames: w.__ymFrames.length, tops }
  })
}

/** The keys among `keys` that took more than one top while recording: what moved. */
export function moved(rec: { tops: Record<string, number[]> }, keys: string[]): string[] {
  return keys.filter((k) => (rec.tops[k]?.length ?? 0) > 1)
}
