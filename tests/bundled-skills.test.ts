/**
 * Canvas map S-5 — the bundled `canvas` skill (AC-10).
 *
 * The skill is listed in Settings, Skills, is on by default like `walk` (D-3), and is staged into a session
 * unless it was switched off, for everyone or for one project. The real `resources/skills/` tree is staged
 * (nothing is faked but Electron and the home directory), so a renamed skill, a missing reference file or a
 * catalog row that drifted from the description fails here.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { SKILL_DEFAULTS, parseSkillFrontmatter } from '../src/main/bundled-skills-core'
import { buildHaikuArgs } from '../src/main/haiku-autoname'
import { realTmpdir } from './helpers/tmp'

const REPO = path.resolve(import.meta.dirname, '..')
const SKILLS = path.join(REPO, 'resources', 'skills')
const CANVAS_DIR = path.join(SKILLS, 'skills', 'canvas')
const read = (...p: string[]): string => readFileSync(path.join(...p), 'utf8')
/** Collapse Prettier's line wrapping so a sentence matches whatever its breaks. */
const flat = (s: string): string => s.replace(/\s+/g, ' ')

const h = vi.hoisted(() => ({
  userDataDir: '',
  appPath: '',
  home: '',
  handlers: new Map<string, (...a: unknown[]) => unknown>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.appPath
  },
  ipcMain: {
    handle: (channel: string, fn: (...a: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    }
  }
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof os>()
  return { ...actual, homedir: (): string => h.home, default: { ...actual, homedir: () => h.home } }
})

async function load(): Promise<typeof import('../src/main/bundled-skills')> {
  vi.resetModules()
  return import('../src/main/bundled-skills')
}

beforeEach(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'canvas-skill-ud-'))
  h.home = await fs.mkdtemp(path.join(realTmpdir(), 'canvas-skill-home-'))
  h.appPath = REPO // the REAL resources/skills tree
  h.handlers.clear()
})

const inStaged = (dir: string): string => path.join(dir, 'skills', 'canvas', 'SKILL.md')

describe('the canvas skill', () => {
  it('stages the canvas skill', async () => {
    // --- on by default: a fresh install (no prefs file) stages it into a new session
    expect(SKILL_DEFAULTS.canvas).toBe(true)
    const m = await load()
    const staged = await m.stageSkillsForFolder('/repo/one')
    expect(staged, 'a fresh install stages something').not.toBeNull()
    expect(staged!.enabled).toContain('canvas')
    expect(existsSync(inStaged(staged!.dir))).toBe(true)
    const args = await m.injectBundledSkillArgs(['--resume', 'x'], '/repo/one')
    expect(args[args.indexOf('--plugin-dir') + 1]).toBe(staged!.dir)

    // --- every page SKILL.md points at travels with it
    const body = read(CANVAS_DIR, 'SKILL.md')
    const pages = [...new Set(body.match(/references\/[a-z-]+\.md/g) ?? [])]
    for (const page of pages)
      expect(existsSync(path.join(staged!.dir, 'skills', 'canvas', page)), page).toBe(true)

    // --- listed in Settings, Skills, shown on, with the description the catalog file carries
    const fm = parseSkillFrontmatter(body, 'canvas')
    expect(fm, 'canvas/SKILL.md has a readable frontmatter').not.toBeNull()
    const view = await m.readBundledSkillsView()
    expect(view.catalog.find((s) => s.name === 'canvas')?.description).toBe(fm!.description)
    expect(view.enabled.canvas).toBe(true)
    const row = /^\|\s*`canvas`\s*\|\s*(.*?)\s*\|\s*$/m.exec(read(SKILLS, 'CATALOG.md'))?.[1]
    expect(row, 'CATALOG.md has a row for canvas').toBeDefined()
    expect(flat(row!)).toBe(flat(fm!.description))
    expect(read(REPO, 'docs', 'user', 'bundled-skills.md')).toMatch(/^\|\s*`canvas`\s*\|/m)

    // --- switched off for everyone from the Settings switch: not staged
    m.registerBundledSkillsHandlers()
    await h.handlers.get('bundledSkills:setGlobal')!({}, 'canvas', false)
    expect((await m.readBundledSkillsView()).enabled.canvas).toBe(false)
    const off = await m.stageSkillsForFolder('/repo/one')
    expect(off === null || !off.enabled.includes('canvas'), 'off for everyone').toBe(true)
    expect(off !== null && existsSync(inStaged(off.dir))).toBe(false)
  })

  it('is left out of the one project that switched it off, and only of that one', async () => {
    const off = await fs.mkdtemp(path.join(realTmpdir(), 'canvas-skill-off-'))
    const other = await fs.mkdtemp(path.join(realTmpdir(), 'canvas-skill-other-'))
    await fs.writeFile(
      path.join(h.userDataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [
          {
            path: off,
            alias: 'off',
            addedAt: '2026-12-23',
            worktrees: [],
            skills: { canvas: false }
          }
        ]
      })
    )
    const m = await load()
    const there = await m.stageSkillsForFolder(off)
    expect(there === null || !there.enabled.includes('canvas')).toBe(true)
    expect((await m.stageSkillsForFolder(other))!.enabled).toContain('canvas')
  })

  it("is not handed to Harnu's own internal claude runs", () => {
    // Terminal panes get no plugin dir either (launch-argv-characterization.test.ts).
    expect(buildHaikuArgs('name this session')).not.toContain('--plugin-dir')
  })

  it('triggers on a drawing and stays quiet on charts, mockups and images', () => {
    const d = flat(parseSkillFrontmatter(read(CANVAS_DIR, 'SKILL.md'), 'canvas')!.description)
    expect(d).toContain('draw_canvas')
    for (const word of ['diagram', 'flow', 'map', 'timeline', 'board']) expect(d).toContain(word)
    expect(d).toMatch(/in any language/i)
    expect(d).toMatch(/Do NOT use for.*chart.*mockup.*image/i)
  })

  it('stays short enough to read before drawing', () => {
    expect(read(CANVAS_DIR, 'SKILL.md').split('\n').length).toBeLessThan(120)
  })
})
