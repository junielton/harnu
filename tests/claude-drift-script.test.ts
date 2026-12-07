import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readHookEvents } from '../scripts/provider-drift/claude-drift'

describe('readHookEvents', () => {
  const dirs: string[] = []
  function sdkDir(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'harnu-drift-sdk-'))
    dirs.push(dir)
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
    return dir
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('no SDK given: hooks are not compared', () => {
    expect(readHookEvents(undefined)).toEqual({ events: null, source: null })
  })

  it('an SDK release that moved sdk.d.ts: hooks are not compared, the run goes on', () => {
    const dir = sdkDir({
      'package.json': JSON.stringify({ name: '@anthropic-ai/claude-agent-sdk', version: '9.9.9' })
    })
    const r = readHookEvents(dir)
    expect(r.events).toBeNull()
    expect(r.source).toContain('@anthropic-ai/claude-agent-sdk@9.9.9')
    expect(r.source).toContain('hook list unreadable')
  })

  it('an SDK directory with no package.json at all: hooks are not compared', () => {
    const r = readHookEvents(sdkDir({}))
    expect(r.events).toBeNull()
    expect(r.source).toContain('hook list unreadable')
  })
})
