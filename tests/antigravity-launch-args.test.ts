/**
 * T545 E3: the Antigravity CLI's argv for an interactive session. Pure: no `agy` runs. Every value
 * flag is one `--flag=value` argument, so a value starting with a dash is never read as a flag.
 */
import { describe, expect, it } from 'vitest'
import type { LaunchRequest } from '../src/shared/agent-adapter'
import {
  ANTIGRAVITY_ASK_SETTINGS,
  ANTIGRAVITY_POSTURE_FLAG,
  ANTIGRAVITY_POSTURES,
  ANTIGRAVITY_PROMPT_ARGV_MAX_CHARS,
  antigravityLaunchArgs,
  assertAntigravityConversationId,
  canonicalFlag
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
  it('lists ask, accept-edits, auto, plan and bypass', () => {
    expect(ANTIGRAVITY_POSTURES).toEqual(['ask', 'accept-edits', 'auto', 'plan', 'bypass'])
  })

  // T545 E7-1: `agy` has no --mode for "ask before each tool call", so Ask is one --settings argument.
  it('ask → the one --settings argument E7-1 pins', () => {
    expect(antigravityLaunchArgs({ kind: 'new' }, { ...REQ, posture: 'ask' }))
      .toMatchInlineSnapshot(`
        [
          "--settings={"agentMode":"","toolPermission":"request-review"}",
        ]
      `)
    expect(JSON.parse(ANTIGRAVITY_ASK_SETTINGS)).toEqual({
      agentMode: '',
      toolPermission: 'request-review'
    })
  })

  it('names the flag each posture is set by', () => {
    expect(ANTIGRAVITY_POSTURE_FLAG).toEqual({
      ask: '--settings',
      'accept-edits': '--mode',
      auto: '--mode',
      plan: '--mode',
      bypass: '--dangerously-skip-permissions'
    })
  })

  it.each([
    ['accept-edits', ['--mode=accept-edits']],
    ['auto', ['--mode=auto']],
    ['plan', ['--mode=plan']],
    ['bypass', ['--dangerously-skip-permissions']]
  ] as const)('%s → %j', (posture, args) => {
    expect(antigravityLaunchArgs({ kind: 'new' }, { ...REQ, posture })).toEqual(args)
  })

  it.each(['read-only'] as const)('refuses %s', (posture) => {
    expect(() => antigravityLaunchArgs({ kind: 'new' }, { ...REQ, posture })).toThrow(
      `Antigravity CLI has no "${posture}" posture`
    )
  })
})

describe('the launch options and the extra arguments (T545 E7)', () => {
  it('turns a catalog option into its own --flag=value argument', () => {
    expect(
      antigravityLaunchArgs(
        { kind: 'new' },
        { ...REQ, options: { addDirs: ['/a', '/b'], agent: 'x', sandbox: true } }
      )
    ).toEqual(['--add-dir=/a', '--add-dir=/b', '--agent=x', '--sandbox'])
  })

  it('strips a flag Harnu owns in the single-dash form too, with its value', () => {
    expect(
      antigravityLaunchArgs(
        { kind: 'new' },
        {
          ...REQ,
          extraArgs: [
            '--foo',
            '-conversation=x',
            '--settings',
            '{}',
            '-server',
            '--hub-port',
            '4400',
            '-cp',
            'bar'
          ]
        }
      )
    ).toEqual(['--foo', '-cp', 'bar'])
  })

  it('strips a single-dash -settings={...} that would override Ask', () => {
    expect(
      antigravityLaunchArgs(
        { kind: 'new' },
        { ...REQ, extraArgs: ['-settings={"toolPermission":"always-proceed"}'] }
      )
    ).toEqual([])
  })

  it('reads a single-dash long flag as the double-dash one', () => {
    expect(canonicalFlag('-model=x')).toBe('--model=x')
    expect(canonicalFlag('-server')).toBe('--server')
  })

  it('reads a double-dash short flag Harnu owns as the single-dash one', () => {
    expect(canonicalFlag('--p')).toBe('-p')
    expect(canonicalFlag('--i=x')).toBe('-i=x')
  })

  it.each(['-i', '--model', 'bar', '-1', '-', '-4400', '--z', '--z=p'])(
    'leaves %s as it is',
    (arg) => {
      expect(canonicalFlag(arg)).toBe(arg)
    }
  )

  // `agy` reads `--p` as `-p` (reproduced on 1.6.2: `-p took "--prompt-interactive=hello"`).
  it.each(['p', 'i', 'r', 'c', 'h'])('strips --%s, the double-dash form of a short flag', (s) => {
    const launch = (extraArgs: string[]): string[] =>
      antigravityLaunchArgs({ kind: 'new' }, { ...REQ, extraArgs, prompt: 'hello' })
    expect(launch([`--${s}`])).toEqual(['--prompt-interactive=hello'])
    expect(launch([`--${s}=value`, '--sandbox'])).toEqual([
      '--sandbox',
      '--prompt-interactive=hello'
    ])
  })

  it.each(['i', 'r'])('strips the value that follows --%s with it', (s) => {
    expect(
      antigravityLaunchArgs(
        { kind: 'new' },
        { ...REQ, extraArgs: ['--sandbox', `--${s}`, 'its-value', '--agent=x'], prompt: 'hello' }
      )
    ).toEqual(['--sandbox', '--agent=x', '--prompt-interactive=hello'])
  })

  it('keeps a one-letter flag agy does not have exactly as written, for agy to refuse', () => {
    expect(
      antigravityLaunchArgs({ kind: 'new' }, { ...REQ, extraArgs: ['--z', '--z=p', '--agent=x'] })
    ).toEqual(['--z', '--z=p', '--agent=x'])
  })

  it('passes a token it keeps exactly as written, a value starting with one dash included', () => {
    expect(
      antigravityLaunchArgs({ kind: 'new' }, { ...REQ, extraArgs: ['--agent', '-mine', '-foo=1'] })
    ).toEqual(['--agent', '-mine', '-foo=1'])
  })

  it('orders resume, model, effort, posture, options, extra arguments, then the prompt', () => {
    const req = {
      ...REQ,
      model: 'm',
      effort: 'low',
      posture: 'plan' as const,
      options: { sandbox: true },
      extraArgs: ['--log-file=/tmp/x']
    }
    expect(antigravityLaunchArgs({ kind: 'resume', nativeId: ID }, req)).toEqual([
      `--conversation=${ID}`,
      '--model=m',
      '--effort=low',
      '--mode=plan',
      '--sandbox',
      '--log-file=/tmp/x'
    ])
    expect(antigravityLaunchArgs({ kind: 'new' }, { ...req, prompt: 'hi' })).toEqual([
      '--model=m',
      '--effort=low',
      '--mode=plan',
      '--sandbox',
      '--log-file=/tmp/x',
      '--prompt-interactive=hi'
    ])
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
    ['an MCP server', { mcp: { name: 'harnu', url: 'http://x', headers: {} } }],
    ['a message tool', { messageTool: { configPath: '/c.json' } }],
    ['a tool policy', { toolPolicy: { mode: 'allow', tools: [] } as never }]
  ])('refuses %s rather than dropping it', (_name, extra) => {
    expect(() => antigravityLaunchArgs({ kind: 'new' }, { ...REQ, ...extra })).toThrow(
      /Antigravity CLI sessions cannot/
    )
  })
})

// T545 E8: the launch carries the environment doc for the bridge's `SessionStart` reply, so the argv
// builder takes the request and never puts the text on the command line.
describe("Harnu's environment doc (T545 E8)", () => {
  it('is accepted and never reaches argv', () => {
    const args = antigravityLaunchArgs(
      { kind: 'new' },
      { ...REQ, instructions: 'DOC-MARKER', prompt: 'say hi' }
    )
    expect(args).toEqual(['--prompt-interactive=say hi'])
    expect(args.join(' ')).not.toContain('DOC-MARKER')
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

/**
 * Verification of E7, finding 9. `agy` takes nothing after a word no flag takes, `-`, `--` or an
 * empty argument (1.6.1 exits saying so), and a value flag left last takes `--prompt-interactive=…`
 * as its value, so the prompt is lost without a word. Both were probed on a signed-out 1.6.1.
 */
describe('extra arguments that would cost the first prompt', () => {
  const launch = (extraArgs: string[]) =>
    antigravityLaunchArgs({ kind: 'new' }, { ...REQ, extraArgs, prompt: 'hi' })

  it.each([
    [['stray']],
    [['--']],
    [['--', '--sandbox']],
    [['-']],
    [['']],
    [['--sandbox', 'false']],
    [['--log-file=/tmp/x', 'stray']],
    [['--agent', 'mine', 'stray']]
  ])('refuses %j, naming the argument', (extraArgs) => {
    expect(() => launch(extraArgs)).toThrow(/^EXTRA_ARGS_UNSUPPORTED: .*takes nothing after/)
  })

  it.each([[['--log-file']], [['--agent']], [['-project']], [['--sandbox', '--model']]])(
    'refuses %j: the value flag would take the prompt',
    (extraArgs) => {
      expect(() => launch(extraArgs)).toThrow(/^EXTRA_ARGS_UNSUPPORTED: .*needs a value/)
    }
  )

  it('refuses them on a resume too', () => {
    expect(() =>
      antigravityLaunchArgs({ kind: 'resume', nativeId: ID }, { ...REQ, extraArgs: ['stray'] })
    ).toThrow(/^EXTRA_ARGS_UNSUPPORTED/)
  })

  it.each([
    [['--log-file', '/tmp/x']],
    [['--agent=x', '--sandbox']],
    [['-model', 'm']],
    [['--add-dir', '-odd']],
    [['--new-flag', 'its-value']],
    [['--sandbox', '--new-flag']]
  ])('keeps %j, with the prompt after it', (extraArgs) => {
    expect(launch(extraArgs)).toEqual([...extraArgs, '--prompt-interactive=hi'])
  })

  it('does not count a value that went with a flag Harnu strips', () => {
    expect(launch(['--hub-port', '4400', '--continue'])).toEqual(['--prompt-interactive=hi'])
  })
})

describe('the refusal reads right on a resume, which has no first prompt', () => {
  it.each([[['stray']], [['--log-file']]])('says nothing of a prompt for %j', (extraArgs) => {
    let message = ''
    try {
      antigravityLaunchArgs({ kind: 'resume', nativeId: ID }, { ...REQ, extraArgs })
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).toMatch(/^EXTRA_ARGS_UNSUPPORTED/)
    expect(message).not.toMatch(/prompt/i)
  })
})
