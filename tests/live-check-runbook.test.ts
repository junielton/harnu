/**
 * T545 E6: the live-check runbook changes the operator's real Antigravity files. Its baseline and
 * restore steps run here exactly as the doc writes them, against a scratch `HOME`.
 *
 * `kill`, `pgrep` and `sleep` are shell functions in the runner and `agy` is a fake, so a block
 * stops no process and starts no real client.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

const ROOT = join(__dirname, '..')
const SCRIPT = 'docs/dev/live-check-T545-E6-files.sh'
const DOC = readFileSync(join(ROOT, 'docs/dev/live-check-T545-E6-antigravity.md'), 'utf8')

const bashBlocks = (text: string): string[] =>
  [...text.matchAll(/^```bash\n([\s\S]*?)^```/gm)].map((m) => m[1])
const step = (n: number): string => {
  const section = DOC.split(/^(?=#{2,3} )/m).find((s) => s.startsWith(`### ${n}.`))
  return bashBlocks(section ?? '').join('\n')
}
/** Every block that reads `$S`, except the one that sets it. */
const USERS_OF_S = bashBlocks(DOC).filter((b) => /\$\{?S\b/.test(b) && !b.includes('export S='))

const SHELLS = ['bash', 'zsh'].filter((s) => spawnSync(s, ['-c', 'true']).status === 0)
const ORIGINAL = { hooks: '{"mine":{}}\n', settings: '{"agentMode":"plan"}\n' }
const CHANGED = { hooks: '{"mine":{},"harnu":{}}\n', settings: '{"sharedServer":"auto-start"}\n' }

let dir: string
let home: string
let repo: string
let calls: string
let files: { hooks: string; settings: string }
let S: string
let KEEP: string

function write(file: string, content: string, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  if (mode) chmodSync(file, mode)
}
const read = (file: string): string | null => (existsSync(file) ? readFileSync(file, 'utf8') : null)
const real = (): { hooks: string | null; settings: string | null } => ({
  hooks: read(files.hooks),
  settings: read(files.settings)
})
const change = (): void => {
  write(files.hooks, CHANGED.hooks)
  write(files.settings, CHANGED.settings)
}
/** The content the restore saved before it wrote over the real files. */
const saved = (name: 'hooks' | 'settings'): (string | null)[] =>
  readdirSync(S)
    .filter((d) => d.startsWith('replaced-'))
    .map((d) => read(join(S, d, `${name}.json`)))

/** `0600 file`, or `0644 link -> <target>`: what a save from a client can silently change. */
const shape = (file: string): string => {
  const mode = `0${(statSync(file).mode & 0o777).toString(8)}`
  return lstatSync(file).isSymbolicLink() ? `${mode} link -> ${readlinkSync(file)}` : `${mode} file`
}
/** Replaces the path with a regular 0644 file, as a save by rename does. */
const resave = (file: string, content: string): void => {
  rmSync(file)
  write(file, content, 0o644)
}

function setup(): void {
  dir = mkdtempSync(join(realTmpdir(), 'harnu-runbook-'))
  home = join(dir, 'home')
  repo = join(dir, 'repo')
  calls = join(dir, 'calls')
  S = join(dir, 'scratch/e6-live')
  KEEP = join(repo, '.harnu/out/T545-E/live-check-backup')
  files = {
    hooks: join(home, '.gemini/config/hooks.json'),
    settings: join(home, '.gemini/antigravity-cli/settings.json')
  }
  write(files.hooks, ORIGINAL.hooks)
  write(files.settings, ORIGINAL.settings)
  for (const bin of ['agy', 'npm', 'python3']) {
    write(
      join(home, '.local/bin', bin),
      `#!/bin/sh\necho "${bin} $*" >> "$CALLS"\necho 1.6.1\n`,
      0o755
    )
  }
  mkdirSync(join(repo, 'docs/dev'), { recursive: true })
  copyFileSync(join(ROOT, SCRIPT), join(repo, SCRIPT))
  write(join(repo, '.gitignore'), '.harnu/\n')
  spawnSync('git', ['init', '-q'], { cwd: repo, env: { HOME: home, PATH: process.env.PATH } })
}

/** Every path under `HOME`, leaving `.gemini` out. */
const homeOutsideGemini = (): string[] =>
  (readdirSync(home, { recursive: true }) as string[])
    .filter((p) => p !== '.gemini' && !p.startsWith('.gemini/'))
    .sort()
/** The dated folder of the second copy that the last baseline made. */
const secondCopy = (): string => read(join(S, 'durable-copy.txt'))?.trim() ?? ''

function run(
  shell: string,
  script: string,
  opts: { env?: Record<string, string>; interactive?: boolean; children?: string } = {}
): { status: number | null; out: string } {
  const prelude = [
    'kill() { echo "kill $*" >> "$CALLS"; }',
    `pgrep() { printf '${opts.children ?? ''}'; }`,
    'sleep() { :; }',
    ''
  ].join('\n')
  const source = prelude + script + '\n'
  write(join(dir, 'run.sh'), source)
  const flags = shell === 'zsh' ? ['-f'] : ['--norc']
  const args = opts.interactive ? [...flags, '-i'] : [...flags, join(dir, 'run.sh')]
  const r = spawnSync(shell, args, {
    cwd: repo,
    encoding: 'utf8',
    input: opts.interactive ? source : undefined,
    env: {
      HOME: home,
      PATH: `${join(home, '.local/bin')}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin`,
      CALLS: calls,
      SCRATCHPAD: join(dir, 'scratch'),
      ...opts.env
    }
  })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}

describe.skipIf(process.platform === 'win32').each(SHELLS)(
  'the E6 live-check runbook in %s',
  (shell) => {
    beforeEach(setup)
    afterEach(() => rmSync(dir, { recursive: true, force: true }))

    const baseline = (): { status: number | null; out: string } => run(shell, step(0))
    const restore = (env: Record<string, string> = {}): { status: number | null; out: string } =>
      run(shell, step(5), { env: { S, REPO: repo, ...env } })
    const refused = (r: { status: number | null; out: string }): void => {
      expect(r.status, r.out).not.toBe(0)
      expect(real()).toEqual(CHANGED)
    }

    it('gives back the files that existed, and keeps what it wrote over', () => {
      expect(baseline().status).toBe(0)
      change()
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(real()).toEqual(ORIGINAL)
      expect(saved('hooks')).toEqual([CHANGED.hooks])
      expect(saved('settings')).toEqual([CHANGED.settings])
    })

    it('removes a file only when step 0 recorded that there was none', () => {
      rmSync(files.hooks)
      expect(baseline().status).toBe(0)
      change()
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(real()).toEqual({ hooks: null, settings: ORIGINAL.settings })
      expect(saved('hooks')).toEqual([CHANGED.hooks])
    })

    it('can run twice, and the second run keeps the first run save', () => {
      baseline()
      change()
      restore()
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(real()).toEqual(ORIGINAL)
      expect(saved('hooks').sort()).toEqual([ORIGINAL.hooks, CHANGED.hooks].sort())
    })

    it('refuses to take the baseline twice', () => {
      baseline()
      change()
      const again = baseline()
      expect(again.out).toContain('already')
      expect(read(join(S, 'hooks.json.before'))).toBe(ORIGINAL.hooks)
      expect(read(join(S, 'settings.json.before'))).toBe(ORIGINAL.settings)
      restore()
      expect(real()).toEqual(ORIGINAL)
    })

    it.each(['hooks', 'settings'])('changes nothing when the %s backup is missing', (name) => {
      baseline()
      change()
      rmSync(join(S, `${name}.json.before`))
      const r = restore()
      refused(r)
      expect(r.out).toContain('NOT RESTORED')
    })

    it('changes nothing when a backup was altered', () => {
      baseline()
      change()
      writeFileSync(join(S, 'hooks.json.before'), '{}')
      refused(restore())
    })

    it('changes nothing without a baseline', () => {
      mkdirSync(S, { recursive: true })
      change()
      refused(restore())
    })

    it('waits for the isolated app to be gone', () => {
      baseline()
      change()
      writeFileSync(join(S, 'harnu.pid'), `${process.pid}\n`)
      const r = restore()
      refused(r)
      expect(r.out).toContain('still running')
    })

    it('gives a 0600 file its mode back', () => {
      chmodSync(files.settings, 0o600)
      baseline()
      resave(files.settings, CHANGED.settings)
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(shape(files.settings)).toBe('0600 file')
      expect(real().settings).toBe(ORIGINAL.settings)
    })

    it.each([
      ['an absolute', (target: string) => target],
      ['a relative', () => '../../dotfiles/settings.json']
    ])('brings %s link back after a save replaced it with a file', (_name, linkTo) => {
      const target = join(home, 'dotfiles/settings.json')
      write(target, ORIGINAL.settings, 0o600)
      rmSync(files.settings)
      symlinkSync(linkTo(target), files.settings)
      baseline()
      resave(files.settings, CHANGED.settings)
      writeFileSync(target, '{"changed":"through the old link"}\n')
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(shape(files.settings)).toBe(`0600 link -> ${linkTo(target)}`)
      expect(read(target)).toBe(ORIGINAL.settings)
      expect(saved('settings')).toEqual([CHANGED.settings])
      const through = readdirSync(S).filter((d) => d.startsWith('replaced-'))
      expect(read(join(S, through[0], 'settings.target.json'))).toBe(
        '{"changed":"through the old link"}\n'
      )
    })

    it('does not write through a link the run left where a file was', () => {
      const other = join(home, 'other.json')
      write(other, 'not ours\n')
      baseline()
      rmSync(files.settings)
      symlinkSync(other, files.settings)
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(shape(files.settings)).toMatch(/ file$/)
      expect(real().settings).toBe(ORIGINAL.settings)
      expect(read(other)).toBe('not ours\n')
    })

    it('ends with a check that compares content, mode and link', () => {
      chmodSync(files.settings, 0o600)
      baseline()
      change()
      // A client run after the restore saves the settings again.
      write(
        join(home, '.local/bin/agy'),
        `#!/bin/sh\n[ "$1" = --version ] && chmod 644 "${files.settings}"\necho 1.6.1\n`,
        0o755
      )
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('differs from the baseline: settings (mode)')
    })

    it('stops no process when the app never started, and still restores', () => {
      baseline()
      change()
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(read(calls) ?? '').not.toContain('kill')
      expect(real()).toEqual(ORIGINAL)
    })

    it('puts the second copy in KEEP, private, and nothing new in HOME', () => {
      const before = homeOutsideGemini()
      const taken = baseline()
      expect(taken.status, taken.out).toBe(0)
      const copy = secondCopy()
      expect(dirname(copy)).toBe(KEEP)
      expect(taken.out).toContain(copy)
      expect(read(join(copy, 'hooks.json'))).toBe(ORIGINAL.hooks)
      expect(read(join(copy, 'settings.json'))).toBe(ORIGINAL.settings)
      expect(statSync(copy).mode & 0o777).toBe(0o700)
      change()
      restore()
      expect(homeOutsideGemini()).toEqual(before)
    })

    it.each([
      ['unset', () => undefined],
      ['empty', () => ''],
      ['not an existing folder', () => join(dir, 'nowhere')],
      ['a file', () => join(repo, '.gitignore')],
      ['the scratch folder', () => S],
      ['the scratch folder by another name', () => `${S}/../e6-live/.`],
      ['inside the scratch folder', () => join(S, 'keep')]
    ] as [string, () => string | undefined][])(
      'takes no baseline when KEEP is %s',
      (_name, keep) => {
        mkdirSync(join(S, 'keep'), { recursive: true })
        const value = keep()
        const r = run(shell, `bash "$REPO/${SCRIPT}" baseline`, {
          env: { S, REPO: repo, ...(value === undefined ? {} : { KEEP: value }) }
        })
        expect(r.status, r.out).not.toBe(0)
        expect(r.out).toContain('KEEP')
        expect(readdirSync(S)).toEqual(['keep'])
        expect(readdirSync(join(S, 'keep'))).toEqual([])
        expect(real()).toEqual(ORIGINAL)
      }
    )

    it('takes no baseline when git does not ignore the KEEP folder', () => {
      rmSync(join(repo, '.gitignore'))
      const r = baseline()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('not ignored')
      expect(existsSync(KEEP)).toBe(false)
      expect(existsSync(join(S, 'home'))).toBe(false)
    })

    it('names the recorded second copy when it cannot restore', () => {
      baseline()
      const copy = secondCopy()
      change()
      rmSync(join(S, 'hooks.json.before'))
      expect(restore().out).toContain(copy)
      expect(read(join(copy, 'hooks.json'))).toBe(ORIGINAL.hooks)
    })

    it('still says where to look when the scratch folder is gone', () => {
      baseline()
      change()
      rmSync(S, { recursive: true })
      const r = run(shell, `bash "$REPO/${SCRIPT}" restore`, {
        env: { S, REPO: repo, KEEP }
      })
      refused(r)
      expect(r.out).toContain('the folder step 0 printed')
      expect(r.out).toContain(KEEP)
    })

    it.each([
      ['unset', {}],
      ['empty', { S: '' }],
      ['a folder that is not there', { S: '/nonexistent/e6-live' }]
    ] as [string, Record<string, string>][])('does nothing at all when S is %s', (_name, env) => {
      baseline()
      change()
      rmSync(calls, { force: true })
      for (const block of USERS_OF_S) {
        const r = run(shell, block, { env: { REPO: repo, ...env } })
        expect(r.status, `${block}\n${r.out}`).not.toBe(0)
      }
      expect(real()).toEqual(CHANGED)
      expect(read(calls)).toBeNull()
    })
  }
)

describe.skipIf(!SHELLS.includes('zsh'))('the E6 live-check runbook pasted into zsh', () => {
  beforeEach(setup)
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('stops the children of the app and restores the files', () => {
    run('zsh', step(0), { interactive: true })
    change()
    writeFileSync(join(S, 'harnu.pid'), '999999\n')
    const r = run('zsh', `${step(0).split('\n(')[0]}\n${step(5)}`, {
      interactive: true,
      children: '111\\n222\\n'
    })
    expect(read(calls), r.out).toContain('kill 111\nkill 222')
    expect(real()).toEqual(ORIGINAL)
  })
})
