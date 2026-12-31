import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { headlessArgv, headlessFlag } from '../src/main/claude-headless'

describe('headlessArgv layout', () => {
  it('prompt on stdin: -p, model, flags', () => {
    expect(headlessArgv({ model: 'haiku', prompt: { at: 'stdin' } })).toEqual([
      '-p',
      '--model',
      'haiku'
    ])
  })

  it('prompt after -p, before the model', () => {
    expect(
      headlessArgv({
        model: 'haiku',
        prompt: { at: 'print', text: '/usage' },
        flags: headlessFlag.appendSystemPrompt('SYS')
      })
    ).toEqual(['-p', '/usage', '--model', 'haiku', '--append-system-prompt', 'SYS'])
  })

  it('prompt last, after --, with effort and flags in the given order', () => {
    expect(
      headlessArgv({
        model: 'opus',
        effort: 'high',
        prompt: { at: 'end', text: '--not-a-flag' },
        flags: [...headlessFlag.outputFormat('json'), ...headlessFlag.tools(['Read', 'Grep'])]
      })
    ).toEqual([
      '-p',
      '--model',
      'opus',
      '--effort',
      'high',
      '--output-format',
      'json',
      '--tools',
      'Read,Grep',
      '--',
      '--not-a-flag'
    ])
  })

  it('an empty tools list is an empty value, which loads no tool', () => {
    expect(headlessFlag.tools([])).toEqual(['--tools', ''])
  })
})

describe('one headless entry point', () => {
  // `claude-args.ts` builds the INTERACTIVE launch (PTY sessions), not a headless run, and stays
  // out of this rule until T545 Track C. The Claude contract (T545 C7) lists the flags as declared
  // usage, data the probe and the drift watcher compare with `--help`; it builds no argv. The
  // Copilot contract (T545 D1) is the same kind of data, and Copilot's launch argv
  // (`launch-args.ts`) is another CLI's interactive launch, like `claude-args.ts`. Copilot's tick
  // argv (`headless-args.ts`, T545 D6) is another CLI's headless run, behind its own adapter.
  const ALLOWED = new Set([
    'src/main/claude-headless.ts',
    'src/main/claude-args.ts',
    'src/main/providers/claude/contract/contract.ts',
    'src/main/providers/copilot/contract/contract.ts',
    // T545 E2: Antigravity's contract is the same kind of declared-usage data; it builds no argv.
    'src/main/providers/antigravity/contract/contract.ts',
    'src/main/providers/copilot/launch-args.ts',
    // T545 E3: Antigravity's interactive launch argv, like Copilot's.
    'src/main/providers/antigravity/launch-args.ts',
    'src/main/providers/copilot/headless-args.ts',
    // T545 F9: Codex's headless argv and the declared usage it is checked against, like Copilot's.
    'src/main/providers/codex/headless-args.ts',
    'src/main/providers/codex/contract/contract.ts',
    // T545 D5: Copilot's launch catalog reserves its own --output-format so extra arguments drop it.
    'src/main/providers/copilot/launch-catalog.ts',
    // T545 E7: Antigravity's, for the same reason.
    'src/main/providers/antigravity/launch-catalog.ts',
    // T545 F8: Codex's reserves `--model`: the model goes with the thread, not on the command line.
    'src/main/providers/codex/launch-catalog.ts'
  ])

  it('no other main-process file spells the headless model/effort/output flags', () => {
    const files = execFileSync('git', ['ls-files', 'src/main'], { encoding: 'utf8' })
      .split('\n')
      .filter((f) => f.endsWith('.ts') && !ALLOWED.has(f))
    const offenders = files.filter((f) =>
      /['"`](--model|--effort|--output-format)['"`]/.test(readFileSync(f, 'utf8'))
    )
    expect(offenders).toEqual([])
  })
})
