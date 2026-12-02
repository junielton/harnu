import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * AC-2 (code-editor S-1): the editor stack is open source friendly. Starting from every
 * `@codemirror/*` and `@lezer/*` dependency declared in package.json, walk the installed
 * dependency closure and require each package to declare the MIT license.
 */
const root = join(__dirname, '..')

interface PackageJson {
  license?: string
  dependencies?: Record<string, string>
}

function readPackage(name: string): PackageJson {
  const file = join(root, 'node_modules', name, 'package.json')
  expect(existsSync(file), `${name} is installed`).toBe(true)
  return JSON.parse(readFileSync(file, 'utf8')) as PackageJson
}

function closure(): Map<string, string | undefined> {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as PackageJson
  const queue = Object.keys(pkg.dependencies ?? {}).filter(
    (n) => n.startsWith('@codemirror/') || n.startsWith('@lezer/')
  )
  const seen = new Map<string, string | undefined>()
  while (queue.length > 0) {
    const name = queue.pop() as string
    if (seen.has(name)) continue
    const dep = readPackage(name)
    seen.set(name, dep.license)
    queue.push(...Object.keys(dep.dependencies ?? {}))
  }
  return seen
}

describe('code editor dependencies', () => {
  it('every codemirror and lezer package is MIT', () => {
    const packages = closure()
    // The editor is actually declared (an empty closure must not pass vacuously).
    expect(packages.has('@codemirror/view')).toBe(true)
    expect(packages.has('@codemirror/state')).toBe(true)
    const notMit = [...packages].filter(([, license]) => license !== 'MIT')
    expect(notMit).toEqual([])
  })
})
