import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import pkg from '../package.json'

const ROOT = join(__dirname, '..')

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name)
    if (e.isDirectory()) return sources(path)
    return /\.(ts|vue)$/.test(e.name) ? [path] : []
  })
}

describe('ws stays in the main process', () => {
  it('no renderer or preload file imports ws', () => {
    const files = [...sources(join(ROOT, 'src/renderer')), ...sources(join(ROOT, 'src/preload'))]
    expect(files.length).toBeGreaterThan(0)
    const importers = files.filter((f) =>
      /from ['"]ws['"]|require\(['"]ws['"]\)/.test(readFileSync(f, 'utf8'))
    )
    expect(importers).toEqual([])
  })

  it('ws is a pinned dependency', () => {
    const deps = pkg.dependencies as Record<string, string>
    const devDeps = pkg.devDependencies as Record<string, string>
    expect(deps.ws).toMatch(/^\d+\.\d+\.\d+$/)
    expect(devDeps['@types/ws']).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
