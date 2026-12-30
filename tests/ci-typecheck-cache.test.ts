import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { mkRealTmp } from './helpers/tmp'
import { cacheKey, openCache } from '../scripts/ci/typecheck-core.mjs'

describe('cacheKey', () => {
  it('changes when any input changes, and only then', () => {
    const key = cacheKey(['v22', 'vue-tsc 3.3.7', '{}'])
    expect(cacheKey(['v22', 'vue-tsc 3.3.7', '{}'])).toBe(key)
    expect(cacheKey(['v22', 'vue-tsc 3.3.8', '{}'])).not.toBe(key)
    expect(cacheKey(['v22', 'vue-tsc 3.3.7', '{"strict":false}'])).not.toBe(key)
  })

  it('does not confuse inputs that join to the same text', () => {
    expect(cacheKey(['ab', 'c'])).not.toBe(cacheKey(['a', 'bc']))
  })
})

describe('openCache', () => {
  let dir: string
  beforeEach(() => {
    dir = mkRealTmp('harnu-typecheck-')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const publish = (project: string, key: string, text: string, pid: number) => {
    const cache = openCache(dir, project, key, pid)
    writeFileSync(cache.scratch, text)
    cache.publish()
  }

  it('starts from the last published build info of the same key', () => {
    publish('web', 'k1', 'first', 1)
    expect(readFileSync(openCache(dir, 'web', 'k1', 2).scratch, 'utf8')).toBe('first')
  })

  it('starts cold on another key, and drops the old build info once it publishes', () => {
    publish('web', 'k1', 'old', 1)
    publish('node', 'k1', 'other project', 1)
    const next = openCache(dir, 'web', 'k2', 2)
    expect(() => readFileSync(next.scratch)).toThrow(/ENOENT/)
    writeFileSync(next.scratch, 'new')
    next.publish()
    expect(readdirSync(dir).sort()).toEqual(['node.k1.tsbuildinfo', 'web.k2.tsbuildinfo'])
  })

  it('leaves the shared file and the copy of a running check alone', () => {
    publish('web', 'k1', 'shared', 1)
    const running = openCache(dir, 'web', 'k1', 2)
    writeFileSync(running.scratch, 'half writ')
    expect(readFileSync(openCache(dir, 'web', 'k1', 3).scratch, 'utf8')).toBe('shared')
    publish('web', 'k1', 'done', 4)
    expect(readFileSync(running.scratch, 'utf8')).toBe('half writ')
  })

  it('discards the copy of a check that did not finish', () => {
    publish('web', 'k1', 'shared', 1)
    openCache(dir, 'web', 'k1', 2).discard()
    expect(readdirSync(dir)).toEqual(['web.k1.tsbuildinfo'])
  })

  it('clears copies left behind by a killed check', () => {
    const killed = openCache(dir, 'web', 'k1', 1)
    writeFileSync(killed.scratch, 'x')
    const longAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
    utimesSync(killed.scratch, longAgo, longAgo)
    publish('web', 'k1', 'done', 2)
    expect(readdirSync(dir)).toEqual(['web.k1.tsbuildinfo'])
  })
})
