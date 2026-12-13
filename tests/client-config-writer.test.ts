/**
 * T545 D5 (plan Task 10, D-8, Review Focus 1 and 4): another client's config file is edited one
 * key at a time. Every other byte stays: comments, trailing commas, CRLF line ends, unknown keys.
 * Temp dirs only, never the real home.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { readClientConfig, patchClientConfig } from '../src/main/client-config-writer'
import { realTmpdir } from './helpers/tmp'

const WRITABLE = ['theme', 'model', 'beep', 'banner']
const FIXTURE = [
  '{',
  '  // my favourite palette',
  '  "theme": "dim",',
  '  "hooks": { "preToolUse": [{ "command": "echo hi" }] },',
  '  "future": { "nested": [1, 2, 3], },',
  '  "beep": true,',
  '}',
  ''
].join('\r\n')

let file: string
beforeEach(async () => {
  const dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-client-config-'))
  file = path.join(dir, 'settings.json')
})

describe('readClientConfig', () => {
  it('parses JSON with comments and trailing commas', async () => {
    await fs.writeFile(file, FIXTURE)
    const r = await readClientConfig(file)
    expect(r).toMatchObject({ exists: true, corrupt: false, path: file })
    expect(r.settings).toEqual({
      theme: 'dim',
      hooks: { preToolUse: [{ command: 'echo hi' }] },
      future: { nested: [1, 2, 3] },
      beep: true
    })
  })

  it('reads a missing file as empty, and an unparseable one as corrupt', async () => {
    expect(await readClientConfig(file)).toMatchObject({
      exists: false,
      corrupt: false,
      settings: {}
    })
    await fs.writeFile(file, '{ "theme": ')
    expect(await readClientConfig(file)).toMatchObject({ exists: true, corrupt: true })
  })
})

describe('patchClientConfig', () => {
  it('changes exactly the span of the edited value and keeps every other byte', async () => {
    await fs.writeFile(file, FIXTURE)
    const r = await patchClientConfig(file, WRITABLE, { set: { theme: 'github' } })
    expect(r.ok).toBe(true)
    expect(await fs.readFile(file, 'utf8')).toBe(FIXTURE.replace('"dim"', '"github"'))
  })

  it('adds a new key without touching the rest, with the file’s line ends', async () => {
    await fs.writeFile(file, FIXTURE)
    await patchClientConfig(file, WRITABLE, { set: { banner: 'never' } })
    const after = await fs.readFile(file, 'utf8')
    expect(after).toContain('"banner": "never"')
    expect(after).toContain('// my favourite palette')
    expect(after).toContain('"future": { "nested": [1, 2, 3], },')
    expect(after.split('\n').every((l, i, all) => i === all.length - 1 || l.endsWith('\r'))).toBe(
      true
    )
  })

  it('removes only the unset key', async () => {
    await fs.writeFile(file, FIXTURE)
    await patchClientConfig(file, WRITABLE, { unset: ['beep'] })
    const after = await fs.readFile(file, 'utf8')
    expect(after).not.toContain('"beep"')
    expect(after).toContain('"theme": "dim"')
    expect(after).toContain('// my favourite palette')
  })

  it('refuses a path outside writable and writes nothing', async () => {
    await fs.writeFile(file, FIXTURE)
    const r = await patchClientConfig(file, WRITABLE, {
      set: { 'hooks.preToolUse': [] },
      unset: ['future']
    })
    expect(r.ok).toBe(false)
    expect(await fs.readFile(file, 'utf8')).toBe(FIXTURE)
  })

  it('never writes an unparseable file', async () => {
    await fs.writeFile(file, '{ "theme": ')
    const r = await patchClientConfig(file, WRITABLE, { set: { theme: 'github' } })
    expect(r.ok).toBe(false)
    expect(await fs.readFile(file, 'utf8')).toBe('{ "theme": ')
  })

  it('refuses every write while the client is out of its tested range', async () => {
    await fs.writeFile(file, FIXTURE)
    const r = await patchClientConfig(
      file,
      WRITABLE,
      { set: { theme: 'github' } },
      { readOnly: true }
    )
    expect(r.ok).toBe(false)
    expect(await fs.readFile(file, 'utf8')).toBe(FIXTURE)
  })

  it('creates a missing file and keeps a backup of the previous bytes', async () => {
    await patchClientConfig(file, WRITABLE, { set: { theme: 'dim' } })
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ theme: 'dim' })
    await patchClientConfig(file, WRITABLE, { set: { theme: 'github' } })
    expect(await fs.readFile(`${file}.backup`, 'utf8')).toContain('"dim"')
  })

  it('backup: false leaves no file beside the edited one (T545 E4)', async () => {
    await fs.writeFile(file, FIXTURE)
    const r = await patchClientConfig(
      file,
      WRITABLE,
      { set: { theme: 'backup-off' } },
      { backup: false }
    )
    expect(r.ok).toBe(true)
    expect(await fs.readdir(path.dirname(file))).toEqual(['settings.json'])
  })

  it('serializes concurrent patches so neither is lost', async () => {
    await fs.writeFile(file, FIXTURE)
    await Promise.all([
      patchClientConfig(file, WRITABLE, { set: { theme: 'github' } }),
      patchClientConfig(file, WRITABLE, { set: { model: 'gpt-5' } })
    ])
    const r = await readClientConfig(file)
    expect(r.settings).toMatchObject({ theme: 'github', model: 'gpt-5' })
  })
})
