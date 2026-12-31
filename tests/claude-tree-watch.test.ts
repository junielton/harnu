import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createTreeWatchSource, type TreeWatchSource } from '../src/main/tree-watch'
import { mkRealTmpAsync } from './helpers/tmp'

/**
 * The transcript tree is watched with ONE recursive OS watch instead of one watch per file.
 * chokidar opens a descriptor for every file on macOS; past descriptor 10240 the process can
 * no longer start a child (`posix_spawn` answers EBADF), which took the whole app down.
 */
describe('createTreeWatchSource — one recursive watch over the transcript tree', () => {
  let root: string
  let source: TreeWatchSource | null
  let seen: Array<{ event: string; rel: string }>

  const accepts = (p: string): boolean => p.endsWith('.jsonl') || p.endsWith('sessions-index.json')

  async function start(): Promise<void> {
    const s = createTreeWatchSource({ rootDir: root, maxSegments: 4, acceptFile: accepts })
    source = s
    for (const event of ['add', 'change', 'unlink', 'addDir', 'unlinkDir'] as const) {
      s.on(event, (p) => seen.push({ event, rel: p.slice(root.length + 1) }))
    }
    await new Promise<void>((resolve) => s.on('ready', resolve))
  }

  async function waitFor(pred: () => boolean, timeoutMs = 4000): Promise<void> {
    const startedAt = Date.now()
    while (!pred()) {
      if (Date.now() - startedAt > timeoutMs) {
        throw new Error(`timed out; events so far: ${JSON.stringify(seen)}`)
      }
      await new Promise((r) => setTimeout(r, 25))
    }
  }

  const has = (event: string, rel: string): boolean =>
    seen.some((e) => e.event === event && e.rel === rel)

  beforeEach(async () => {
    root = await mkRealTmpAsync('harnu-tree-watch-')
    seen = []
    source = null
  })

  afterEach(async () => {
    await source?.close()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('reports a new file as add and a later append as change', async () => {
    await fs.mkdir(join(root, 'slug'))
    await start()
    const file = join(root, 'slug', 's1.jsonl')
    await fs.writeFile(file, '{"n":1}\n')
    await waitFor(() => has('add', join('slug', 's1.jsonl')))
    seen.length = 0
    await fs.appendFile(file, '{"n":2}\n')
    await waitFor(() => has('change', join('slug', 's1.jsonl')))
    expect(has('add', join('slug', 's1.jsonl'))).toBe(false)
  }, 10000)

  it('reports an append to a file that existed before the watch as change, not add', async () => {
    await fs.mkdir(join(root, 'slug'))
    const file = join(root, 'slug', 'old.jsonl')
    await fs.writeFile(file, '{"n":1}\n')
    await start()
    seen.length = 0
    await fs.appendFile(file, '{"n":2}\n')
    await waitFor(() => has('change', join('slug', 'old.jsonl')))
    expect(has('add', join('slug', 'old.jsonl'))).toBe(false)
  }, 10000)

  it('reports a removed file as unlink', async () => {
    await fs.mkdir(join(root, 'slug'))
    const file = join(root, 'slug', 's1.jsonl')
    await fs.writeFile(file, '{"n":1}\n')
    await start()
    await fs.rm(file)
    await waitFor(() => has('unlink', join('slug', 's1.jsonl')))
  }, 10000)

  it('reports a new directory as addDir, and a removed one as unlinkDir after its files', async () => {
    await start()
    await fs.mkdir(join(root, 'slug'))
    await waitFor(() => has('addDir', 'slug'))
    await fs.writeFile(join(root, 'slug', 's1.jsonl'), '{"n":1}\n')
    await waitFor(() => has('add', join('slug', 's1.jsonl')))
    await fs.rm(join(root, 'slug'), { recursive: true })
    await waitFor(() => has('unlinkDir', 'slug'))
    const order = seen.map((e) => `${e.event}:${e.rel}`)
    expect(order.indexOf(`unlink:${join('slug', 's1.jsonl')}`)).toBeGreaterThan(-1)
    expect(order.indexOf(`unlink:${join('slug', 's1.jsonl')}`)).toBeLessThan(
      order.indexOf('unlinkDir:slug')
    )
  }, 10000)

  it('reports the files of a directory that is moved into the tree whole', async () => {
    const outside = await mkRealTmpAsync('harnu-tree-watch-src-')
    try {
      await fs.mkdir(join(outside, 'slug', 'sess', 'subagents'), { recursive: true })
      await fs.writeFile(join(outside, 'slug', 'top.jsonl'), '{"n":1}\n')
      await fs.writeFile(join(outside, 'slug', 'sess', 'subagents', 'agent-a.jsonl'), '{"n":1}\n')
      await start()
      await fs.rename(join(outside, 'slug'), join(root, 'slug'))
      await waitFor(
        () =>
          has('addDir', 'slug') &&
          has('add', join('slug', 'top.jsonl')) &&
          has('add', join('slug', 'sess', 'subagents', 'agent-a.jsonl'))
      )
    } finally {
      await fs.rm(outside, { recursive: true, force: true })
    }
  }, 10000)

  it('stays silent for dotfiles, tool-results, unaccepted files and paths below the depth limit', async () => {
    await fs.mkdir(join(root, 'slug', 'sess', 'tool-results'), { recursive: true })
    await fs.mkdir(join(root, 'slug', 'sess', 'subagents', 'deeper'), { recursive: true })
    await start()
    seen.length = 0
    await fs.writeFile(join(root, 'slug', '.hidden.jsonl'), 'x')
    await fs.writeFile(join(root, 'slug', 'notes.txt'), 'x')
    await fs.writeFile(join(root, 'slug', 'sess', 'tool-results', 'r.jsonl'), 'x')
    await fs.writeFile(join(root, 'slug', 'sess', 'subagents', 'deeper', 'too-deep.jsonl'), 'x')
    // The sentinel is written last, so every earlier write has been seen by the time it arrives.
    await fs.writeFile(join(root, 'slug', 'sentinel.jsonl'), 'x')
    await waitFor(() => has('add', join('slug', 'sentinel.jsonl')))
    await new Promise((r) => setTimeout(r, 200))
    // Paths, not events: one write is `add` on macOS and `add` then `change` on Linux.
    expect([...new Set(seen.map((e) => e.rel))]).toEqual([join('slug', 'sentinel.jsonl')])
  }, 10000)

  it('reports an atomic replace (write a temp file, rename it over) as change', async () => {
    await fs.mkdir(join(root, 'slug'))
    const file = join(root, 'slug', 'sessions-index.json')
    await fs.writeFile(file, '{"v":1}')
    await start()
    seen.length = 0
    await fs.writeFile(join(root, 'slug', '.idx.tmp'), '{"v":2}')
    await fs.rename(join(root, 'slug', '.idx.tmp'), file)
    await waitFor(() => has('change', join('slug', 'sessions-index.json')))
    await new Promise((r) => setTimeout(r, 300))
    expect(seen.filter((e) => e.event === 'unlink' || e.event === 'add')).toEqual([])
  }, 10000)

  it.skipIf(process.platform === 'win32')(
    'holds a fixed number of descriptors however many files the tree has',
    async () => {
      await fs.mkdir(join(root, 'slug'))
      await Promise.all(
        Array.from({ length: 400 }, (_, i) =>
          fs.writeFile(join(root, 'slug', `s${i}.jsonl`), '{"n":1}\n')
        )
      )
      const before = readdirSync('/dev/fd').length
      await start()
      expect(readdirSync('/dev/fd').length - before).toBeLessThan(20)
    },
    10000
  )
})
