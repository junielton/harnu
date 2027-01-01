/**
 * T569 (browser pane U2, AC-1, AC-2, AC-3) — the `harnu-page://` codec, the path jail and the response policy,
 * against a REAL temporary tree (symlinks included) and hostile paths (spec §4.1–§4.3, §12).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { promises as fsp } from 'node:fs'
import * as path from 'node:path'
import {
  MAX_PAGE_HTML_BYTES,
  PAGE_CSP_NETWORK,
  PAGE_CSP_OFFLINE,
  PAGE_SCHEME,
  PAGE_SCHEME_PRIVILEGES,
  buildPageUrl,
  folderIdOf,
  isDeniedPagePath,
  jailResolve,
  jailVerbPath,
  mimeFor,
  pageCsp,
  pageResponseHeaders,
  parsePageUrl,
  type JailFs,
  type PageFolder
} from '../src/main/browser/page-url'
import { createBrowserAccess } from '../src/main/browser/access'
import { openOperatorPage, pageRootFor } from '../src/main/browser/open-page'
import { createPageService } from '../src/main/browser/page-service'
import { createBrowserRegistry } from '../src/main/browser/registry'
import { openVerb, type BrowserVerbDeps } from '../src/main/browser/verbs-core'
import { realTmpdir } from './helpers/tmp'

/** The sidebar of the running app, as the page service and the opens read it. */
const sidebar = vi.hoisted(() => ({
  projects: [] as Array<{ path: string; agentDenied?: boolean; worktrees: [] }>
}))
vi.mock('electron', async () => {
  const { readFile } = await import('node:fs/promises')
  const { fileURLToPath } = await import('node:url')
  return {
    ipcMain: { on: () => {}, handle: () => {} },
    net: { fetch: async (url: string) => new Response(await readFile(fileURLToPath(url))) }
  }
})
vi.mock('../src/main/pty', () => ({ waitForSessionReady: async () => false }))
vi.mock('../src/main/user-projects', () => ({
  readUserProjects: async () => ({ projects: sidebar.projects })
}))

let root: string
let outside: string
let folder: PageFolder
let id: string
const fs: JailFs = { realpath: (p) => fsp.realpath(p), stat: (p) => fsp.stat(p) }

beforeAll(() => {
  const base = realpathSync(mkdtempSync(path.join(realTmpdir(), 'harnu-page-url-')))
  root = path.join(base, 'proj')
  outside = path.join(base, 'secret')
  mkdirSync(path.join(root, 'docs'), { recursive: true })
  mkdirSync(path.join(root, '.git'), { recursive: true })
  mkdirSync(path.join(root, 'sub', '.git'), { recursive: true })
  mkdirSync(path.join(root, '.harnu', 'memory'), { recursive: true })
  mkdirSync(path.join(root, '.harnu', 'out'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(path.join(root, 'index.html'), '<h1>hi</h1>')
  writeFileSync(path.join(root, 'docs', 'a b.html'), 'x')
  writeFileSync(path.join(root, '.git', 'config'), 'secret')
  writeFileSync(path.join(root, 'sub', '.git', 'HEAD'), 'ref')
  writeFileSync(path.join(root, '.harnu', 'memory', 'hot.md'), 'memory')
  writeFileSync(path.join(root, '.harnu', 'out', 'ok.json'), '{}')
  writeFileSync(path.join(outside, 'passwd'), 'root:x')
  symlinkSync(outside, path.join(root, 'escape'))
  symlinkSync(path.join(outside, 'passwd'), path.join(root, 'passwd-link'))
  symlinkSync(path.join(root, '.git'), path.join(root, 'into-git'))
  symlinkSync(path.join(root, 'index.html'), path.join(root, 'inside-link.html'))
  folder = { folder: root, realFolder: root }
  id = folderIdOf(root)
})

afterAll(() => rmSync(path.dirname(root), { recursive: true, force: true }))

const folders = (): Map<string, PageFolder> => new Map([[id, folder]])
const resolve = (rel: string, extra: Partial<Parameters<typeof jailResolve>[0]> = {}) =>
  jailResolve({
    url: `${PAGE_SCHEME}://f${id}/${rel}`,
    folders: folders(),
    isBlocked: () => false,
    fs,
    ...extra
  })

describe('page URL codec', () => {
  it('derives the folder id from the first 12 hex chars of sha256(realpath)', () => {
    expect(id).toMatch(/^[0-9a-f]{12}$/)
    expect(folderIdOf('/a')).not.toBe(folderIdOf('/b'))
  })

  it('round-trips a path with spaces and unicode', () => {
    const url = buildPageUrl(id, 'docs/a b/ü.html')
    expect(url).toBe(`harnu-page://f${id}/docs/a%20b/%C3%BC.html`)
    expect(parsePageUrl(url)).toMatchObject({ folderId: id, relPath: 'docs/a b/ü.html' })
  })

  it.each([
    ['a foreign scheme', `https://f${'0'.repeat(12)}/a.html`],
    ['a host that is not a folder host', 'harnu-page://example.com/a.html'],
    ['a short folder id', 'harnu-page://f123/a.html'],
    ['an uppercase folder id', `harnu-page://fABCDEF012345/a.html`],
    ['an encoded NUL', `harnu-page://f${'0'.repeat(12)}/a%00.html`],
    ['an encoded slash in a segment', `harnu-page://f${'0'.repeat(12)}/a%2fb`],
    ['an encoded backslash', `harnu-page://f${'0'.repeat(12)}/a%5cb`],
    ['a malformed escape', `harnu-page://f${'0'.repeat(12)}/%E0%A4%A`],
    ['not a URL', 'harnu-page:']
  ])('rejects %s', (_label, url) => {
    expect(parsePageUrl(url)).toBeNull()
  })

  it('never lets a dot segment through: the URL parser collapses literal AND encoded ones at the root', () => {
    const base = `harnu-page://f${'0'.repeat(12)}`
    expect(parsePageUrl(`${base}/a/../b.html`)?.relPath).toBe('b.html')
    for (const hostile of [
      '/%2e%2e/%2e%2e/etc/passwd',
      '/%2E%2E/etc/passwd',
      '/a/%2e%2e/%2e%2e/etc/passwd',
      '/./../etc/passwd',
      '/..%2f..%2fetc/passwd',
      '/%252e%252e/etc/passwd'
    ]) {
      const parsed = parsePageUrl(`${base}${hostile}`)
      // Either refused, or a path made only of ordinary segments: it can never climb out.
      if (parsed) {
        expect(parsed.segments).not.toContain('..')
        expect(parsed.segments).not.toContain('.')
        expect(parsed.relPath.split('/').every((seg) => seg !== '..')).toBe(true)
      }
    }
    // A double-encoded dot is an ordinary (odd) file name, not a traversal.
    expect(parsePageUrl(`${base}/%252e%252e/x`)?.segments).toEqual(['%2e%2e', 'x'])
  })

  it('denies .git anywhere and .harnu/memory at the root', () => {
    expect(isDeniedPagePath(['.git', 'config'])).toBe(true)
    expect(isDeniedPagePath(['sub', '.GIT', 'HEAD'])).toBe(true)
    expect(isDeniedPagePath(['.harnu', 'memory', 'hot.md'])).toBe(true)
    expect(isDeniedPagePath(['.harnu', 'out', 'ok.json'])).toBe(false)
    expect(isDeniedPagePath(['docs', 'memory'])).toBe(false)
  })
})

describe('the path jail (AC-2)', () => {
  it('serves a file inside the folder, including through a symlink that stays inside', async () => {
    expect(await resolve('index.html')).toMatchObject({ ok: true, relPath: 'index.html' })
    expect(await resolve('docs/a%20b.html'.replace('a%20b', 'a b'))).toMatchObject({ ok: true })
    expect(await resolve('inside-link.html')).toMatchObject({ ok: true })
    expect(await resolve('.harnu/out/ok.json')).toMatchObject({ ok: true })
  })

  it.each([
    ['a symlinked directory that escapes', 'escape/passwd', 'escape', 403],
    ['a symlinked file that escapes', 'passwd-link', 'escape', 403],
    ['.git', '.git/config', 'denied-path', 403],
    ['a nested .git', 'sub/.git/HEAD', 'denied-path', 403],
    ['a symlink INTO .git (denied on the real path)', 'into-git/config', 'denied-path', 403],
    ['.harnu/memory', '.harnu/memory/hot.md', 'denied-path', 403],
    ['a missing file', 'nope.html', 'not-found', 404],
    ['a directory', 'docs', 'directory', 404],
    ['the folder root', '', 'directory', 404]
  ])('refuses %s', async (_label, rel, reason, status) => {
    expect(await resolve(rel)).toMatchObject({ ok: false, reason, status })
  })

  it('refuses a NUL, an encoded .. and an unknown folder id', async () => {
    expect(await resolve('a%00.html')).toMatchObject({ ok: false, reason: 'bad-path', status: 400 })
    // An encoded .. collapses at the root and so cannot reach the sibling folder: it is a plain miss.
    expect(await resolve('%2e%2e/secret/passwd')).toMatchObject({ ok: false, reason: 'not-found' })
    expect(await resolve('..%2f..%2fsecret/passwd')).toMatchObject({
      ok: false,
      reason: 'bad-path'
    })
    const other = await jailResolve({
      url: `harnu-page://f${'a'.repeat(12)}/index.html`,
      folders: folders(),
      isBlocked: () => false,
      fs
    })
    expect(other).toMatchObject({ ok: false, reason: 'unknown-folder', status: 404 })
  })

  it('re-checks the folder block on EVERY request', async () => {
    let blocked = false
    const isBlocked = (): boolean => blocked
    expect(await resolve('index.html', { isBlocked })).toMatchObject({ ok: true })
    blocked = true
    expect(await resolve('index.html', { isBlocked })).toMatchObject({
      ok: false,
      reason: 'blocked',
      status: 403
    })
    blocked = false
    expect(await resolve('index.html', { isBlocked })).toMatchObject({ ok: true })
  })

  it('caps html at 8 MiB but not other assets', async () => {
    const big = (name: string, size: number) =>
      resolve(name, {
        maxHtmlBytes: 10,
        fs: {
          realpath: fs.realpath,
          stat: async () => ({ isFile: () => true, isDirectory: () => false, size })
        }
      })
    expect(MAX_PAGE_HTML_BYTES).toBe(8 * 1024 * 1024)
    expect(await big('index.html', 11)).toMatchObject({
      ok: false,
      reason: 'too-large',
      status: 413
    })
    expect(await big('.harnu/out/ok.json', 5_000_000)).toMatchObject({ ok: true })
  })

  it('treats a stat/realpath failure as not-found, never a throw', async () => {
    const broken: JailFs = {
      realpath: async () => {
        throw new Error('EIO')
      },
      stat: async () => {
        throw new Error('EIO')
      }
    }
    expect(await resolve('index.html', { fs: broken })).toMatchObject({
      ok: false,
      reason: 'not-found'
    })
  })
})

describe('the verb-side jail (browser_open({ path }))', () => {
  const verb = (rawPath: string) => jailVerbPath({ folder, rawPath, fs })
  it('accepts repo-relative and absolute paths inside the folder', async () => {
    expect(await verb('index.html')).toMatchObject({ ok: true, relPath: 'index.html' })
    expect(await verb(path.join(root, 'docs', 'a b.html'))).toMatchObject({ ok: true })
  })
  it('refuses the same hostile paths as the protocol', async () => {
    expect(await verb('../secret/passwd')).toMatchObject({ ok: false, reason: 'escape' })
    expect(await verb(path.join(outside, 'passwd'))).toMatchObject({ ok: false, reason: 'escape' })
    expect(await verb('passwd-link')).toMatchObject({ ok: false, reason: 'escape' })
    expect(await verb('.git/config')).toMatchObject({ ok: false, reason: 'denied-path' })
    expect(await verb('.harnu/memory/hot.md')).toMatchObject({ ok: false, reason: 'denied-path' })
    expect(await verb('a\0b.html')).toMatchObject({ ok: false, reason: 'bad-path' })
    expect(await verb('missing.html')).toMatchObject({ ok: false, reason: 'not-found' })
  })
})

describe('registration and response policy (AC-1, AC-3)', () => {
  it('registers standard, secure, fetch and stream, and NOT bypassCSP, service workers or CORS', () => {
    expect(PAGE_SCHEME_PRIVILEGES).toEqual({
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true
    })
    for (const forbidden of ['bypassCSP', 'allowServiceWorkers', 'corsEnabled']) {
      expect(PAGE_SCHEME_PRIVILEGES).not.toHaveProperty(forbidden)
    }
  })

  it('serves the offline policy by default and the relaxed one only when the switch is on', () => {
    expect(pageCsp(false)).toBe(PAGE_CSP_OFFLINE)
    expect(PAGE_CSP_OFFLINE).toContain("connect-src 'self'")
    expect(PAGE_CSP_OFFLINE).toContain("form-action 'none'")
    expect(PAGE_CSP_OFFLINE).toContain("frame-src 'none'")
    expect(PAGE_CSP_OFFLINE).not.toMatch(/https?:|\*/)
    expect(pageCsp(true)).toBe(PAGE_CSP_NETWORK)
  })

  it('puts the CSP, nosniff and no-store on every response', () => {
    const h = pageResponseHeaders(mimeFor('a.html'), false)
    expect(h['Content-Security-Policy']).toBe(PAGE_CSP_OFFLINE)
    expect(h['X-Content-Type-Options']).toBe('nosniff')
    expect(h['Cache-Control']).toBe('no-store')
    expect(h['Content-Type']).toBe('text/html; charset=utf-8')
  })

  it('maps extensions and defaults the rest to octet-stream', () => {
    expect(mimeFor('x.JS')).toContain('javascript')
    expect(mimeFor('x.svg')).toBe('image/svg+xml')
    expect(mimeFor('x.unknown')).toBe('application/octet-stream')
  })
})

describe('page root', () => {
  let base: string
  let repo: string
  let tree: string
  let snapshot: string
  const registry = createBrowserRegistry(() => 1000)
  let seq = 0

  const write = (dir: string, rel: string, body: string): string => {
    const abs = path.join(dir, rel)
    mkdirSync(path.dirname(abs), { recursive: true })
    writeFileSync(abs, body)
    return abs
  }
  const git = (cwd: string, ...args: string[]): void => {
    execFileSync('git', args, { cwd, stdio: 'pipe' })
  }

  beforeAll(() => {
    base = realpathSync(mkdtempSync(path.join(realTmpdir(), 'harnu-page-root-')))
    repo = path.join(base, 'example-web')
    mkdirSync(repo, { recursive: true })
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'config', 'user.email', 'dev@example.com')
    git(repo, 'config', 'user.name', 'Dev')
    write(repo, 'README.md', 'x')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'init')
    tree = path.join(base, 'feature-tree')
    git(repo, 'worktree', 'add', '-q', '-b', 'feature/x', tree)

    write(tree, '.harnu/out/report/page.html', '<link href="../shared.css"><img src="/logo.svg">')
    write(tree, '.harnu/out/shared.css', 'body{}')
    write(tree, 'logo.svg', '<svg/>')

    const art = path.join(repo, '.harnu', 'artifacts', 'art-aaaaaaaa')
    snapshot = path.join(art, 'files')
    write(snapshot, 'docs/report/page.html', '<link href="../shared.css"><img src="/logo.svg">')
    write(snapshot, 'docs/shared.css', 'snapshot-css')
    write(snapshot, 'logo.svg', 'snapshot-logo')
    write(snapshot, '.harnu/memory/hot.md', 'memory')
    write(art, 'meta.json', '{"secret":1}')
    write(repo, '.harnu/artifacts/art-bbbbbbbb/files/other.html', 'another artifact')
    symlinkSync(path.join(repo, 'README.md'), path.join(snapshot, 'leaves.md'))

    sidebar.projects = [{ path: repo, worktrees: [] }]
  })
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  const pages = {
    folderFor: async (folder: string) => {
      try {
        return { folder, realFolder: realpathSync(folder) }
      } catch {
        return null
      }
    },
    fs,
    urlFor: (real: string, rel: string) => buildPageUrl(folderIdOf(real), rel)
  }
  const deps = (): Parameters<typeof openOperatorPage>[1] => ({
    now: () => 1000,
    newPaneId: () => `bp-root${++seq}`,
    registry,
    host: { create: () => {}, info: () => undefined, publishFlag: () => {} },
    access: createBrowserAccess(() => 1000),
    pages,
    folderBlocked: (folder) => sidebar.projects.some((p) => p.agentDenied && p.path === folder)
  })

  /** The real protocol handler over the registry: what a guest page asking for `url` gets. */
  const get = async (url: string): Promise<{ status: number; body: string }> => {
    const service = createPageService({
      registry,
      access: createBrowserAccess(() => 1000),
      getHost: () => ({}) as never,
      now: () => Date.now(),
      getBridge: () => undefined
    })
    let handler!: (request: Request) => Promise<Response>
    service.hooks.registerProtocol(
      { protocol: { handle: (_scheme: string, fn: typeof handler) => (handler = fn) } } as never,
      'agent'
    )
    const request = new Request(url)
    service.hooks.onRequest('agent', null, request.url)
    const response = await handler(request)
    return { status: response.status, body: await response.text() }
  }
  const at = (root: string, rel: string): string => `${PAGE_SCHEME}://f${folderIdOf(root)}/${rel}`

  it('is the checkout that holds a source, or its own directory when none does', async () => {
    expect(await pageRootFor(path.join(tree, '.harnu/out/report/page.html'))).toBe(tree)
    expect(await pageRootFor(path.join(repo, 'README.md'))).toBe(repo)
    const loose = write(base, 'loose/.harnu/out/x.html', 'x')
    expect(await pageRootFor(loose)).toBe(path.dirname(loose))
  })

  it('is an artifact’s own files directory for a snapshot', async () => {
    expect(await pageRootFor(path.join(snapshot, 'docs/report/page.html'))).toBe(snapshot)
  })

  it('is served from a tab of another folder, with its relative files', async () => {
    const res = await openOperatorPage(
      { folder: repo, file: path.join(tree, '.harnu/out/report/page.html') },
      deps()
    )
    expect(res).toMatchObject({ ok: true, pageRoot: tree, pagePath: '.harnu/out/report/page.html' })
    if (!res.ok) throw new Error('unreachable')
    expect(res.url).toBe(at(tree, '.harnu/out/report/page.html'))
    expect(registry.get(res.paneId)).toMatchObject({ folder: repo, pageRoot: tree })
    expect((await get(res.url)).status).toBe(200)
    expect(await get(new URL('../shared.css', res.url).href)).toEqual({
      status: 200,
      body: 'body{}'
    })
    expect((await get(new URL('/logo.svg', res.url).href)).body).toBe('<svg/>')
    registry.remove(res.paneId)
    expect((await get(res.url)).status).toBe(404)
  })

  it('is left off a pane whose root is its own folder', async () => {
    const res = await openOperatorPage(
      { folder: tree, file: path.join(tree, '.harnu/out/report/page.html') },
      deps()
    )
    expect(res).toMatchObject({ ok: true, pageRoot: null })
    if (res.ok) registry.remove(res.paneId)
  })

  it('keeps a snapshot inside its files directory, like the source it mirrors', async () => {
    const res = await openOperatorPage(
      { folder: repo, file: path.join(snapshot, 'docs/report/page.html') },
      deps()
    )
    if (!res.ok) throw new Error(res.error)
    expect(res.pageRoot).toBe(snapshot)
    expect((await get(res.url)).status).toBe(200)
    expect((await get(new URL('../shared.css', res.url).href)).body).toBe('snapshot-css')
    expect((await get(new URL('/logo.svg', res.url).href)).body).toBe('snapshot-logo')
    // No other artifact, not even its own record.
    for (const rel of [
      '../meta.json',
      '../../art-bbbbbbbb/files/other.html',
      '/../../art-bbbbbbbb/files/other.html'
    ]) {
      expect((await get(new URL(rel, res.url).href)).status, rel).toBe(404)
    }
    expect((await get(at(snapshot, '%2e%2e/meta.json'))).status).toBe(404)
    expect((await get(at(snapshot, '..%2fmeta.json'))).status).toBe(400)
    expect((await get(at(snapshot, 'leaves.md'))).status).toBe(403)
    expect((await get(at(snapshot, '.harnu/memory/hot.md'))).status).toBe(403)
    registry.remove(res.paneId)
  })

  it('refuses a blocked folder, at the open and at every request', async () => {
    const file = path.join(tree, '.harnu/out/report/page.html')
    const res = await openOperatorPage({ folder: repo, file }, deps())
    if (!res.ok) throw new Error(res.error)
    sidebar.projects = [
      { path: repo, worktrees: [] },
      { path: tree, agentDenied: true, worktrees: [] }
    ]
    try {
      expect((await get(res.url)).status).toBe(403)
      registry.remove(res.paneId)
      expect(await openOperatorPage({ folder: repo, file }, deps())).toEqual({
        ok: false,
        error: 'FOLDER_NOT_ALLOWED'
      })
    } finally {
      sidebar.projects = [{ path: repo, worktrees: [] }]
    }
  })

  it('refuses a denied path and a file that is not there', async () => {
    for (const file of [
      path.join(snapshot, '.harnu/memory/hot.md'),
      path.join(snapshot, 'leaves.md'),
      path.join(tree, '.harnu/out/none.html')
    ]) {
      expect((await openOperatorPage({ folder: repo, file }, deps())).ok, file).toBe(false)
    }
  })

  it('leaves browser_open with the paths it accepted before', async () => {
    const agent = createBrowserRegistry(() => 1000)
    const verbDeps = {
      ...deps(),
      registry: agent,
      writesEnabled: async () => true,
      trustedHosts: () => [],
      harnuPorts: () => [],
      sessionKnown: () => false,
      showPane: async () => true,
      pages
    } as unknown as BrowserVerbDeps
    const open = (folder: string, file: string): Promise<Record<string, unknown>> =>
      openVerb({ folder, path: file }, verbDeps)

    expect(await open(repo, path.join(tree, '.harnu/out/report/page.html'))).toMatchObject({
      ok: false,
      error: 'PATH_NOT_ALLOWED'
    })
    const inside = await open(repo, '.harnu/artifacts/art-aaaaaaaa/files/docs/report/page.html')
    expect(inside).toMatchObject({ ok: true })
    // Served from the pane's folder, as before: no root of its own.
    expect(agent.get(inside.paneId as string)!.pageRoot ?? null).toBeNull()
  })
})
