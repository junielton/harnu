/**
 * T545 E3: the Antigravity CLI's argv for an interactive session. Pure: no `agy` runs. Every value
 * flag is one `--flag=value` argument, so a value starting with a dash is never read as a flag.
 */
import { describe, expect, it } from 'vitest'
import type { LaunchRequest } from '../src/shared/agent-adapter'
import {
  ANTIGRAVITY_POSTURES,
  ANTIGRAVITY_PROMPT_ARGV_MAX_CHARS,
  antigravityLaunchArgs,
  assertAntigravityConversationId
} from '../src/main/providers/antigravity/launch-args'

const ID = '16c52828-cdf5-4d3b-a5a2-6135902006f7'
const REQ: LaunchRequest = { harnuSessionId: 'row-1', cwd: '/w' }

describe('a new session', () => {
  it('takes no flag at all when nothing is asked', () => {
    expect(antigravityLaunchArgs({ kind: 'new' }, REQ)).toEqual([])
  })

  it('puts model, effort, posture and then the first prompt, each as one argument', () => {
    expect(
      antigravityLaunchArgs(
        { kind: 'new' },
        { ...REQ, model: 'gemini-3', effort: 'high', posture: 'accept-edits', prompt: 'say hi' }
      )
    ).toEqual([
      '--model=gemini-3',
      '--effort=high',
      '--mode=accept-edits',
      '--prompt-interactive=say hi'
    ])
  })

  it('keeps a prompt or a model that starts with a dash inside its own argument', () => {
    expect(
      antigravityLaunchArgs({ kind: 'new' }, { ...REQ, model: '--x', prompt: '--help me' })
    ).toEqual(['--model=--x', '--prompt-interactive=--help me'])
  })

  it('refuses a native id: agy names a new conversation itself', () => {
    expect(() => antigravityLaunchArgs({ kind: 'new' }, { ...REQ, nativeId: ID })).toThrow(
      /names its own/
    )
  })
})

describe('postures', () => {
  it('lists accept-edits, auto, plan and bypass (ask waits for E4)', () => {
    expect(ANTIGRAVITY_POSTURES).toEqual(['accept-edits', 'auto', 'plan', 'bypass'])
  })

  it.each([
    ['accept-edits', ['--mode=accept-edits']],
    ['auto', ['--mode=auto']],
    ['plan', ['--mode=plan']],
    ['bypass', ['--dangerously-skip-permissions']]
  ] as const)('%s → %j', (posture, args) => {
    expect(antigravityLaunchArgs({ kind: 'new' }, { ...REQ, posture })).toEqual(args)
  })

  it.each(['ask', 'read-only'] as const)('refuses %s', (posture) => {
    expect(() => antigravityLaunchArgs({ kind: 'new' }, { ...REQ, posture })).toThrow(
      `Antigravity CLI has no "${posture}" posture`
    )
  })
})

describe('effort', () => {
  it.each(['none', 'low', 'medium', 'high', 'xhigh', 'max'])('takes %s', (effort) => {
    expect(antigravityLaunchArgs({ kind: 'new' }, { ...REQ, effort })).toEqual([
      `--effort=${effort}`
    ])
  })

  it('refuses a level agy does not list', () => {
    expect(() => antigravityLaunchArgs({ kind: 'new' }, { ...REQ, effort: 'ultra' })).toThrow(
      /no "ultra" effort/
    )
  })
})

describe('the first prompt budget', () => {
  it('is 24,000 characters, as Copilot', () => {
    expect(ANTIGRAVITY_PROMPT_ARGV_MAX_CHARS).toBe(24_000)
  })

  it('takes a prompt of exactly the budget', () => {
    const prompt = 'x'.repeat(ANTIGRAVITY_PROMPT_ARGV_MAX_CHARS)
    expect(antigravityLaunchArgs({ kind: 'new' }, { ...REQ, prompt })).toEqual([
      `--prompt-interactive=${prompt}`
    ])
  })

  it('refuses one character more with PROMPT_TOO_LARGE', () => {
    const prompt = 'x'.repeat(ANTIGRAVITY_PROMPT_ARGV_MAX_CHARS + 1)
    expect(() => antigravityLaunchArgs({ kind: 'new' }, { ...REQ, prompt })).toThrow(
      /^PROMPT_TOO_LARGE: /
    )
  })
})

describe('a resume', () => {
  it('names the conversation as one argument, before the other flags', () => {
    expect(
      antigravityLaunchArgs({ kind: 'resume', nativeId: ID }, { ...REQ, posture: 'plan' })
    ).toEqual([`--conversation=${ID}`, '--mode=plan'])
  })

  it('refuses a prompt until E4 shows a resumed session takes one, rather than dropping it', () => {
    expect(() =>
      antigravityLaunchArgs({ kind: 'resume', nativeId: ID }, { ...REQ, prompt: 'go on' })
    ).toThrow(/^RESUME_PROMPT_UNSUPPORTED: /)
  })

  it('refuses an id that is not a conversation id', () => {
    expect(() => antigravityLaunchArgs({ kind: 'resume', nativeId: '--help' }, REQ)).toThrow(
      /not a conversation id/
    )
    expect(() => assertAntigravityConversationId('abc')).toThrow()
    expect(() => assertAntigravityConversationId(ID)).not.toThrow()
  })
})

describe('what E3 does not wire', () => {
  it.each([
    ['instructions', { instructions: 'doc' }],
    ['an MCP server', { mcp: { name: 'harnu', url: 'http://x', headers: {} } }],
    ['a message tool', { messageTool: { configPath: '/c.json' } }],
    ['a tool policy', { toolPolicy: { mode: 'allow', tools: [] } as never }]
  ])('refuses %s rather than dropping it', (_name, extra) => {
    expect(() => antigravityLaunchArgs({ kind: 'new' }, { ...REQ, ...extra })).toThrow(
      /Antigravity CLI sessions cannot/
    )
  })
})

describe('standalone (T545 E6, plan E6-2)', () => {
  it('puts --no-server first on a new session', () => {
    expect(
      antigravityLaunchArgs({ kind: 'new' }, { ...REQ, model: 'm' }, { standalone: true })
    ).toEqual(['--no-server', '--model=m'])
  })

  it('puts --no-server before --conversation on a resume', () => {
    expect(
      antigravityLaunchArgs({ kind: 'resume', nativeId: ID }, REQ, { standalone: true })
    ).toEqual(['--no-server', `--conversation=${ID}`])
  })

  it('passes no --no-server unless asked', () => {
    expect(antigravityLaunchArgs({ kind: 'new' }, REQ)).toEqual([])
    expect(antigravityLaunchArgs({ kind: 'new' }, REQ, { standalone: false })).toEqual([])
  })
})
