/**
 * Automations P4, mission step stp-12, ac-4: a prompt that names a skill nothing answers to still
 * runs, and the automation's row says "Skill not found: /name" (PRD §10, "A prompt names a skill
 * that is gone"). It is not a Needs you row.
 *
 * Staging runs at spawn, per project (a project can have its own skills), so the names that did
 * not stage are kept on that project's state; what the window is sent is only the ones the prompt
 * still names, so fixing the prompt clears the mark before the next run.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  skillsNotFound,
  stillNamed,
  withMissingSkills
} from '../../src/main/automations/skills-core'
import { needsRows } from '../../src/main/automations/needs-core'
import { parseAutomationsFile, type StoredAutomation } from '../../src/main/automations/store'
import type { FolderState } from '../../src/main/automations/types'
import { realTmpdir } from '../helpers/tmp'

const h = vi.hoisted(() => ({
  userDataDir: '',
  spawn: vi.fn(),
  staged: ['present'] as string[],
  rejected: [] as string[],
  stagingFails: false
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: (): string => h.userDataDir },
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} },
  powerMonitor: { on: (): void => {}, removeListener: (): void => {} }
}))
vi.mock('../../src/main/spawn-runner', () => ({ spawnChild: h.spawn }))
vi.mock('../../src/main/claude-cli', () => ({ resolveClaudePath: async () => '/usr/bin/claude' }))
vi.mock('../../src/main/hook-bridge', () => ({ hookSettingsBlobJson: () => null }))
vi.mock('../../src/main/bundled-skills', () => ({
  stageSkillsForTick: async (_folder: string, mentions: readonly string[]) => {
    if (h.stagingFails) throw new Error('disk full')
    const mentioned = mentions.filter((m) => h.staged.includes(m))
    return {
      staged: mentioned.length > 0 ? { dir: '/tmp/staged', enabled: [], mentioned } : null,
      rejected: mentions
        .filter((m) => h.rejected.includes(m))
        .map((mention) => ({ mention, reason: 'hooks' }))
    }
  }
}))

class FakeChild extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  kill = vi.fn()
}

function automation(folder: string, prompt: string): StoredAutomation {
  return {
    id: 'a1',
    name: 'sweep',
    enabled: true,
    subject: 'upkeep',
    origin: { by: 'operator' },
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    conditions: [],
    do: { kind: 'prompt', prompt },
    folders: [folder],
    mode: 'observe',
    model: 'haiku',
    effort: 'low',
    timeoutSeconds: 300,
    carryLastResult: false,
    ifMissed: 'skip',
    runOnBoot: false,
    notifyOn: 'silent',
    perFolder: {}
  }
}

const state = (extra: Partial<FolderState> = {}): FolderState => ({
  failureStreak: 0,
  seenKeys: [],
  ...extra
})

describe('which names were not found', () => {
  it('is every mention that did not stage, leaving out the ones refused for a reason', () => {
    expect(skillsNotFound(['present', 'gone', 'hooked'], ['present'], ['hooked'])).toEqual(['gone'])
    expect(skillsNotFound(['present'], ['present'], [])).toEqual([])
    expect(skillsNotFound([], [], [])).toEqual([])
  })

  it('shows only the names the prompt still names', () => {
    expect(stillNamed('Use /gone and /present.', ['gone'])).toEqual(['gone'])
    expect(stillNamed('Use /present only.', ['gone'])).toEqual([])
    expect(stillNamed('Use /gone.', undefined)).toEqual([])
  })

  it('writes the project state only when the set changes', () => {
    const before = state()
    expect(withMissingSkills(before, [])).toBe(before)
    const marked = withMissingSkills(before, ['gone'])
    expect(marked).toEqual(state({ missingSkills: ['gone'] }))
    expect(withMissingSkills(marked, ['gone'])).toBe(marked)
    expect(withMissingSkills(marked, [])).toEqual(state())
  })

  it('survives a restart, and a hand-edited value that is not a list of names is dropped', () => {
    const a = automation('/w/x', 'Use /gone.')
    const file = (missingSkills: unknown): string =>
      JSON.stringify({
        version: 1,
        automations: [{ ...a, perFolder: { '/w/x': { ...state(), missingSkills } } }]
      })
    const read = (missingSkills: unknown) =>
      parseAutomationsFile(file(missingSkills)).state.automations[0].perFolder['/w/x']
    expect(read(['gone']).missingSkills).toEqual(['gone'])
    expect(read('gone').missingSkills).toBeUndefined()
    expect(read([1, 'gone']).missingSkills).toBeUndefined()
    expect(read([]).missingSkills).toBeUndefined()
  })

  it('is no Needs you row', () => {
    const a = {
      ...automation('/w/x', 'Use /gone.'),
      perFolder: { '/w/x': state({ missingSkills: ['gone'] }) }
    }
    expect(needsRows({ automations: [a], now: 0 })).toEqual([])
  })
})

describe('in the app', () => {
  let stop: (() => void) | null = null
  afterEach(() => {
    stop?.()
    stop = null
    h.staged = ['present']
    h.rejected = []
    h.stagingFails = false
  })

  async function boot(prompt: string) {
    h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-skill-'))
    const folder = path.join(h.userDataDir, 'www')
    await fs.mkdir(folder)
    await fs.writeFile(
      path.join(h.userDataDir, 'automations.json'),
      JSON.stringify({ version: 1, automations: [automation(folder, prompt)] })
    )
    vi.resetModules()
    h.spawn.mockReset()
    h.spawn.mockImplementation(() => new FakeChild())
    const shell = await import('../../src/main/scheduler-shell')
    shell.registerScheduler(() => null, { dispatch: vi.fn(async () => ({})) } as never)
    stop = shell.stopSchedulerTicker
    await shell.whenSchedulerLoaded()
    await shell.listWorkersForAgent()
    const project = async (): Promise<FolderState> =>
      (await shell.readAutomations()).automations[0].perFolder[folder]
    return { shell, folder, project }
  }

  it('starts the run, and keeps the name that did not stage on that project', async () => {
    const { shell, folder, project } = await boot('Use /present, then /gone.')
    await shell.runAutomationNow('a1')
    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(1))
    expect((h.spawn.mock.calls[0][2] as { cwd: string }).cwd).toBe(folder)
    await vi.waitFor(async () => expect((await project()).missingSkills).toEqual(['gone']))
  })

  it('clears the mark on the next run once the skill stages', async () => {
    const { shell, project } = await boot('Use /gone.')
    await shell.runAutomationNow('a1')
    await vi.waitFor(async () => expect((await project()).missingSkills).toEqual(['gone']))
    const child = h.spawn.mock.results[0].value as FakeChild
    child.stdout.emit('data', JSON.stringify({ type: 'result', result: 'ok' }))
    child.emit('exit', 0)
    await new Promise((r) => setTimeout(r, 50))
    h.staged = ['gone']
    await shell.runAutomationNow('a1')
    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(2))
    await vi.waitFor(async () => expect((await project()).missingSkills).toBeUndefined())
  })

  it('marks nothing when staging itself failed, and still runs', async () => {
    h.stagingFails = true
    const { shell, project } = await boot('Use /gone.')
    await shell.runAutomationNow('a1')
    await vi.waitFor(() => expect(h.spawn).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 50))
    expect((await project()).missingSkills).toBeUndefined()
  })
})
