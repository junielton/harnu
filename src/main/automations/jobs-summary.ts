/**
 * Automations phase 6, S-6: the model's part of the brief and the summary
 * (`docs/specs/2026-12-22-automations-p6-workers/spec.md` § Brief and summary). One headless Haiku
 * call over the tail of a transcript, isolated exactly like the Your move judge (`your-move/gate.ts`):
 * no tools, no settings, no MCP, an empty cwd, the text on stdin. The transcript is untrusted, so the
 * answer is taken as two lists of one-line items and nothing else.
 *
 * It also says which transcripts may be read at all: not one of a folder the operator blocked.
 *
 * Any failure rejects; the engine then uses the plain facts. Electron-free.
 */

import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import { z } from 'zod'
import { isFolderDenied } from '../mcp/permission-core'
import { realPathLookup } from '../mcp/real-paths'
import { spawnChild, type SpawnedChild } from '../spawn-runner'
import { buildJudgeArgs, readEnvelope } from '../your-move/gate'
import { buildSegment, type SegmentEntry } from '../your-move/segment'
import { clip, SUMMARY_TIMEOUT_MS, type SummaryRequest } from './jobs-shell'

/** How much of the transcript's end is sent, and how much of one entry of it. */
const INPUT_CHARS = 24_000
const ENTRY_CHARS = 4_000
const ITEMS_MAX = 8
const ITEM_CHARS = 200

/** Further lines are indented, so no text can start a line that reads as another entry. */
const indented = (text: string): string =>
  text.replace(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/g, '\n  ')

const line = (e: SegmentEntry): string => {
  const tag = e.tag === 'AGENT_MESSAGE' ? `AGENT_MESSAGE from ${e.from ?? 'unknown'}` : e.tag
  return indented(`[${tag}] ${clip(e.text, ENTRY_CHARS)}`)
}

/** The newest entries that fit, oldest first; empty when the transcript says nothing. */
function tailOf(lines: ReadonlyArray<Record<string, unknown>>): string {
  const kept: string[] = []
  let used = 0
  for (const entry of buildSegment(lines).reverse()) {
    const text = line(entry)
    used += text.length + 1
    if (used > INPUT_CHARS) break
    kept.unshift(text)
  }
  return kept.join('\n')
}

const list = z.array(z.string()).nullish()
const replySchema = z.object({ done: list, open: list })

/** One line each, so nothing in the answer can pose as another part of a prompt. */
const items = (raw: readonly string[] | null | undefined): string[] =>
  (raw ?? [])
    .map((s) =>
      s
        .replace(/[\s\p{Cc}]+/gu, ' ')
        .trim()
        .slice(0, ITEM_CHARS)
    )
    .filter(Boolean)
    .slice(0, ITEMS_MAX)

const section = (title: string, rows: readonly string[]): string =>
  rows.length > 0 ? `${title}:\n${rows.map((r) => `- ${r}`).join('\n')}` : ''

/** "Done" and "Open" as the prompt holds them. */
function parseSummary(stdout: string): string {
  const read = readEnvelope(stdout)
  if (!read.ok) throw new Error(read.reason)
  const reply = replySchema.safeParse(read.body)
  const text = reply.success
    ? [section('Done', items(reply.data.done)), section('Open', items(reply.data.open))]
        .filter(Boolean)
        .join('\n')
    : ''
  if (!text) throw new Error('the reply holds no summary')
  return text
}

export interface SummarizerDeps {
  binary(): Promise<string>
  promptPath: string
  /** An empty directory of its own: no project files around the call. */
  emptyDir: string
  env: NodeJS.ProcessEnv
  /** Whether sessions of this folder run on an endpoint of the operator's own, not Anthropic's. */
  ownEndpoint(folder: string | undefined): Promise<boolean>
  spawn?: typeof spawnChild
}

export interface Summarizer {
  summarize(req: SummaryRequest): Promise<string>
  /** Kill live children and refuse new work (app quit). */
  closeAll(): void
}

export function createSummarizer(deps: SummarizerDeps): Summarizer {
  const spawn = deps.spawn ?? spawnChild
  const children = new Set<SpawnedChild>()
  let closed = false

  /** One child: its stdout, or a rejection. */
  function run(bin: string, input: string, signal?: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, buildJudgeArgs(deps.promptPath), {
        cwd: deps.emptyDir,
        env: {
          ...deps.env,
          CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        priority: os.constants.priority.PRIORITY_LOW
      })
      children.add(child)
      let stdout = ''
      let stderr = ''
      const stop = (why: string): void => {
        child.kill('SIGKILL')
        settle(why)
      }
      const abort = (): void => stop('aborted')
      const timer = setTimeout(() => stop('timeout'), SUMMARY_TIMEOUT_MS)
      const settle = (error?: string): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        children.delete(child)
        if (error === undefined) resolve(stdout)
        else reject(new Error(error))
      }
      child.stdout?.on('data', (d: Buffer) => (stdout += d.toString('utf8')))
      child.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString('utf8')).slice(-500)))
      child.stdin?.on('error', () => undefined) // EPIPE when the child dies early
      child.on('error', (e) => settle(`spawn failed: ${e.message}`))
      child.on('close', (code) =>
        settle(
          code === 0 || stdout.trim() !== ''
            ? undefined
            : `exit ${code}: ${stderr.trim() || 'no output'}`
        )
      )
      signal?.addEventListener('abort', abort)
      child.stdin?.end(input)
    })
  }

  return {
    async summarize(req) {
      const tail = tailOf(req.lines)
      if (!tail) throw new Error('nothing to summarize')
      // This call goes to the default account, where such a transcript was never meant to go.
      const cwd = req.lines.map((l) => l.cwd).findLast((c) => typeof c === 'string')
      if (await deps.ownEndpoint(req.folder ?? (cwd as string | undefined))) {
        throw new Error('the folder uses its own endpoint')
      }
      const bin = await deps.binary()
      await fs.mkdir(deps.emptyDir, { recursive: true })
      if (closed) throw new Error('summarizer closed')
      // The listener below would never hear an abort that already happened.
      if (req.signal?.aborted) throw new Error('aborted')
      const input = `GOAL: ${indented(req.goal)}\n\nTRANSCRIPT:\n${tail}`
      return parseSummary(await run(bin, input, req.signal))
    },
    closeAll() {
      closed = true
      for (const c of children) c.kill('SIGKILL')
      children.clear()
    }
  }
}

// ---- what may be read -----------------------------------------------------------------------

/**
 * Whether a session's transcript may be read and sent now: Harnu knows the folder it runs in and the
 * operator has not blocked it (the folder, a folder above it, or what a symlink of it points to).
 * Asked before every read, since a folder can be blocked after a worker started.
 */
export function createTranscriptGate(deps: {
  folderOf(sessionId: string): Promise<string | undefined>
  deniedFolders(): Promise<readonly string[]>
}): (sessionId: string, folder?: string) => Promise<boolean> {
  return async (sessionId, folder) => {
    const where = folder ?? (await deps.folderOf(sessionId))
    return !!where && !(await isBlockedBy(where, await deps.deniedFolders()))
  }
}

/** Whether a blocked folder is this one, one above it, or what a symlink of it points to. */
export async function isBlockedBy(folder: string, denied: readonly string[]): Promise<boolean> {
  const home = os.homedir()
  const real = await realPathLookup([folder, ...denied], home)
  return isFolderDenied(real(folder), denied.map(real), home)
}
