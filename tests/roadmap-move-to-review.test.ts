import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { createCardFile, moveCardToReview } from '../src/main/roadmap-ipc'
import { setDrainPoke } from '../src/main/manifest-drain'
import { realTmpdir } from './helpers/tmp'

/**
 * T5 S-1 — the one writer of a move to Review. Real fs: the status, the
 * deduped evidence, the drain poke, and the no-op guard of the automatic
 * sources (`onlyFrom: 'in-progress'`).
 */
describe('moveCardToReview', () => {
  let folder: string
  let pokes: string[]

  const card = (status: string, evidence = ''): string =>
    `---\nid: T5\nstatus: ${status}\nexecutedIn: card/T5\n${evidence ? `evidence: ${evidence}\n` : ''}---\nbody\n`
  const file = (): string => path.join(folder, '.harnu', 'memory', 'roadmap', 'T5-x.md')
  const read = (): Promise<string> => fs.readFile(file(), 'utf8')

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-review-move-'))
    pokes = []
    setDrainPoke((f) => pokes.push(f))
  })
  afterEach(async () => {
    setDrainPoke(null)
    await fs.rm(folder, { recursive: true, force: true })
  })

  it('moves an In Progress card to Review with the evidence, and pokes the drain once', async () => {
    await createCardFile(folder, 'T5-x', card('in-progress'))
    const res = await moveCardToReview(folder, 'T5-x', ['pr:#48'], { onlyFrom: 'in-progress' })
    expect(res).toEqual({ ok: true, moved: true })
    const text = await read()
    expect(text).toMatch(/status: review/)
    expect(text).toMatch(/evidence: \[pr:#48\]/)
    expect(pokes).toEqual([folder])
  })

  it('a second run changes nothing: byte-identical file, no poke (AC-4)', async () => {
    await createCardFile(folder, 'T5-x', card('in-progress'))
    await moveCardToReview(folder, 'T5-x', ['pr:#48'], { onlyFrom: 'in-progress' })
    const first = await read()
    pokes = []
    const res = await moveCardToReview(folder, 'T5-x', ['pr:#48'], { onlyFrom: 'in-progress' })
    expect(res).toEqual({ ok: true, moved: false })
    expect(await read()).toBe(first)
    expect(pokes).toEqual([])
  })

  it('merges new evidence into a card already in Review without a move or a poke', async () => {
    await createCardFile(folder, 'T5-x', card('review', '[pr:#48]'))
    const res = await moveCardToReview(folder, 'T5-x', ['pr:#48', 'pr:#51'], {
      onlyFrom: 'in-progress'
    })
    expect(res).toEqual({ ok: true, moved: false })
    const text = await read()
    expect(text).toMatch(/status: review/)
    expect(text).toMatch(/evidence: \[pr:#48, pr:#51\]/)
    expect(pokes).toEqual([])
  })

  it.each(['done', 'backlog', 'ready'])(
    'never touches a %s card from an automatic source (AC-3, AC-5)',
    async (status) => {
      await createCardFile(folder, 'T5-x', card(status))
      const before = await read()
      const res = await moveCardToReview(folder, 'T5-x', ['pr:#48'], { onlyFrom: 'in-progress' })
      expect(res).toEqual({ ok: true, moved: false })
      expect(await read()).toBe(before)
      expect(pokes).toEqual([])
    }
  )

  it('two concurrent automatic calls move the card once', async () => {
    await createCardFile(folder, 'T5-x', card('in-progress'))
    const [a, b] = await Promise.all([
      moveCardToReview(folder, 'T5-x', ['pr:#48'], { onlyFrom: 'in-progress' }),
      moveCardToReview(folder, 'T5-x', ['pr:#48'], { onlyFrom: 'in-progress' })
    ])
    expect([a, b].filter((r) => r.ok && r.moved)).toHaveLength(1)
    expect(pokes).toEqual([folder])
  })

  it("the operator's path (onlyFrom: any) still moves a Ready card and pokes", async () => {
    await createCardFile(folder, 'T5-x', card('ready'))
    const res = await moveCardToReview(folder, 'T5-x', ['abc1234'], { onlyFrom: 'any' })
    expect(res).toEqual({ ok: true, moved: true })
    expect(await read()).toMatch(/status: review/)
    expect(pokes).toEqual([folder])
  })

  it('refuses a traversal slug and reports a missing card', async () => {
    expect(await moveCardToReview(folder, '../x', [], { onlyFrom: 'any' })).toEqual({
      ok: false,
      code: 'bad-args'
    })
    expect(await moveCardToReview(folder, 'T9-none', [], { onlyFrom: 'any' })).toEqual({
      ok: false,
      code: 'not-found'
    })
  })
})
