import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import { openCache } from '../scripts/ci/prettier-cached-core.mjs'

describe('openCache (prettier-cached)', () => {
  let dir: string
  let shared: string
  beforeEach(() => {
    dir = mkRealTmp('harnu-prettier-')
    shared = join(dir, '.format-cache')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('lends the shared cache and publishes what the run wrote', () => {
    writeFileSync(shared, '["old"]')
    const cache = openCache(dir, 1)
    expect(readFileSync(cache.scratch, 'utf8')).toBe('["old"]')
    writeFileSync(cache.scratch, '["new"]')
    expect(readFileSync(shared, 'utf8')).toBe('["old"]')
    cache.close()
    expect(readFileSync(shared, 'utf8')).toBe('["new"]')
    expect(readdirSync(dir)).toEqual(['.format-cache'])
  })

  it('starts cold on a shared cache that is not valid JSON', () => {
    writeFileSync(shared, '[["1","2')
    const cache = openCache(dir, 1)
    expect(readdirSync(dir)).toEqual(['.format-cache'])
    writeFileSync(cache.scratch, '[]')
    cache.close()
    expect(readFileSync(shared, 'utf8')).toBe('[]')
  })

  it('never publishes a half-written cache', () => {
    writeFileSync(shared, '["good"]')
    const cache = openCache(dir, 1)
    writeFileSync(cache.scratch, '["ha')
    cache.close()
    expect(readFileSync(shared, 'utf8')).toBe('["good"]')
    expect(readdirSync(dir)).toEqual(['.format-cache'])
  })

  it('clears copies left by a killed run, but not those of one still running', () => {
    const killed = join(dir, '.format-cache.7.tmp')
    const running = join(dir, '.format-cache.8.tmp')
    writeFileSync(killed, '[]')
    writeFileSync(running, '[]')
    const longAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
    utimesSync(killed, longAgo, longAgo)
    openCache(dir, 1)
    expect(readdirSync(dir)).toEqual(['.format-cache.8.tmp'])
  })
})
