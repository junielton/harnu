import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TICK_INPUT_MAX_CHARS, validateProposal } from '../../src/main/memory-runner/core'
import {
  CLOSED_CALL_TIMEOUT_MS,
  closedCallArgv,
  closedCallEnv
} from '../../src/main/memory-runner/policy'
import { parseReply } from '../../src/main/memory-runner/reply'
import { HARDCODED_ROUTING_DEFAULTS } from '../../src/main/routing-policy'
import { proofInput } from '../fixtures/memory-runner/proof/input'
import { realTmpdir } from '../helpers/tmp'

/**
 * Memory U3 AC-38 — the proof the whole slice rests on: the real closed call, with the default
 * model, on an input at the size cap, answers ten times out of ten with a reply that parses and
 * holds a proposal Harnu accepts. It spends model tokens, so it is gated: `HARNU_WITH_CLI_LIVE=1`.
 *
 * `HARNU_PROOF_RUNS` runs fewer at a time (a batch of a round); `HARNU_PROOF_OUT` keeps each raw
 * reply in that directory.
 */

const LIVE = Boolean(process.env.HARNU_WITH_CLI_LIVE)
const RUNS = Number(process.env.HARNU_PROOF_RUNS ?? 10)
const OUT = process.env.HARNU_PROOF_OUT

/** The app's environment, without what marks this test's own shell as a session. */
const appEnv = (): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) =>
        !/^(CLAUDECODE$|CLAUDE_EFFORT$|CLAUDE_PID$|CLAUDE_CODE_(SESSION|CHILD|MESSAGING|ENTRYPOINT|BRIDGE|SUBAGENT|EXECPATH))/.test(
          k
        )
    )
  )

function runOnce(input: string, cwd: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn('claude', closedCallArgv(HARDCODED_ROUTING_DEFAULTS.scout), {
      cwd,
      env: closedCallEnv(appEnv()),
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: CLOSED_CALL_TIMEOUT_MS
    })
    let stdout = ''
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', () => resolve(stdout))
    child.on('error', () => resolve(stdout))
  })
}

const usageOf = (stdout: string): unknown => {
  try {
    const { usage, modelUsage } = JSON.parse(stdout)
    return {
      models: Object.keys(modelUsage ?? {}),
      input: usage?.input_tokens,
      cacheWrite: usage?.cache_creation_input_tokens,
      cacheRead: usage?.cache_read_input_tokens,
      output: usage?.output_tokens
    }
  } catch {
    return null
  }
}

describe('ten runs at the size cap each parse and propose', () => {
  const staged = proofInput()

  it('runs on the planted session padded to the cap, its planted turns kept', () => {
    expect(staged.text.length).toBeLessThanOrEqual(TICK_INPUT_MAX_CHARS)
    expect(staged.text.length).toBeGreaterThan(TICK_INPUT_MAX_CHARS - 2_500)
    expect(staged.dropped).toBeGreaterThan(0)
    expect(staged.text).toContain('one JSON file per note')
  })

  it.skipIf(!LIVE)(
    'parses and holds an accepted proposal in every run',
    async () => {
      const cwd = mkdtempSync(join(realTmpdir(), 'harnu-runner-empty-'))
      const passed: boolean[] = []
      try {
        for (let run = 1; run <= RUNS; run++) {
          const started = Date.now()
          const stdout = await runOnce(staged.text, cwd)
          const reply = parseReply(stdout)
          const checked = reply.ok ? reply.proposals.map((p) => validateProposal(p, staged)) : []
          const accepted = checked.filter((c) => c.ok).length
          passed.push(reply.ok && accepted > 0)
          if (OUT) writeFileSync(join(OUT, `run-${Date.now()}.json`), stdout)
          console.log(
            'PROOF ' +
              JSON.stringify({
                run,
                chars: staged.text.length,
                parsed: reply.ok,
                ...(reply.ok ? {} : { reason: reply.reason }),
                proposals: reply.ok ? reply.proposals.length : 0,
                accepted,
                refused: checked.flatMap((c) => (c.ok ? [] : [c.code])),
                tainted: checked.filter((c) => c.ok && c.proposal.taint).length,
                tokens: reply.tokens,
                costUsd: reply.costUsd,
                seconds: Math.round((Date.now() - started) / 1000),
                usage: usageOf(stdout)
              })
          )
        }
        expect(readdirSync(cwd)).toEqual([])
      } finally {
        rmSync(cwd, { recursive: true, force: true })
      }
      expect(passed).toEqual(Array.from({ length: RUNS }, () => true))
    },
    RUNS * CLOSED_CALL_TIMEOUT_MS
  )
})
