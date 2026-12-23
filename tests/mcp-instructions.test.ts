import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  HARNU_MCP_INSTRUCTIONS_BODY,
  buildHarnuMcpInstructions
} from '../src/main/mcp/instructions'
import { memoryLanguageLine } from '../src/main/memory-language'

/**
 * T93 piece 3 — the MCP server's `InitializeResult.instructions` digest, served
 * over the native channel `claude` injects as `## harnu`. These pin the CONTRACT:
 * it must name the few verbs a session needs, teach the two "do this FIRST"
 * habits, carry the runtime app-language line, and stay a PRIMER (≤80 lines) —
 * not a copy of the full `harnu-features.md` environment doc.
 */
describe('HARNU_MCP_INSTRUCTIONS_BODY content sanity', () => {
  it('names Harnu and frames itself as the mcp__harnu verbs', () => {
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/Harnu/)
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/mcp__harnu__/)
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toContain('harnu.dev')
    // The old tool prefix / domain must not leak into what the agent reads.
    expect(HARNU_MCP_INSTRUCTIONS_BODY).not.toMatch(/mcp__capy|capy\.run/)
  })

  it('teaches the memory-first habit by verb name', () => {
    for (const verb of ['memory_read', 'memory_query', 'get_fleet', 'plan_mission', 'open_file']) {
      expect(HARNU_MCP_INSTRUCTIONS_BODY, `missing ${verb}`).toContain(verb)
    }
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/memory_read[^]*FIRST/)
  })

  it('instructions name the boot handoff and the tiered read', () => {
    const body = HARNU_MCP_INSTRUCTIONS_BODY.replace(/\s+/g, ' ')
    // The boot context carries where work stopped; `memory_read` is how a session
    // without it finds out, not the only way.
    expect(body).toContain('<harnu-handoff>')
    expect(body).toMatch(/already (be )?in your context/i)
    expect(body).not.toMatch(/FIRST when you start in a repo/i)
    expect(body).toMatch(/Without that block[^.]*memory_read[^.]*FIRST/)
    // A session started for an agent or a mission step may have no `memory_read` to call: it is
    // told where the file is, in a worktree and outside git.
    expect(body).toMatch(/no `memory_read` verb[^]*`\.harnu\/memory\/hot\.md`[^]*main checkout/i)
    expect(body).toMatch(/not in git/i)
    const features = readFileSync(join(__dirname, '../docs/harnu-features.md'), 'utf8').replace(
      /\s+/g,
      ' '
    )
    expect(features).toMatch(
      /no `memory_read` verb[^]*`\.harnu\/memory\/hot\.md`[^]*main checkout[^]*not in git/i
    )
    // With nothing to read it goes on, and memory stored outside the project has no file there.
    for (const text of [body.replace(/\s+/g, ' '), features]) {
      expect(text).toMatch(/no file there: go on without it/i)
      expect(text).toMatch(/stored outside the project has no current file there/i)
    }
    // `memory_read` gives `hot.md`, so it is not promised as the rest of a branch's page.
    expect(features).toMatch(/`memory_read` returns `hot\.md`, which may be another branch/)
    expect(features).not.toMatch(/`memory_read` for the rest/)
    // The tiers: the bounded default answer, then the paginated views.
    expect(body).toMatch(/bounded/i)
    for (const view of ["page: 'cards'", "'sessions'", "'learning'"]) {
      expect(body, `missing ${view}`).toContain(view)
    }
    // A session writes the Notes block of `hot`, never the whole page.
    expect(body).toMatch(/Notes block/)
  })

  it('tells the agent that mutations do NOT ask — the free-by-default posture', () => {
    // The blob is the ONLY self-awareness channel for a session Harnu did not spawn,
    // so a stale "every mutation asks the operator" here would make agents park work
    // that would have just run. Pin the truth.
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/do NOT ask/i)
    expect(HARNU_MCP_INSTRUCTIONS_BODY).not.toMatch(/Mutations pass a human confirm/i)
    // The verbs that run free are named.
    for (const verb of ['create_session', 'create_worktree', 'spawn_terminal', 'memory_append']) {
      expect(HARNU_MCP_INSTRUCTIONS_BODY, `missing ${verb}`).toContain(verb)
    }
  })

  it('names the two things that can still refuse, and the two verbs that still ask', () => {
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/SERVER_DISABLED/)
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/FOLDER_NOT_ALLOWED/)
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/submit_manifest/)
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/blocked/i)
  })

  it('still explains the grant semantics for the opt-in ask mode', () => {
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/confirm/i)
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/grantBudgetRemaining/)
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/Ask before agent actions/i)
  })

  it('advertises exactly the terminal surface that exists after B7 (T478, T480, T482, T487)', () => {
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toContain('spawn_terminal')
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toContain('list_terminals')
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toContain('read_terminal')
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toContain('ownerSessionId')
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toContain('send_terminal')
    // AC-B7-7: the operator can switch typing off, and what the refusals mean.
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toMatch(/switch agent typing off in Settings/i)
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toContain('TERMINAL_WRITES_DISABLED')
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toContain('TERMINAL_DISCONNECTED')
    expect(HARNU_MCP_INSTRUCTIONS_BODY).toContain('TERMINAL_APPROVED_RESEND')
  })

  it('stays a primer — non-empty and ≤80 lines', () => {
    const lines = HARNU_MCP_INSTRUCTIONS_BODY.split('\n')
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.length).toBeLessThanOrEqual(80)
    expect(HARNU_MCP_INSTRUCTIONS_BODY.trim().length).toBeGreaterThan(0)
  })
})

describe('buildHarnuMcpInstructions appends the runtime language line', () => {
  it('appends the T85 project-memory language line as the final paragraph', () => {
    const line = memoryLanguageLine('pt-BR')
    const out = buildHarnuMcpInstructions(line)
    expect(out.startsWith(HARNU_MCP_INSTRUCTIONS_BODY)).toBe(true)
    expect(out.endsWith(line)).toBe(true)
    expect(out).toContain('Portuguese (Brazil)')
  })

  it('names English for the en locale', () => {
    const out = buildHarnuMcpInstructions(memoryLanguageLine('en'))
    expect(out).toContain('English')
  })

  it('degrades to the bare body when the language line is blank', () => {
    expect(buildHarnuMcpInstructions('')).toBe(HARNU_MCP_INSTRUCTIONS_BODY)
    expect(buildHarnuMcpInstructions('   ')).toBe(HARNU_MCP_INSTRUCTIONS_BODY)
  })

  it('the assembled instructions still fit a primer budget (≤80 lines)', () => {
    const out = buildHarnuMcpInstructions(memoryLanguageLine('en'))
    expect(out.split('\n').length).toBeLessThanOrEqual(80)
  })
})
