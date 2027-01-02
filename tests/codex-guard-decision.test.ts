/**
 * T545 F6: what an armed Codex session may do. The rules are Claude's guard's
 * (`resources/orchestrator-guard/guard.mjs`): a subagent works, the orchestrator edits files only where
 * Harnu keeps its own things, and only the edit tool is judged. Codex's is `apply_patch`.
 */
import { describe, expect, it } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error the guard is a plain script with no types
import { decide, isAllowedSurface as claudeAllows } from '../resources/orchestrator-guard/guard.mjs'
import { guardVerdict, isAllowedSurface } from '../src/main/providers/codex/guard'

const FOLDER = '/work/example-web'
const armed = async (address: string): Promise<string | null> =>
  address === 'codex:thr-1' ? FOLDER : null

const call = (
  tool_name: string,
  tool_input: unknown,
  over: Record<string, unknown> = {}
): Record<string, unknown> => ({
  session_id: 'thr-1',
  cwd: FOLDER,
  hook_event_name: 'PreToolUse',
  tool_name,
  tool_input,
  ...over
})
const verdict = (...a: Parameters<typeof call>): Promise<string | null> =>
  guardVerdict(call(...a), armed)
const patch = (...lines: string[]): { command: string } => ({
  command: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')
})
const OUTSIDE = patch('*** Add File: a.md', '+x')
const WRITE = 'orchestrator session — delegate this write (contract: docs/harnu-orchestrator.md)'

describe('who is held to it', () => {
  it('a session that is not armed is not', async () => {
    expect(await verdict('apply_patch', OUTSIDE, { session_id: 'thr-2' })).toBeNull()
  })

  it('a subagent of an armed session is not, as with Claude', async () => {
    expect(await verdict('apply_patch', OUTSIDE, { agent_id: 'thr-9' })).toBeNull()
  })

  it('a patch that names no session is denied: nobody can say it is not armed', async () => {
    expect(await verdict('apply_patch', OUTSIDE, { session_id: undefined })).toBe(WRITE)
  })
})

describe('apply_patch', () => {
  it('is denied outside .harnu/, with the reason Claude’s guard gives', async () => {
    const reason = await verdict(
      'apply_patch',
      patch('*** Update File: src/a.ts', '@@', '-a', '+b')
    )
    expect(reason).toBe(WRITE)
    const claude = decide(
      { session_id: 's', cwd: FOLDER, tool_name: 'Edit', tool_input: { file_path: 'src/a.ts' } },
      { s: { folder: FOLDER } }
    )
    expect(reason).toBe(claude.reason)
  })

  it('runs when every file it touches is in an allowed place', async () => {
    expect(
      await verdict(
        'apply_patch',
        patch('*** Add File: .harnu/a.md', '+x', `*** Delete File: ${FOLDER}/.harnu/b.md`)
      )
    ).toBeNull()
    expect(
      await verdict('apply_patch', patch('*** Add File: /tmp/claude-501/x.md', '+x'))
    ).toBeNull()
  })

  it.each([
    ['one of two files', ['*** Add File: .harnu/a.md', '+x', '*** Add File: b.md', '+x']],
    ['a move out', ['*** Update File: .harnu/a.md', '*** Move to: src/a.md', '@@', '-a', '+b']],
    ['a path that climbs out', ['*** Add File: .harnu/../src/a.md', '+x']],
    [
      'a header with space before it',
      ['*** Add File: .harnu/a.md', '+x', '  *** Delete File: b.md']
    ],
    ['a carriage return in a path', ['*** Add File: .harnu/k\r/../../a.md', '+x']],
    ['a line separator in a path', ['*** Add File: .harnu/k\u2028/../../a.md', '+x']],
    ['a paragraph separator in a path', ['*** Add File: .harnu/k\u2029/../../a.md', '+x']],
    ['a path Codex reads with a space before it', ['*** Add File:  /tmp/claude-501/a.md', '+x']],
    [
      'a header after the byte Codex trims and JavaScript does not',
      ['*** Add File: .harnu/a.md', '+x', '\u0085*** Delete File: b.md']
    ],
    [
      'a header right after an update',
      ['*** Update File: .harnu/a.md', '@@', '-a', '+b', '*** Delete File: b.md  ']
    ],
    [
      'a header with space before it, once an added file ended the update',
      [
        '*** Update File: .harnu/a.md',
        '@@',
        '-a',
        '+b',
        '*** Add File: .harnu/c.md',
        '+x',
        ' *** Delete File: b.txt'
      ]
    ],
    [
      'a header with space before it, once a deleted file ended the update',
      [
        '*** Update File: .harnu/a.md',
        '@@',
        '-a',
        '+b',
        '*** Delete File: .harnu/c.md',
        ' *** Delete File: b.txt'
      ]
    ],
    ['a patch with no file in it', ['+x']]
  ])('is denied for %s', async (_name, lines) => {
    expect(await verdict('apply_patch', patch(...lines))).toBe(WRITE)
  })

  it('a file under .harnu/ may quote a patch, as context, added or removed', async () => {
    const quoted = '*** Update File: src/a.ts'
    for (const line of [` ${quoted}`, `+${quoted}`, `-${quoted}`, ` ${quoted}\r`]) {
      const update = patch('*** Update File: .harnu/a.md', '@@', line, '-a', '+b')
      expect(await verdict('apply_patch', update)).toBeNull()
    }
    expect(
      await verdict('apply_patch', patch('*** Add File: .harnu/a.md', `+${quoted}`))
    ).toBeNull()
  })

  it('takes lines that end in a carriage return', async () => {
    const crlf = {
      command: patch('*** Add File: .harnu/a.md', '+x').command.replace(/\n/g, '\r\n')
    }
    expect(await verdict('apply_patch', crlf)).toBeNull()
  })

  it('reads a path from the call’s own folder', async () => {
    const p = patch('*** Add File: .harnu/a.md', '+x')
    expect(await verdict('apply_patch', p, { cwd: `${FOLDER}/sub` })).toBe(WRITE)
    expect(await verdict('apply_patch', p, { cwd: undefined })).toBe(WRITE)
  })

  it('is denied when its path is relative and the call names no folder, even where the root would make it fit', async () => {
    const fromRoot = patch(`*** Add File: ${FOLDER.slice(1)}/.harnu/a.md`, '+x')
    expect(await verdict('apply_patch', fromRoot, { cwd: undefined })).toBe(WRITE)
    const absolute = patch(`*** Add File: ${FOLDER}/.harnu/a.md`, '+x')
    expect(await verdict('apply_patch', absolute, { cwd: undefined })).toBeNull()
  })

  it('is denied when it has no text, or writes on another machine', async () => {
    expect(await verdict('apply_patch', {})).toBe(WRITE)
    expect(
      await verdict('apply_patch', patch('*** Add File: .harnu/a.md', '+x'), {
        tool_target_is_remote: true
      })
    ).toBe(WRITE)
  })
})

describe('when Harnu cannot read who is armed', () => {
  const damaged = async (): Promise<string | null> => {
    throw new SyntaxError('Unexpected end of JSON input')
  }
  const ask = (...a: Parameters<typeof call>): Promise<string | null> =>
    guardVerdict(call(...a), damaged)

  it('a patch is denied, and the reason says what is wrong and how to mend it', async () => {
    const reason = await ask('apply_patch', OUTSIDE)
    expect(reason).toContain('orchestrator-guard/armed.json')
    expect(reason).toContain('Delete')
  })

  it('what is not judged goes on, and so does a patch in a place open to every session', async () => {
    expect(await ask('Bash', { command: 'touch a' })).toBeNull()
    expect(await ask('apply_patch', OUTSIDE, { agent_id: 'thr-9' })).toBeNull()
    expect(await ask('apply_patch', patch('*** Add File: /tmp/claude-501/x.md', '+x'))).toBeNull()
  })
})

describe('everything else goes on, as with Claude, whose guard sees only the edit tools', () => {
  it.each<[string, unknown]>([
    ['Bash', { command: 'touch src/a.ts' }],
    ['Bash', { command: 'npm test' }],
    ['mcp__files__write_file', { path: 'src/a.ts' }],
    ['mcp__harnu__create_card', {}],
    ['spawn_agent', { message: 'x' }],
    ['view_image', {}]
  ])('%s %j', async (tool, input) => {
    expect(await verdict(tool, input)).toBeNull()
  })
})

describe('the allowed places are Claude’s guard’s', () => {
  const memory = join(homedir(), '.claude/projects/-work-example-web/memory')
  it.each([
    `${FOLDER}/.harnu`,
    `${FOLDER}/.harnu/memory/hot.md`,
    `${FOLDER}/.capy/a`,
    `${FOLDER}/.harnux/a`,
    `${FOLDER}/src/.harnu/a`,
    `${FOLDER}/a`,
    '/tmp/claude-501/a',
    '/tmp/claude-501',
    '/tmp/claude',
    '/tmp/other/claude-1/a',
    memory,
    `${memory}/MEMORY.md`,
    join(homedir(), '.claude/projects/x/other'),
    '/'
  ])('%s', (path) => {
    expect(isAllowedSurface(path, FOLDER)).toBe(claudeAllows(path, FOLDER))
  })
})
