/**
 * T624 S-3 — the one read-only exception of the Markdown read gate: a memory page of a known
 * folder's CENTRAL memory, so a node of the memory graph can open its page. Real git repos under a
 * tmp dir; only the list of known folders is stood in for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({
  roots: [] as string[],
  userData: '',
  overrides: {} as Record<string, { mode: 'central'; root: string } | { mode: 'in-project' }>,
  overrideReads: [] as string[],
  handlers: new Map<string, (e: unknown, args: unknown) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  app: { getPath: (): string => h.userData, isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (e: unknown, args: unknown) => Promise<unknown>): void => {
      h.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../src/main/user-projects', async (original) => ({
  ...(await original<typeof import('../src/main/user-projects')>()),
  // A per-project override lives in the folder's record, as in `projects.json`.
  readUserProjects: async () => ({
    projects: h.roots.map((p) => ({ path: p, memoryOverride: h.overrides[p] }))
  }),
  getUserProjectMemoryOverride: async (checkout: string) => {
    h.overrideReads.push(checkout)
    return h.overrides[checkout]
  }
}))
vi.mock('../src/main/claude-reader', async (original) => ({
  ...(await original<typeof import('../src/main/claude-reader')>()),
  scanFolders: async (): Promise<unknown[]> => []
}))

import { readMarkdownFile, markdownGate } from '../src/main/markdown-read'
import { writeMarkdownFile } from '../src/main/markdown-write'
import { notifyMarkdownChanged } from '../src/main/markdown-watch'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import type { CommandBridge } from '../src/main/command-bridge'
import { registerMemoryReadHandlers } from '../src/main/memory-ipc'
import { writeGlobalMemoryConfig } from '../src/main/memory-location'
import { centralMemoryFolderName } from '../src/main/mcp/memory-core'
import { clearRootCache } from '../src/main/data-dir'
import { clearGitProbeCache, gitProbeCounters } from '../src/main/git-probe'
import { realTmpdir } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

let tmp: string
let repo: string
let central: string
let memory: string

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'ignore' })
}

async function write(file: string, content: string): Promise<string> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
  return file
}

async function makeRepo(name: string): Promise<string> {
  const dir = path.join(tmp, name)
  await fs.mkdir(dir)
  git(dir, 'init', '-q')
  git(dir, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'i')
  return dir
}

beforeEach(async () => {
  clearRootCache()
  clearGitProbeCache()
  tmp = await fs.realpath(await fs.mkdtemp(path.join(realTmpdir(), 'harnu-memgate-')))
  h.userData = path.join(tmp, 'userData')
  h.overrides = {}
  h.overrideReads = []
  repo = await makeRepo('example-web')
  central = path.join(tmp, 'vault')
  memory = path.join(central, centralMemoryFolderName(repo))
  h.roots = [repo]
  await writeGlobalMemoryConfig({ mode: 'central', root: central })
  await write(path.join(memory, 'hot.md'), '# hot\n')
})
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

const read = (file: string): ReturnType<typeof readMarkdownFile> => readMarkdownFile(file)
const refusal = async (file: string): Promise<string> => {
  const result = await read(file)
  return result.ok ? 'admitted' : result.code
}

describe('a memory page in central storage', () => {
  it.each([
    'hot.md',
    'decisions.md',
    'pages/gotcha-x.md',
    'roadmap/T1-a.md',
    'sessions/2026-01-05-ab12cd34.md',
    'archive/old.md',
    'learning/record-0001-intro.md',
    'notes.md',
    'my notes.md',
    'résumé.md',
    'hot.md.md',
    'roadmap/one idea.md',
    'sessions/réunion.md'
  ])('%s opens, read only', async (rel) => {
    const file = await write(path.join(memory, rel), '# page\n')
    expect(await read(file)).toMatchObject({ ok: true, content: '# page\n', readOnly: true })
  })

  it('opens when the folder Harnu knows is a worktree of the repo', async () => {
    const worktree = path.join(tmp, 'wt')
    git(repo, 'worktree', 'add', '-q', worktree, '-b', 'wt')
    h.roots = [worktree]
    expect(await read(path.join(memory, 'hot.md'))).toMatchObject({ ok: true, readOnly: true })
  })

  it('opens under a per-project central root', async () => {
    const own = path.join(tmp, 'own-vault')
    h.overrides[repo] = { mode: 'central', root: own }
    const file = await write(path.join(own, centralMemoryFolderName(repo), 'hot.md'), '# own\n')
    expect(await read(file)).toMatchObject({ ok: true, readOnly: true })
    // The global root is no longer this repo's.
    expect(await refusal(path.join(memory, 'hot.md'))).toBe('outside-roots')
  })

  it('stops opening once the central root is changed in the settings', async () => {
    await writeGlobalMemoryConfig({ mode: 'central', root: path.join(tmp, 'other-vault') })
    expect(await refusal(path.join(memory, 'hot.md'))).toBe('outside-roots')
  })

  it.each([
    '.index/links.md',
    'proposals/x.md',
    'pages/.index.md',
    'where.md',
    'index.md',
    '.hidden.md',
    'roadmap/.hidden.md',
    'hot.txt',
    'pages/a/b.md',
    'pages/my notes.md',
    'Roadmap/x.md',
    'other/x.md'
  ])('refuses %s, which the graph does not list', async (rel) => {
    const file = await write(path.join(memory, rel), 'x\n')
    expect(await refusal(file)).toBe('outside-roots')
  })

  it('says a page that is gone is not there, whatever its name', async () => {
    for (const rel of ['hot.md', 'my notes.md', 'roadmap/gone.md']) {
      await fs.rm(path.join(memory, rel), { force: true })
      expect(await refusal(path.join(memory, rel))).toBe('not-found')
    }
    expect(await refusal(path.join(memory, '.index', 'gone.md'))).toBe('outside-roots')
    expect(await refusal(`${memory}/a\0b.md`)).toBe('outside-roots')
  })

  it('refuses, and does not throw, when the pages of the memory cannot be listed', async () => {
    await write(path.join(memory, 'pages'), 'a file where the folder of typed pages goes\n')
    expect(await refusal(path.join(memory, 'hot.md'))).toBe('outside-roots')
  })

  it.each([
    ['names no root', { mode: 'central' }],
    ['names a number as its root', { mode: 'central', root: 7 }]
  ])('refuses plainly when a per-project override says central and %s', async (_, record) => {
    h.overrides[repo] = record as unknown as (typeof h.overrides)[string]
    expect(await refusal(path.join(memory, 'hot.md'))).toBe('outside-roots')
    // Nor for a path under a root that no setting names, where every record is looked at.
    const elsewhere = path.join(tmp, 'x', centralMemoryFolderName(repo), 'hot.md')
    expect(await refusal(await write(elsewhere, 'x\n'))).toBe('outside-roots')
  })

  it('refuses the memory of a folder Harnu does not know', async () => {
    const stranger = await makeRepo('stranger')
    const file = await write(
      path.join(central, centralMemoryFolderName(stranger), 'hot.md'),
      '# x\n'
    )
    expect(await refusal(file)).toBe('outside-roots')
  })

  it('compares whole path segments, never a prefix of one', async () => {
    const longer = await write(path.join(`${memory}-copy`, 'hot.md'), 'x\n')
    const sibling = await write(
      path.join(`${central}-x`, centralMemoryFolderName(repo), 'hot.md'),
      'x\n'
    )
    const deeper = await write(
      path.join(central, 'more', centralMemoryFolderName(repo), 'hot.md'),
      'x\n'
    )
    for (const file of [longer, sibling, deeper]) expect(await refusal(file)).toBe('outside-roots')
  })

  it('judges a path with ".." by where it ends', async () => {
    await write(path.join(central, 'secret.md'), 's\n')
    await write(path.join(memory, '.index', 'x.md'), 's\n')
    expect(await refusal(`${memory}/pages/../../secret.md`)).toBe('outside-roots')
    expect(await refusal(`${memory}/pages/../.index/x.md`)).toBe('outside-roots')
    expect(await read(`${memory}/pages/../hot.md`)).toMatchObject({ ok: true, readOnly: true })
  })

  it('follows no link: not the page, not a directory under the central root', async () => {
    const outside = path.join(tmp, 'outside')
    await write(path.join(outside, 'gotcha-x.md'), 'secret\n')
    await fs.symlink(path.join(outside, 'gotcha-x.md'), path.join(memory, 'decisions.md'))
    expect(await refusal(path.join(memory, 'decisions.md'))).toBe('symlink')

    await fs.symlink(outside, path.join(memory, 'pages'))
    expect(await refusal(path.join(memory, 'pages', 'gotcha-x.md'))).toBe('symlink')

    await fs.rm(memory, { recursive: true, force: true })
    await write(path.join(outside, 'hot.md'), 'secret\n')
    await fs.symlink(outside, memory)
    expect(await refusal(path.join(memory, 'hot.md'))).toBe('symlink')
  })

  it('is refused by the writer, the watcher and open_file, as before', async () => {
    const file = path.join(memory, 'hot.md')
    expect(await markdownGate(file)).toEqual({ ok: false, code: 'outside-roots' })
    expect(await writeMarkdownFile(file, 'changed\n')).toMatchObject({
      ok: false,
      code: 'outside-roots'
    })
    expect(await fs.readFile(file, 'utf8')).toBe('# hot\n')
    expect(await notifyMarkdownChanged(file)).toBe('outside-roots')

    const openFile = WIRED_TOOLS.find((t) => t.op === 'open_file')!.handler!
    const dispatch = vi.fn(async () => ({ ok: true }))
    const result = await openFile({ folder: repo, path: file }, {
      folder: repo,
      folders: [{ path: repo }],
      denyFolders: [],
      bridge: { dispatch } as unknown as CommandBridge
    } as unknown as Parameters<typeof openFile>[1])
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain('MARKDOWN_OUTSIDE_ROOTS')
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('leaves an in-project memory to the usual way, editable', async () => {
    await writeGlobalMemoryConfig({ mode: 'in-project' })
    const file = await write(path.join(repo, '.harnu', 'memory', 'hot.md'), '# in repo\n')
    const result = await read(file)
    expect(result).toMatchObject({ ok: true })
    expect(result).not.toHaveProperty('readOnly')
    expect(await writeMarkdownFile(file, 'changed\n')).toMatchObject({ ok: true })
  })

  it('costs a file that is not shaped like a central page nothing, and one that is no git', async () => {
    const others = await Promise.all(['a', 'b', 'c', 'd'].map((n) => makeRepo(n)))
    h.roots = [...others, repo]
    h.overrideReads = []
    await write(path.join(tmp, 'elsewhere', 'hot.md'), 'x\n')
    expect(await refusal(path.join(tmp, 'elsewhere', 'hot.md'))).toBe('outside-roots')
    expect(await refusal(path.join(memory, '.index', 'links.md'))).toBe('outside-roots')
    expect(await read(await write(path.join(repo, 'README.md'), 'r\n'))).toMatchObject({ ok: true })
    expect(h.overrideReads).toEqual([])

    const spawns = gitProbeCounters().spawns
    expect(await read(path.join(memory, 'hot.md'))).toMatchObject({ ok: true })
    expect(gitProbeCounters().spawns).toBe(spawns)
    // The settings are read for the one repo whose memory folder this is.
    expect(h.overrideReads).toEqual([repo])
  })
})

describe('memory:graph', () => {
  const graph = (folder: string): Promise<unknown> => {
    registerMemoryReadHandlers()
    return h.handlers.get('memory:graph')!({}, { folder })
  }

  it('gives a central memory whose node files open', async () => {
    await write(path.join(memory, 'pages', 'gotcha-a.md'), '# A\n\n[[gotcha-b]]\n')
    await write(path.join(memory, 'pages', 'gotcha-b.md'), '# B\n')

    const result = (await graph(repo)) as {
      ok: true
      data: { memoryDir: string; nodes: { id: string; file: string }[] }
    }

    expect(result.ok).toBe(true)
    expect(result.data.memoryDir).toBe(memory)
    const node = result.data.nodes.find((n) => n.id === 'pages/gotcha-a')!
    expect(await read(path.join(result.data.memoryDir, node.file))).toMatchObject({
      ok: true,
      readOnly: true
    })
  })

  it('draws no node that does not open', async () => {
    const link = '[[decisions]]\n'
    for (const rel of [
      'decisions.md',
      'notes.md',
      'my notes.md',
      'résumé.md',
      'roadmap/one idea.md',
      'sessions/réunion.md',
      'archive/old one.md',
      'learning/naïve.md',
      'pages/gotcha-a.md'
    ]) {
      await write(path.join(memory, rel), rel === 'decisions.md' ? '# D\n' : `# ${rel}\n\n${link}`)
    }

    const result = (await graph(repo)) as {
      ok: true
      data: { memoryDir: string; nodes: { id: string; file: string }[] }
    }

    expect(result.data.nodes.length).toBeGreaterThanOrEqual(10)
    for (const node of result.data.nodes) {
      const got = await read(path.join(result.data.memoryDir, node.file))
      expect({ node: node.id, got: got.ok ? 'opens' : got.code }).toEqual({
        node: node.id,
        got: 'opens'
      })
    }
  })

  type Drawn = {
    ok: true
    data: {
      memoryDir: string
      nodes: { id: string; file: string; title: string }[]
      edges: { from: string; to: string }[]
    }
  }

  /** The graph of `repo`, with its memory in central storage or in the project, and what a click says. */
  async function drawnIn(
    storage: 'central' | 'in-project',
    build: (memoryDir: string, outside: string) => Promise<void>
  ): Promise<{ ids: string[]; clicks: string[]; result: Drawn }> {
    if (storage === 'in-project') await writeGlobalMemoryConfig({ mode: 'in-project' })
    const dir = storage === 'central' ? memory : path.join(repo, '.harnu', 'memory')
    await write(path.join(dir, 'hot.md'), '# hot\n')
    await write(path.join(dir, 'decisions.md'), '# D\n')
    await write(path.join(dir, 'pages', 'gotcha-a.md'), '# A\n\n[[decisions]]\n')
    await build(dir, path.join(tmp, 'outside'))
    const result = (await graph(repo)) as Drawn
    const clicks: string[] = []
    for (const node of result.data.nodes) {
      const got = await read(path.join(result.data.memoryDir, node.file))
      clicks.push(`${node.id}: ${got.ok ? 'opens' : got.code}`)
    }
    return { ids: result.data.nodes.map((n) => n.id).sort(), clicks: clicks.sort(), result }
  }

  const opening = (ids: string[]): string[] => ids.map((id) => `${id}: opens`)
  const linking = '[[decisions]]\n'

  it.each(['central', 'in-project'] as const)(
    '%s storage: draws no dot-named page and no linked page',
    async (storage) => {
      const { ids, clicks, result } = await drawnIn(storage, async (dir, outside) => {
        await write(path.join(dir, 'roadmap', '.draft.md'), linking)
        await write(path.join(dir, '.scratch.md'), linking)
        const secret = await write(path.join(outside, 'secret.md'), `# Secret title\n\n${linking}`)
        await fs.symlink(secret, path.join(dir, 'aside.md'))
        await fs.mkdir(path.join(dir, 'roadmap'), { recursive: true })
        await fs.symlink(secret, path.join(dir, 'roadmap', 'linked.md'))
      })

      expect(ids).toEqual(['decisions', 'hot', 'pages/gotcha-a'])
      expect(clicks).toEqual(opening(ids))
      expect(JSON.stringify(result)).not.toContain('Secret title')
    }
  )

  const linkedFolder = async (dir: string, outside: string): Promise<void> => {
    await write(path.join(outside, 'T1.md'), `# Card\n\n${linking}`)
    await fs.symlink(outside, path.join(dir, 'roadmap'))
  }

  it('central storage: draws no page of a folder that is a link, a click would refuse it', async () => {
    const { ids, clicks, result } = await drawnIn('central', linkedFolder)

    expect(await refusal(path.join(memory, 'roadmap', 'T1.md'))).toBe('symlink')
    expect(ids).toEqual(['decisions', 'hot', 'pages/gotcha-a'])
    expect(clicks).toEqual(opening(ids))
    expect(result.data.edges).toEqual([{ from: 'pages/gotcha-a', to: 'decisions' }])
  })

  it('in-project storage: draws the pages of a folder that is a link, they open', async () => {
    const { ids, clicks } = await drawnIn('in-project', linkedFolder)

    expect(ids).toEqual(['decisions', 'hot', 'pages/gotcha-a', 'roadmap/T1'])
    expect(clicks).toEqual(opening(ids))
  })

  it('central storage: draws nothing when the memory folder itself is a link', async () => {
    const { ids } = await drawnIn('central', async (dir) => {
      const real = path.join(tmp, 'real-memory')
      await fs.rename(dir, real)
      await fs.symlink(real, dir)
    })

    expect(await refusal(path.join(memory, 'decisions.md'))).toBe('symlink')
    expect(ids).toEqual([])
  })

  it('refuses a folder Harnu does not know', async () => {
    expect(await graph(path.join(tmp, 'stranger'))).toEqual({ ok: false, error: 'outside-roots' })
  })
})
