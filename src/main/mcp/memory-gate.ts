/**
 * The memory's boundary for whatever holds a board's folder while it runs. The memory stays inside
 * its project; a tracked link is not followed, so the question is asked again before every read,
 * not only at the start. Not every change of a folder raises a file event, so it is also looked at
 * on a beat. No Electron.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { DATA_DIR, copyHeldBack, dataDirReady } from '../data-dir'
import { memoryNotFollowed, type NotFollowed } from './memory-folder-link'

const LOOK_MS = 2_000
/** A link elsewhere in the memory changes no folder on the way: the whole of it is asked this often. */
const FULL_EVERY = 5
/** How long a running git command is waited for; past it the look is taken as it is. */
const GIT_WAIT_MS = 10_000
const GIT_POLL_MS = 100

export interface MemoryGate {
  /** Asked before anything of the folder is read. False: read nothing. */
  open(): Promise<boolean>
  stop(): void
}

export interface MemoryGateListener {
  /** The memory closed: whatever watches its folder stops. */
  closed(why: NotFollowed): void
  /** It is open again, or its folder is another one: watch it anew. */
  reopened(): void
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/** Waits for a running git command: what it is writing is not in its index yet. */
async function gitDone(project: string): Promise<void> {
  const dot = path.join(project, '.git')
  // A worktree's `.git` is a file that says where its git folder is.
  const pointer = await fs.readFile(dot, 'utf8').catch(() => '')
  const dir = pointer.startsWith('gitdir:') ? path.resolve(project, pointer.slice(7).trim()) : dot
  const lock = path.join(dir, 'index.lock')
  for (let waited = 0; waited < GIT_WAIT_MS; waited += GIT_POLL_MS) {
    if (!(await fs.lstat(lock).catch(() => null))) return
    await sleep(GIT_POLL_MS)
  }
}

async function ask(memoryDir: string): Promise<NotFollowed | null> {
  const data = path.dirname(memoryDir)
  const inProject = path.basename(data) === DATA_DIR && path.basename(memoryDir) === 'memory'
  if (!inProject) return memoryNotFollowed(memoryDir)
  const project = path.dirname(data)
  // A copy of an older data folder that was held back is tried again first.
  await dataDirReady(project)
  const held = copyHeldBack(project)
  if (held) return held
  // A link is looked for with the file system alone: only with one is git waited for and asked.
  let linked = false
  const why = await memoryNotFollowed(memoryDir, async () => ((linked = true), null))
  if (!linked) return why
  await gitDone(project)
  return memoryNotFollowed(memoryDir)
}

/** What a folder on the way is now: '' when absent. */
const identity = (dir: string): Promise<string> =>
  fs.lstat(dir).then(
    (st) => `${st.dev}:${st.ino}:${st.isSymbolicLink() ? 'link' : ''}`,
    () => ''
  )

/** Watches the boundary of the memory at `memoryDir`, whose board is `memoryDir/roadmap`. */
export function watchMemoryGate(memoryDir: string, on: MemoryGateListener): MemoryGate {
  const way = [path.dirname(memoryDir), memoryDir, path.join(memoryDir, 'roadmap')]
  let shut = false
  let stopped = false
  let moved = false
  let beats = 0
  let seen: string[] | null = null
  let running: Promise<boolean> | null = null
  let queued: Promise<boolean> | null = null

  async function look(): Promise<boolean> {
    const why = await ask(memoryDir)
    if (stopped) return false
    if (why) {
      if (!shut) {
        shut = true
        on.closed(why)
      }
      return false
    }
    if (!shut && !moved) return true
    shut = moved = false
    on.reopened()
    return false
  }

  // One look at a time, and whoever asks during one shares the next: it starts after the asking.
  function open(): Promise<boolean> {
    queued ??= (running ?? Promise.resolve())
      .catch(() => false)
      .then(() => {
        queued = null
        running = look()
        return running
      })
    return queued
  }

  async function beat(): Promise<void> {
    const now = await Promise.all(way.map(identity))
    // A folder that was not there and appears as a folder is what the watcher already sees.
    const changed = seen?.some(
      (was, i) => was !== now[i] && (was !== '' || now[i]!.endsWith('link'))
    )
    seen = now
    if (changed) moved = true
    if (changed || shut || ++beats % FULL_EVERY === 0) await open()
  }

  let busy = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void beat()
      .catch((err) => console.warn('[memory] the memory folder could not be looked at', err))
      .finally(() => (busy = false))
  }, LOOK_MS)
  timer.unref?.()
  void beat().catch(() => undefined)

  return {
    open,
    stop: () => {
      stopped = true
      clearInterval(timer)
    }
  }
}
