/**
 * T545 F6: what an armed Codex session may do. The rules are Claude's guard's
 * (`resources/orchestrator-guard/guard.mjs`): a subagent works, the orchestrator writes only where
 * Harnu keeps its own things. Codex's hook also sees the shell and other MCP servers, so those are
 * held to the same rule.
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
const WRITE = 'orchestrator session — delegate this write (contract: docs/harnu-orchestrator.md)'

describe('who is held to it', () => {
  it('a session that is not armed is not', async () => {
    expect(await verdict('Bash', { command: 'rm -rf .' }, { session_id: 'thr-2' })).toBeNull()
  })

  it('a subagent of an armed session is not, as with Claude', async () => {
    expect(await verdict('Bash', { command: 'npm ci' }, { agent_id: 'thr-9' })).toBeNull()
  })

  it('a call that names no session is refused: nobody can say it is not armed', async () => {
    expect(await guardVerdict({ tool_name: 'Bash' }, armed)).toBeTruthy()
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
    ['a patch with no file in it', ['+x']]
  ])('is denied for %s', async (_name, lines) => {
    expect(await verdict('apply_patch', patch(...lines))).toBe(WRITE)
  })

  it('reads a path from the call’s own folder', async () => {
    const p = patch('*** Add File: .harnu/a.md', '+x')
    expect(await verdict('apply_patch', p, { cwd: `${FOLDER}/sub` })).toBe(WRITE)
    expect(await verdict('apply_patch', p, { cwd: undefined })).toBe(WRITE)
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

describe('other tools', () => {
  it.each(['mcp__harnu__create_card', 'mcp__capy__get_fleet'])('%s runs', async (tool) => {
    expect(await verdict(tool, {})).toBeNull()
  })

  it.each(['mcp__files__write_file', 'mcp__harnux__write', 'mcp__harnu'])(
    '%s is denied',
    async (tool) => {
      expect(await verdict(tool, {})).toContain('delegate this call')
    }
  )

  it.each([
    'view_image',
    'update_plan',
    'spawn_agent',
    'multi_agent_v1spawn_agent',
    'multi_agent_v1send_input',
    'list_mcp_resources'
  ])('%s runs: it reads, plans or delegates', async (tool) => {
    expect(await verdict(tool, {})).toBeNull()
  })

  it.each(['exec', 'multi_agent_v1exec', 'spawn_agents_on_disk', '', undefined])(
    '%s, a tool Harnu does not know, is denied',
    async (tool) => {
      expect(await verdict(tool as string, {})).toContain('delegate this call')
    }
  )

  it('a shell command is judged by what it runs', async () => {
    expect(await verdict('Bash', { command: 'git status --short' })).toBeNull()
    expect(await verdict('Bash', { command: 'touch src/a.ts' })).toContain('delegate this command')
    expect(await verdict('Bash', { command: 'touch .harnu/a.md' })).toBeNull()
    expect(await verdict('Bash', { command: ['ls'] })).toContain('delegate this command')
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
