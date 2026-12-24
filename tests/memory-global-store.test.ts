/**
 * Memory U4 S-4 (spec docs/specs/2026-11-04-memory-u4-graph-global/spec.md): the global layer on
 * disk. Real files and real git under a fake home, so nothing here touches the operator's own.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  acceptProposal,
  globalRoot,
  listGlobal,
  listGlobalPages,
  proposeGlobalPage,
  rejectProposal,
  retireGlobalPage,
  type ProposeResult
} from '../src/main/mcp/memory-global-store'
import { resolveMemoryDir } from '../src/main/mcp/memory-core'
import { renderTypedPage, type TypedPageKind } from '../src/main/mcp/memory-pages-core'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { mkRealTmpAsync } from './helpers/tmp'

const NOW = new Date('2026-12-24T10:00:00.000Z')
const KEY = ['PROJ', '231'].join('-')

let home: string
let root: string
let repo: Repo

interface Repo {
  checkout: string
  memoryDir: string
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' })
}

async function makeRepo(rel: string, remote?: string): Promise<Repo> {
  const checkout = path.join(home, rel)
  await fs.mkdir(checkout, { recursive: true })
  git(checkout, 'init', '-q')
  if (remote) git(checkout, 'remote', 'add', 'origin', remote)
  return { checkout, memoryDir: path.join(checkout, '.harnu', 'memory') }
}

/** A typed page in `repo`, as `memory_append` leaves one. */
async function writePage(
  where: Repo,
  name: string,
  title: string,
  body = 'Retry the call once, then report it.',
  extra: { retracted?: string } = {}
): Promise<string> {
  const kind = name.split('-')[0] as TypedPageKind
  const content = renderTypedPage(
    {
      id: 'e-0a1b2c3d',
      kind,
      title,
      valid_from: '2026-12-01',
      author: 'agent',
      evidence: ['[[sessions/2026-12-01-abcd1234]]'],
      ...extra
    },
    `${body}\n\n> provenance: branch=card/retry · session=abcd1234 · author=agent\n`
  )
  const file = path.join(where.memoryDir, 'pages', `${name}.md`)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
  return `pages/${name}`
}

const propose = (where: Repo, page: string, note?: string): Promise<ProposeResult> =>
  proposeGlobalPage(root, {
    ...where,
    page,
    ...(note ? { note } : {}),
    proposedBy: 'agent',
    now: NOW,
    home
  })

async function proposed(where: Repo, page: string): Promise<string> {
  const res = await propose(where, page)
  if (!res.ok) throw new Error(`not proposed: ${res.error} ${res.detail}`)
  return res.proposalId
}

const accept = (id: string): ReturnType<typeof acceptProposal> =>
  acceptProposal(root, id, { now: NOW, home })

/** Every file under `dir`: path → content. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    if (!e.isFile()) continue
    const file = path.join(e.parentPath, e.name)
    out[path.relative(dir, file)] = await fs.readFile(file, 'utf8')
  }
  return out
}

const inRoot = async (dir: string): Promise<string[]> =>
  (await fs.readdir(path.join(root, dir)).catch((): string[] => [])).sort()

beforeEach(async () => {
  home = await mkRealTmpAsync('harnu-global-home-')
  root = globalRoot(home)
  repo = await makeRepo('code/acme-shop', 'git@github.com:acme-labs/web-api.git')
})
afterEach(async () => {
  await fs.chmod(path.join(root, 'rules'), 0o700).catch(() => {})
  await fs.rm(home, { recursive: true, force: true })
})

describe('the global root', () => {
  it('the global root is its own root, apart from the home folder memory', async () => {
    expect(root).toBe(path.join(home, '.harnu', 'global'))
    const homeMemory = path.join(home, '.harnu', 'memory')
    await fs.mkdir(homeMemory, { recursive: true })
    await fs.writeFile(path.join(homeMemory, 'hot.md'), 'the home folder left off here\n')
    for (const folder of [home, repo.checkout]) {
      expect(resolveMemoryDir(folder, undefined)).not.toBe(root)
      expect(resolveMemoryDir(folder, undefined).startsWith(root)).toBe(false)
    }
    const before = await snapshot(homeMemory)

    const first = await proposed(repo, await writePage(repo, 'rule-retry', 'Retry once'))
    const page = await accept(first)
    expect(page).toEqual({ ok: true, page: 'global/rules/retry-once' })
    const second = await proposed(repo, await writePage(repo, 'gotcha-clock', 'Clock skew'))
    expect((await rejectProposal(root, second)).ok).toBe(true)
    expect((await retireGlobalPage(root, 'global/rules/retry-once')).ok).toBe(true)

    expect(await snapshot(homeMemory)).toEqual(before)
    for (const dir of ['rules', 'gotchas', 'pending', 'rejected', 'retired']) {
      const stat = await fs.stat(path.join(root, dir))
      expect(stat.isDirectory(), dir).toBe(true)
      expect(stat.mode & 0o777, dir).toBe(0o700)
    }
    expect((await fs.stat(root)).mode & 0o777).toBe(0o700)
    for (const rel of Object.keys(await snapshot(root))) {
      expect((await fs.stat(path.join(root, rel))).mode & 0o777, rel).toBe(0o600)
    }
  })
})

describe('proposing a page', () => {
  it('promote files a proposal and only a proposal', async () => {
    const page = await writePage(repo, 'rule-retry', 'Retry once')
    const before = await snapshot(repo.memoryDir)
    const res = await propose(repo, page, 'seen twice')
    expect(res).toMatchObject({ ok: true, kind: 'rule', title: 'Retry once', slug: 'retry-once' })
    const id = (res as { proposalId: string }).proposalId
    expect(id).toMatch(/^p-[0-9a-f]{8}$/)

    const pending = await fs.readFile(path.join(root, 'pending', `${id}.md`), 'utf8')
    expect(pending).toContain('title: "Retry once"')
    expect(pending).toContain('Retry the call once, then report it.')
    expect(pending).toContain('source_page: "pages/rule-retry"')
    expect(pending).not.toMatch(/provenance|abcd1234|card\/retry|evidence/)

    const decision = await writePage(repo, 'decision-db', 'Use one database')
    expect(await propose(repo, decision)).toMatchObject({ error: 'PROMOTE_NOT_PROMOTABLE' })
    const gone = await writePage(repo, 'rule-old', 'An old rule', 'Old.', {
      retracted: '2026-12-02'
    })
    expect(await propose(repo, gone)).toMatchObject({ error: 'PROMOTE_NOT_PROMOTABLE' })
    expect(await propose(repo, 'pages/rule-missing')).toMatchObject({ error: 'PAGE_NOT_FOUND' })
    expect(await propose(repo, '../../secret')).toMatchObject({ error: 'BAD_PAGE' })

    const again = await writePage(repo, 'gotcha-retry', '  retry   ONCE ')
    expect(await propose(repo, again)).toMatchObject({
      error: 'PROMOTE_DUPLICATE',
      existing: { where: 'pending', id }
    })
    expect((await accept(id)).ok).toBe(true)
    expect(await propose(repo, page)).toMatchObject({
      error: 'PROMOTE_DUPLICATE',
      existing: { where: 'rules', id: 'global/rules/retry-once' }
    })

    const second = await writePage(repo, 'rule-pin', 'Pin the version')
    expect((await propose(repo, second)).ok).toBe(true)
    expect(await inRoot('rules')).toEqual(['retry-once.md'])
    expect(await inRoot('gotchas')).toEqual([])
    const after = await snapshot(repo.memoryDir)
    for (const [rel, content] of Object.entries(before)) expect(after[rel]).toBe(content)
  })

  it('refuses a page that names its repository, saying the kind and never the text', async () => {
    const samples: [string, string][] = [
      ['rule-a', 'The web-api retries once.'],
      ['rule-b', 'Acme checkout retries once.'],
      ['rule-c', `Fixed in ${KEY}.`],
      ['rule-d', `Run it from ${path.join(home, 'code/acme-shop')}.`],
      ['rule-e', 'See [[pages/rule-money]].']
    ]
    for (const [name, body] of samples) {
      const res = await propose(repo, await writePage(repo, name, `Lesson ${name}`, body))
      expect(res, body).toMatchObject({ ok: false, error: 'PROMOTE_PRIVACY' })
      const refusal = res as { kinds: string[]; detail: string }
      expect(refusal.kinds.length).toBeGreaterThan(0)
      expect(JSON.stringify(refusal)).not.toMatch(/web-api|acme|231|code\/|money/i)
      expect(refusal.detail).toMatch(/propose it again/)
    }
    expect(await inRoot('pending')).toEqual([])
  })

  it('reads the private denylist, and refuses when a check cannot be made', async () => {
    const page = await writePage(repo, 'rule-retry', 'Retry once', 'The globex gate is slow.')
    const denylist = path.join(repo.checkout, '.harnu', 'private-denylist.txt')
    await fs.writeFile(denylist, '# names\nGlobex\n')
    expect(await propose(repo, page)).toMatchObject({
      error: 'PROMOTE_PRIVACY',
      kinds: ['denylist']
    })

    // A denylist that is there and cannot be read refuses; a missing one is empty.
    await fs.rm(denylist)
    await fs.mkdir(denylist)
    expect(await propose(repo, page)).toMatchObject({ error: 'PROMOTE_UNCHECKED' })
    await fs.rmdir(denylist)

    const config = path.join(repo.checkout, '.git', 'config')
    const good = await fs.readFile(config, 'utf8')
    await fs.writeFile(config, '[remote\n')
    expect(await propose(repo, page)).toMatchObject({ error: 'PROMOTE_UNCHECKED' })
    await fs.writeFile(config, good)
    expect((await propose(repo, page)).ok).toBe(true)
  })

  it('takes a folder outside git, which has no remote to name', async () => {
    const folder = path.join(home, 'notes')
    const where = { checkout: folder, memoryDir: path.join(folder, '.harnu', 'memory') }
    expect((await propose(where, await writePage(where, 'rule-x', 'Keep it short'))).ok).toBe(true)
  })
})

describe('the operator doors', () => {
  it('only the operator doors change the global pages and nothing is overwritten', async () => {
    expect(
      MCP_TOOLS.map((t) => t.name).filter((n) => /global|accept|reject|retire/.test(n))
    ).toEqual([])
    const retry = await writePage(repo, 'rule-retry', 'Retry once')
    const first = await proposed(repo, retry)

    // The page is written first: a write that fails leaves the proposal where it was.
    await fs.mkdir(path.join(root, 'rules'), { recursive: true })
    await fs.chmod(path.join(root, 'rules'), 0o500)
    await expect(accept(first).then((r) => r.ok)).resolves.toBe(false)
    expect(await inRoot('pending')).toEqual([`${first}.md`])
    await fs.chmod(path.join(root, 'rules'), 0o700)

    // Rejected twice: both copies are kept.
    expect(await rejectProposal(root, first)).toMatchObject({ ok: true, id: first })
    expect(await proposed(repo, retry)).toBe(first)
    expect((await rejectProposal(root, first)).ok).toBe(true)
    expect(await inRoot('rejected')).toEqual([`${first}-2.md`, `${first}.md`])

    // Retired twice under one slug: both pages are kept.
    for (let i = 0; i < 2; i++) {
      expect((await accept(await proposed(repo, retry))).ok).toBe(true)
      expect((await retireGlobalPage(root, 'global/rules/retry-once')).ok).toBe(true)
    }
    expect(await inRoot('retired')).toEqual(['retry-once-2.md', 'retry-once.md'])
    expect(await inRoot('pending')).toEqual([])

    // Two accepts at once under one title: two pages.
    const a = await proposed(repo, retry)
    const b = await proposed(repo, await writePage(repo, 'rule-pin', 'Pin it'))
    const bFile = path.join(root, 'pending', `${b}.md`)
    await fs.writeFile(bFile, (await fs.readFile(bFile, 'utf8')).replace('Pin it', 'Retry once'))
    const both = await Promise.all([accept(a), accept(b)])
    expect(both.map((r) => r.ok && r.page).sort()).toEqual([
      'global/rules/retry-once',
      'global/rules/retry-once-2'
    ])
    expect(await listGlobalPages(root)).toEqual([
      'global/rules/retry-once',
      'global/rules/retry-once-2'
    ])

    for (const bad of ['p-1', '../x', 'global/rules/retry-once']) {
      expect(await accept(bad)).toMatchObject({ error: 'BAD_ARGS' })
      expect(await rejectProposal(root, bad)).toMatchObject({ error: 'BAD_ARGS' })
    }
    expect(await accept('p-00000000')).toMatchObject({ error: 'PROPOSAL_NOT_FOUND' })
    expect(await retireGlobalPage(root, 'global/../x')).toMatchObject({ error: 'BAD_ARGS' })
    expect(await retireGlobalPage(root, 'global/rules/none')).toMatchObject({
      error: 'PAGE_NOT_FOUND'
    })
  })

  it('checks a pending file again at accept, and takes no origin from it', async () => {
    const id = await proposed(repo, await writePage(repo, 'rule-retry', 'Retry once'))
    const file = path.join(root, 'pending', `${id}.md`)
    const good = await fs.readFile(file, 'utf8')
    for (const edited of [
      good.replace('Retry once', 'Retry at Acme'),
      good.replace('then report it', `see ${KEY}`),
      good.replace('then report it', 'tell ac\u200Bme-labs'),
      good.replace('source_page:', 'note: "for web-api"\nsource_page:')
    ]) {
      await fs.writeFile(file, edited)
      expect(await accept(id), edited).toMatchObject({ error: 'PROMOTE_PRIVACY' })
    }
    await fs.writeFile(file, good.replace(/valid_from: .*/, 'valid_from: Acme'))
    expect(await accept(id)).toMatchObject({ error: 'PROPOSAL_UNREADABLE' })
    expect(await inRoot('rules')).toEqual([])
    expect(await inRoot('pending')).toEqual([`${id}.md`])

    await fs.writeFile(file, good.replace(/origin: .*/, 'origin: repo-ffffffff'))
    expect((await accept(id)).ok).toBe(true)
    const page = await fs.readFile(path.join(root, 'rules', 'retry-once.md'), 'utf8')
    expect(page).not.toContain('repo-ffffffff')
    expect(page).toMatch(/origin: repo-[0-9a-f]{8}\n/)
    expect(page).not.toMatch(/source_page|proposed|acme/i)
  })

  it('lists pending with their body and accepted with their origin, for the pane only', async () => {
    const a = await proposed(repo, await writePage(repo, 'rule-retry', 'Retry once'))
    await accept(a)
    await proposed(repo, await writePage(repo, 'gotcha-clock', 'Clock skew', 'Clocks drift.'))
    const list = await listGlobal(root)
    expect(list.accepted).toEqual([
      {
        page: 'global/rules/retry-once',
        kind: 'rule',
        title: 'Retry once',
        originLabel: 'acme-shop',
        promotedAt: '2026-12-24'
      }
    ])
    expect(list.pending).toEqual([
      expect.objectContaining({
        kind: 'gotcha',
        title: 'Clock skew',
        slug: 'clock-skew',
        body: 'Clocks drift.\n',
        note: null,
        originLabel: 'acme-shop',
        proposedBy: 'agent',
        proposedAt: NOW.toISOString()
      })
    ])
    // A page names no folder: the basename stays in the local map.
    const pages = await snapshot(path.join(root, 'rules'))
    expect(JSON.stringify(pages)).not.toContain('acme')
  })
})

describe('one repository and another', () => {
  it('no repo writes another repo memory', async () => {
    const central = await makeRepo('code/portal', 'git@github.com:other-org/portal.git')
    central.memoryDir = resolveMemoryDir(central.checkout, undefined, {
      mode: 'central',
      root: path.join(home, 'central')
    })
    await writePage(repo, 'rule-retry', 'Retry once')
    await writePage(central, 'gotcha-clock', 'Clock skew', 'Clocks drift.')
    const homeMemory = path.join(home, '.harnu', 'memory')
    await fs.mkdir(homeMemory, { recursive: true })
    await fs.writeFile(path.join(homeMemory, 'hot.md'), 'home\n')
    const dirs = [repo.memoryDir, central.memoryDir, homeMemory]
    const before = await Promise.all(dirs.map(snapshot))

    const a = await proposed(repo, 'pages/rule-retry')
    const b = await proposed(central, 'pages/gotcha-clock')
    await accept(a)
    await accept(b)
    await retireGlobalPage(root, 'global/rules/retry-once')
    await rejectProposal(root, await proposed(repo, 'pages/rule-retry'))

    expect(await Promise.all(dirs.map(snapshot))).toEqual(before)
    expect(await listGlobalPages(root)).toEqual(['global/gotchas/clock-skew'])
  })
})
