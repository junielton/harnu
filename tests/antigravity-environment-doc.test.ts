/**
 * T545 E8, the short document: an Antigravity session gets Harnu's own short text, not the Claude one.
 * These go through the real launch chain (`resolveAgentLaunch`, the real adapter, the real
 * `harnuPreamble`) and read the message the hook would print. They check size, words and routing, and
 * the figures and reasons the text quotes against the code that owns them, never the text itself.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const h = vi.hoisted(() => ({ userData: '', locale: 'en' }))

vi.mock('electron', () => ({
  app: { getPath: () => h.userData },
  ipcMain: { handle: vi.fn() }
}))
vi.mock('../src/main/app-locale', () => ({ appLocale: () => h.locale }))

import { resolveAgentLaunch, type AgentLaunchDeps } from '../src/main/agent-launch'
import {
  HARNU_FEATURES_DOC,
  harnuPreamble,
  writeHarnuFeaturesEnabled
} from '../src/main/harnu-features'
import { memoryLanguageLine } from '../src/main/memory-language'
import { APPROVAL_WINDOW_MS } from '../src/main/provider-approvals-core'
import { createAntigravityAdapter } from '../src/main/providers/antigravity/adapter'
import { serializeAntigravityDecision } from '../src/main/providers/antigravity/hook-events'
import {
  HARNU_LAST_RESORT_DENY,
  HARNU_UNREACHABLE_DENY
} from '../src/main/providers/antigravity/hook-script'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import type { HookSource } from '../src/main/hook-source'
import type { AdapterContext } from '../src/shared/agent-adapter'
import { realTmpdir } from './helpers/tmp'

/** The card's limit for the whole message, run-time lines included. */
const MAX_BYTES = 16_000

const ID = '16c52828-cdf5-4d3b-a5a2-6135902006f7'
const LOCALES = ['en', 'pt-BR']
const HELP = readFileSync(join(__dirname, 'fixtures/antigravity/1.5.30/help.txt'), 'utf8')

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(realTmpdir(), 'harnu-agy-short-'))
  h.userData = dir
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))
beforeEach(async () => {
  h.locale = 'en'
  await writeHarnuFeaturesEnabled(true)
})

/**
 * One launch through the host's door, with `instructions` wired as `pty.ts` and `index.ts` wire it,
 * then the session's first `SessionStart`. Returns the message the hook would print, or null.
 */
async function message(resumeNativeId?: string): Promise<string | null> {
  let text: string | null = null
  const adapter = createAntigravityAdapter({
    prober: {
      resolveCommand: async () => '/u/.local/bin/agy',
      stamp: async (b) => `${b}|1|1`,
      readVersion: async () => '1.5.30',
      runHelp: async () => HELP,
      store: { read: async () => text, write: async (t) => void (text = t) }
    },
    hooks: {
      hooksFile: join(dir, 'home', '.gemini', 'config', 'hooks.json'),
      scriptDir: join(dir, 'antigravity'),
      markerFile: join(dir, 'antigravity', 'hook-group.json'),
      endpoint: () => '/ud/hook-endpoint',
      platform: 'linux'
    },
    log: () => {}
  })
  await adapter.start({
    emit: () => {},
    log: { info: () => {}, warn: () => {}, error: () => {} }
  } as unknown as AdapterContext)
  const deps: AgentLaunchDeps = {
    hasAdapter: () => true,
    isClientEnabled: () => true,
    adapterFor: (() => adapter) as unknown as AgentLaunchDeps['adapterFor'],
    repoDisablesHooks: async () => false,
    warn: () => {},
    mintsSessionId: () => false,
    injectsInstructions: () => true
  }
  await resolveAgentLaunch(
    {
      provider: 'antigravity',
      cwd: '/w',
      harnuSessionId: 'row-1',
      instructions: (own) => harnuPreamble(own),
      ...(resumeNativeId ? { resumeNativeId } : {})
    },
    deps
  )
  const reply = (adapter as unknown as HookSource).replyTo!({
    sessionId: ID,
    event: 'SessionStart',
    harnuSessionId: 'row-1',
    body: {}
  })
  return reply === null ? null : JSON.parse(reply).injectSteps[0].systemMessage.systemMessage
}

describe("the Antigravity session's short document", () => {
  it.each(LOCALES)('the whole message is at most 16,000 bytes (%s)', async (locale) => {
    h.locale = locale
    const sent = (await message())!
    expect(Buffer.byteLength(sent, 'utf8')).toBeLessThanOrEqual(MAX_BYTES)
  })

  it('is its own text, followed by the project-memory language line', async () => {
    h.locale = 'pt-BR'
    const sent = (await message())!
    expect(sent.endsWith(`\n\n${memoryLanguageLine('pt-BR')}`)).toBe(true)
    expect(sent).not.toContain(HARNU_FEATURES_DOC.slice(0, 2000))
    expect(sent.length).toBeGreaterThan(memoryLanguageLine('pt-BR').length + 500)
  })

  it('names no Harnu verb and no Claude Code command or tool, and nothing about missions', async () => {
    const sent = (await message())!
    expect(sent).not.toMatch(/mcp__/i)
    const verbs = MCP_TOOLS.map((t) => t.name).filter((n) => new RegExp(`\\b${n}\\b`).test(sent))
    expect(verbs).toEqual([])
    for (const word of [/claude/i, /\bmissions?\b/i, /(^|\s)\/[a-z][a-z-]+:/i]) {
      expect(sent).not.toMatch(word)
    }
    for (const tool of ['AskUserQuestion', 'SendMessage', 'ListAgents', 'WebFetch', 'TodoWrite']) {
      expect(sent).not.toContain(tool)
    }
    for (const tool of ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'Agent', 'Skill']) {
      expect(sent).not.toContain(`\`${tool}\``)
    }
  })

  it('quotes the approval wait and the refusal reasons as the code has them', async () => {
    const sent = (await message())!
    expect(sent).toContain(`${APPROVAL_WINDOW_MS / 1000} seconds`)
    const denied = JSON.parse(
      serializeAntigravityDecision('PreToolUse', { permissionDecision: 'deny' })
    ).reason
    expect(sent).toContain(denied)
    expect(sent).toContain(JSON.parse(HARNU_UNREACHABLE_DENY).reason.split(',')[0])
    expect(sent).toContain(JSON.parse(HARNU_LAST_RESORT_DENY).reason.replace(/\.$/, ''))
  })

  it('is not sent with "Make sessions aware of Harnu" off', async () => {
    await writeHarnuFeaturesEnabled(false)
    expect(await message()).toBeNull()
  })

  it('is not sent on a resume', async () => {
    expect(await message(ID)).toBeNull()
  })
})

describe('what the other clients get', () => {
  it('a Claude session gets the same composition as before', () => {
    expect(harnuPreamble()).toBe(`${HARNU_FEATURES_DOC}\n\n${memoryLanguageLine('en')}`)
    expect(harnuPreamble(undefined)).toBe(harnuPreamble())
  })
})
