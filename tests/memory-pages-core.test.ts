/**
 * Memory U3 S-1 — the typed page model: the page gate (AC-1) and the file format (AC-2).
 * Real fs under a tmp dir where a refusal code is the store's; everything else is pure.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { parseMemoryPage } from '../src/main/mcp/memory-core'
import { appendMemoryEntry, readMemoryPage } from '../src/main/mcp/memory-store'
import { realTmpdir } from './helpers/tmp'

let dir: string
const NOW = Date.parse('2026-11-04T10:00:00Z')

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-pages-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('page gate accepts pages/<kind>-<slug> only', () => {
  it.each(['decision', 'gotcha', 'rule', 'concept'])('accepts a %s page', (kind) => {
    const res = parseMemoryPage(`pages/${kind}-typed-pages`)
    expect(res).toEqual({
      ok: true,
      value: {
        page: `pages/${kind}-typed-pages`,
        file: `pages/${kind}-typed-pages.md`,
        mode: 'append',
        requireExists: false,
        appendable: true
      }
    })
  })

  it('canonicalizes a trailing .md', () => {
    const res = parseMemoryPage('pages/decision-typed-pages.md')
    expect(res.ok && res.value.page).toBe('pages/decision-typed-pages')
  })

  it.each([
    'pages',
    'pages/decision/x',
    'pages/opinion-x',
    'pages/decision',
    'pages/decision-',
    'pages/Decision-x',
    'pages/decision-Typed',
    'pages/decision-a--b',
    'pages/decision-a.b',
    'pages/../decision-x'
  ])('refuses %s', (page) => {
    expect(parseMemoryPage(page).ok).toBe(false)
  })

  it('the store answers a third segment and an unknown kind with BAD_PAGE', async () => {
    for (const page of ['pages/decision/x', 'pages/opinion-x']) {
      expect(await readMemoryPage(dir, page)).toMatchObject({ ok: false, error: 'BAD_PAGE' })
      const res = await appendMemoryEntry({
        memoryDir: dir,
        page,
        entry: 'x',
        author: 'agent',
        now: NOW
      })
      expect(res).toMatchObject({ ok: false, error: 'BAD_PAGE' })
    }
  })
})
