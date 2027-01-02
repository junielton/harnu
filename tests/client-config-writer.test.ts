/**
 * T545 D5 (plan Task 10, D-8, Review Focus 1 and 4): another client's config file is edited one
 * key at a time. Every other byte stays: comments, trailing commas, CRLF line ends, unknown keys.
 * Temp dirs only, never the real home.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { findNodeAtLocation, parseTree } from 'jsonc-parser'
import { readClientConfig, patchClientConfig } from '../src/main/client-config-writer'
import { realTmpdir } from './helpers/tmp'

// One test does 1,500 rounds of real file writes: 9 s on a quiet Mac, over 30 s on a loaded one.
vi.setConfig({ testTimeout: 120_000 })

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

/**
 * Verification of E7: adding or removing a key reformatted a neighbour written on one line. Only the
 * edited key, and the comma JSON needs, may change. Each case is exact bytes, before and after.
 */
describe('only the edited key and its comma change', () => {
  const KEYS = [...WRITABLE, 'a.b']
  async function after(before: string, patch: Parameters<typeof patchClientConfig>[2]) {
    await fs.writeFile(file, before)
    const r = await patchClientConfig(file, KEYS, patch)
    expect(r.ok).toBe(true)
    return fs.readFile(file, 'utf8')
  }
  const add = { set: { model: 'x' } }
  const nested = { set: { 'a.b': true } }
  const remove = { unset: ['model'] }

  it.each([
    ['a one-line array', '{\n  "w": ["/w"]\n}\n', '{\n  "w": ["/w"],\n  "model": "x"\n}\n'],
    [
      'a one-line object',
      '{\n  "p": {"allow": ["ls"]}\n}\n',
      '{\n  "p": {"allow": ["ls"]},\n  "model": "x"\n}\n'
    ],
    ['a comment', '{\n  "w": [1,2] // mine\n}\n', '{\n  "w": [1,2], // mine\n  "model": "x"\n}\n'],
    [
      'a comment line before the brace',
      '{\n  "w": 1\n  // end\n}\n',
      '{\n  "w": 1,\n  // end\n  "model": "x"\n}\n'
    ],
    ['a trailing comma', '{\n  "w": [1],\n}\n', '{\n  "w": [1],\n  "model": "x",\n}\n'],
    [
      'CRLF, tabs and no newline',
      '{\r\n\t"w": [1]\r\n}',
      '{\r\n\t"w": [1],\r\n\t"model": "x"\r\n}'
    ],
    ['odd spacing', '{\n  "z"  :   1\n}\n', '{\n  "z"  :   1,\n  "model": "x"\n}\n'],
    ['a one-line file', '{"w":["/w"],"z":{"a":1}}\n', '{"w":["/w"],"z":{"a":1},"model":"x"}\n'],
    ['a spaced one-line file', '{ "w": [1] }', '{ "w": [1], "model": "x" }'],
    ['no key at all', '{}\n', '{\n  "model": "x"\n}\n'],
    ['only a comment', '{\n  // c\n}\n', '{\n  // c\n  "model": "x"\n}\n']
  ])('adds a key beside %s', async (_, before, expected) => {
    expect(await after(before, add)).toBe(expected)
  })

  it.each([
    [
      'inside a one-line object',
      '{\n  "a": {"c": [1]}\n}\n',
      '{\n  "a": {"c": [1], "b": true}\n}\n'
    ],
    ['inside an empty object', '{\n  "a": {}\n}\n', '{\n  "a": {"b": true}\n}\n'],
    [
      'with its missing parent',
      '{\n  "w": [1]\n}\n',
      '{\n  "w": [1],\n  "a": {\n    "b": true\n  }\n}\n'
    ]
  ])('adds a nested key %s', async (_, before, expected) => {
    expect(await after(before, nested)).toBe(expected)
  })

  it.each([
    ['first', '{\n  "model": "o", "w": ["/w"]\n}\n', '{\n  "model": "x", "w": ["/w"]\n}\n'],
    ['middle', '{"w":[1],"model":"o","z":{"a":1}}', '{"w":[1],"model":"x","z":{"a":1}}'],
    [
      'last, with a comment',
      '{\r\n\t"w": [1],\r\n\t"model": "o" // m\r\n}',
      '{\r\n\t"w": [1],\r\n\t"model": "x" // m\r\n}'
    ],
    ['the only one', '{ "model": "o" }\n', '{ "model": "x" }\n']
  ])('changes a key that is %s', async (_, before, expected) => {
    expect(await after(before, add)).toBe(expected)
  })

  it.each([
    [
      'last, after a one-line array',
      '{\n  "w": ["/w"],\n  "model": "x"\n}\n',
      '{\n  "w": ["/w"]\n}\n'
    ],
    [
      'first, before a one-line array',
      '{\n  "model": "x",\n  "w": ["/w"]\n}\n',
      '{\n  "w": ["/w"]\n}\n'
    ],
    [
      'middle, with comments around it',
      '{\n  // a\n  "w": [1,2],\n  "model": "x", // b\n  "p": {"allow":[]}\n}\n',
      '{\n  // a\n  "w": [1,2],\n  // b\n  "p": {"allow":[]}\n}\n'
    ],
    [
      'last, after a commented line',
      '{\n  "w": [1], // note\n  "model": "x"\n}\n',
      '{\n  "w": [1] // note\n}\n'
    ],
    ['last, with a trailing comma', '{\n  "w": [1],\n  "model": "x",\n}\n', '{\n  "w": [1],\n}\n'],
    ['the only one', '{\n  "model": "x"\n}\n', '{\n}\n'],
    ['the only one, on one line', '{ "model": "x" }', '{}'],
    ['first on one line', '{"model":"x","w":[1]}', '{"w":[1]}'],
    ['middle on one line', '{ "a": 1, "model": "x", "c": [2] }', '{ "a": 1, "c": [2] }'],
    ['last on one line', '{ "w": [1], "model": "x" }', '{ "w": [1] }'],
    [
      'last, with CRLF, tabs and no newline',
      '{\r\n\t"w": [1],\r\n\t"model": "x"\r\n}',
      '{\r\n\t"w": [1]\r\n}'
    ]
  ])('removes a key that is %s', async (_, before, expected) => {
    expect(await after(before, remove)).toBe(expected)
  })

  it('leaves the bytes alone when nothing changes', async () => {
    const before = '{ "w": ["/w"], "model": "x" }'
    expect(await after(before, add)).toBe(before)
    expect(await after('{ "w": ["/w"] }', remove)).toBe('{ "w": ["/w"] }')
  })
})

describe('round trip over many layouts (seeded)', () => {
  let seed = 7
  const pick = <T>(list: readonly T[]): T => {
    seed = (seed * 48271) % 2147483647
    return list[seed % list.length]
  }
  const KEYS = ['model', 'theme', 'beep', 'a.b']
  const VALUES: unknown[] = ['x', 1, true, ['/w'], { c: [1, 2] }, {}]

  function document(): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const key of ['zz', 'model', 'a', 'theme', 'beep', 'w']) {
      if (pick([true, false]))
        out[key] = key === 'a' ? pick([{}, { b: 1 }, { c: 2 }]) : pick(VALUES)
    }
    return out
  }

  function layout(value: Record<string, unknown>): string {
    const style = pick(['min', 'two', 'tab', 'crlf', 'comments', 'trailing'] as const)
    if (style === 'min') return JSON.stringify(value)
    let text = JSON.stringify(value, null, style === 'tab' ? '\t' : 2)
    if (style === 'crlf') text = text.replace(/\n/g, '\r\n')
    if (style === 'comments') text = text.replace(/,\n/g, ', // keep\n')
    if (style === 'trailing') text = text.replace(/([^{[,\s])(\n\s*[}\]])/g, '$1,$2')
    return pick([text, `${text}\n`])
  }

  it('parses to the patched object and keeps every comment', async ({ signal }) => {
    // Its own file, and no round after a timeout: the next test must not meet this one's writes.
    const own = file
    for (let round = 0; round < 600; round++) {
      signal.throwIfAborted()
      const before = layout(document())
      await fs.writeFile(own, before)
      const expected = (await readClientConfig(own)).settings
      const key = pick(KEYS)
      const remove = pick([true, false])
      const value = pick(VALUES)
      const [head, tail] = key.split('.')
      if (tail) {
        const parent = (expected[head] ?? {}) as Record<string, unknown>
        if (typeof parent !== 'object' || Array.isArray(parent)) continue
        if (!remove) expected[head] = { ...parent, [tail]: value }
        else delete parent[tail]
      } else if (remove) delete expected[head]
      else expected[head] = value
      const patch = remove ? { unset: [key] } : { set: { [key]: value } }
      // Only a comment inside the edited value itself may go with it.
      const tree = parseTree(before, [], { allowTrailingComma: true })!
      const old = findNodeAtLocation(tree, key.split('.'))
      const comments = (t: string): number => t.split('// keep').length - 1
      const inside = old ? comments(before.slice(old.offset, old.offset + old.length)) : 0
      const r = await patchClientConfig(own, KEYS, patch)
      const after = await fs.readFile(own, 'utf8')
      const context = JSON.stringify({ before, patch, after })
      expect(r.ok, context).toBe(true)
      expect((await readClientConfig(own)).settings, context).toEqual(expected)
      expect(comments(after), context).toBeGreaterThanOrEqual(comments(before) - inside)
      expect(comments(after), context).toBeLessThanOrEqual(comments(before))
    }
  })
})

/** Verification of E7: a save made a 0600 file 0644, and replaced a symlink with a regular file. */
describe.skipIf(process.platform === 'win32')('permissions, links and atomicity', () => {
  const BEFORE = '{\n  "theme": "dim"\n}\n'
  const save = () => patchClientConfig(file, WRITABLE, { set: { theme: 'github' } })
  const mode = async (p: string): Promise<number> => (await fs.stat(p)).mode & 0o777
  const make = async (p: string, m: number): Promise<void> => {
    await fs.writeFile(p, BEFORE)
    await fs.chmod(p, m)
  }

  it.each([0o600, 0o640, 0o644])('keeps a mode of %i, on the file and its backup', async (m) => {
    await make(file, m)
    expect((await save()).ok).toBe(true)
    expect(await mode(file)).toBe(m)
    expect(await mode(`${file}.backup`)).toBe(m)
  })

  it('tightens a backup that was left more open than its source', async () => {
    await make(file, 0o600)
    await make(`${file}.backup`, 0o644)
    await save()
    expect(await mode(`${file}.backup`)).toBe(0o600)
  })

  it('creates a new file as 0600', async () => {
    expect((await save()).ok).toBe(true)
    expect(await mode(file)).toBe(0o600)
  })

  it('writes through a symlink to its target and keeps the link', async () => {
    const target = path.join(path.dirname(file), 'dotfiles', 'settings.json')
    await fs.mkdir(path.dirname(target))
    await make(target, 0o600)
    await fs.symlink(target, file)
    expect((await save()).ok).toBe(true)
    expect((await fs.lstat(file)).isSymbolicLink()).toBe(true)
    expect(await fs.readFile(target, 'utf8')).toBe(BEFORE.replace('dim', 'github'))
    expect(await mode(target)).toBe(0o600)
    expect(await fs.readFile(`${file}.backup`, 'utf8')).toBe(BEFORE)
    expect(await mode(`${file}.backup`)).toBe(0o600)
  })

  it('refuses a dangling symlink with a reason, and creates nothing', async () => {
    const target = path.join(path.dirname(file), 'gone.json')
    await fs.symlink(target, file)
    const r = await save()
    expect(r.ok).toBe(false)
    expect(r.error).toContain('symlink')
    expect((await fs.lstat(file)).isSymbolicLink()).toBe(true)
    await expect(fs.stat(target)).rejects.toThrow()
  })

  it('replaces the file in one rename and leaves no temporary file', async () => {
    await make(file, 0o600)
    const before = (await fs.stat(file)).ino
    await save()
    expect((await fs.stat(file)).ino).not.toBe(before)
    expect((await fs.readdir(path.dirname(file))).sort()).toEqual([
      'settings.json',
      'settings.json.backup'
    ])
  })

  it('leaves the file as it was when the write fails', async () => {
    await make(file, 0o600)
    await fs.chmod(path.dirname(file), 0o500)
    try {
      await expect(save()).rejects.toThrow()
      expect(await fs.readFile(file, 'utf8')).toBe(BEFORE)
    } finally {
      await fs.chmod(path.dirname(file), 0o700)
    }
  })
})

/** Verification of E7, round 2: a reset could take a comment, a duplicate or a CR-only file with it. */
describe('a reset removes the key, its value and one comma, nothing else', () => {
  const KEYS = ['v', 'n.v', 'model']
  async function run(before: string, patch: Parameters<typeof patchClientConfig>[2], own = file) {
    await fs.writeFile(own, before)
    const result = await patchClientConfig(own, KEYS, patch, { backup: false })
    return { result, after: await fs.readFile(own, 'utf8') }
  }

  it.each([
    [
      'a block comment before the comma',
      '{\n  "v": 2 /* keep */,\n  "z": 1\n}\n',
      '{\n  /* keep */\n  "z": 1\n}\n'
    ],
    [
      'a line comment with the comma on the next line',
      '{\n  "v": 2 // keep\n  ,\n  "z": 1\n}\n',
      '{\n  // keep\n  "z": 1\n}\n'
    ],
    [
      'comments between the key and the value',
      '{\n  "v" /* a */: /* b */ 2,\n  "z": 1\n}\n',
      '{\n  /* a */ /* b */\n  "z": 1\n}\n'
    ]
  ])('keeps %s', async (_, before, expected) => {
    const { result, after } = await run(before, { unset: ['v'] })
    expect(result.ok).toBe(true)
    expect(after).toBe(expected)
  })

  it('keeps every comment and every other key, wherever the comments are', async ({ signal }) => {
    // As in the round trip above.
    const own = file
    let seed = 11
    const next = (n: number): number => {
      seed = (seed * 48271) % 2147483647
      return seed % n
    }
    for (let round = 0; round < 1500; round++) {
      signal.throwIfAborted()
      const eol = next(2) ? '\n' : '\r\n'
      let count = 0
      const gap = (): string => {
        const kind = next(6)
        if (kind === 0) return ` /*c${count++}*/ `
        if (kind === 1) return ` //c${count++}${eol}`
        return ['', ' ', eol, `${eol}  `][next(4)]
      }
      const value = (): string => ['1', '"a, } // x"', '["/w"]', '{}'][next(4)]
      const others = ['a', 't', 'z'].slice(0, next(4))
      const keys = [...others]
      // First, middle, last or the only one.
      keys.splice(next(others.length + 1), 0, 'v')
      const nested = next(3) === 0
      const object = (names: string[]): string =>
        '{' +
        gap() +
        names.map((k) => `"${k}"${gap()}:${gap()}${value()}${gap()}`).join(`,${gap()}`) +
        (next(4) === 0 ? `,${gap()}` : '') +
        '}'
      const inner = object(keys)
      const before = nested ? `{${gap()}"n":${gap()}${inner}${gap()}}${eol}` : `${inner}${eol}`
      const key = nested ? 'n.v' : 'v'
      await fs.writeFile(own, before)
      const expected = (await readClientConfig(own)).settings
      delete ((nested ? expected.n : expected) as Record<string, unknown>).v
      const { result, after } = await run(before, { unset: [key] }, own)
      const context = JSON.stringify({ before, after })
      expect(result.ok, context).toBe(true)
      expect((await readClientConfig(own)).settings, context).toEqual(expected)
      const comments = (t: string): string[] => t.match(/\/\*c\d+\*\/|\/\/c\d+/g) ?? []
      expect(comments(after), context).toEqual(comments(before))
    }
  })

  it.each([
    ['a reset', { unset: ['v'] }],
    ['a change', { set: { v: 3 } }],
    ['a reset of a nested key', { unset: ['n.v'] }]
  ])('refuses %s of a key written twice', async (_, patch) => {
    const before = '{\n  "v": 1,\n  "v": 2,\n  "n": { "v": 1, "v": 2 }\n}\n'
    const { result, after } = await run(before, patch)
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/written more than once/)
    expect(after).toBe(before)
  })

  it('writes nothing when the edited text would not hold the change', async () => {
    // CR alone ends a line for the parser, not for the editor: the key would land in the comment.
    const before = '{\r  "z": 1 // c\r}\r'
    const { result, after } = await run(before, { set: { model: 'x' } })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/not written/)
    expect(after).toBe(before)
  })
})
