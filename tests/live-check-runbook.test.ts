/**
 * T545 E6: the live-check runbook changes the operator's real Antigravity files. Its blocks run
 * here exactly as the doc writes them, against a scratch `HOME`.
 *
 * `kill`, `pgrep` and `sleep` are shell functions in the runner; `agy`, `npm`, `python3` and
 * Electron are fakes, so a block stops no process and starts no real client or app. The script's
 * own `pgrep` is a fake too where it looks for `agy`: the machine may be running one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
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
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { memoryLanguageLine } from '../src/main/memory-language'
import { harnuHookGroup } from '../src/main/providers/antigravity/hook-file'
import { realTmpdir } from './helpers/tmp'

// Each case runs several shell processes: seconds apiece on a busy machine.
vi.setConfig({ testTimeout: 60_000 })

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
/** The first block of step 0, which sets every variable the later ones read. */
const ENV_BLOCK = bashBlocks(DOC).find((b) => b.includes('export S=')) ?? ''
/** For a person after a reboot: it needs no variable and no session, unlike every other block. */
const AFTER_A_REBOOT = bashBlocks(
  DOC.split(/^(?=#{2,3} )/m).find((s) => s.startsWith('### If the scratch folder is gone')) ?? ''
)[0]
const LATER_BLOCKS = bashBlocks(DOC).filter((b) => b !== ENV_BLOCK && b !== AFTER_A_REBOOT)

const SHELLS = ['bash', 'zsh'].filter((s) => spawnSync(s, ['-c', 'true']).status === 0)
const ORIGINAL = { hooks: '{"mine":{}}\n', settings: '{"agentMode":"plan"}\n' }
/** What a run writes: Harnu's hook group, and the shared server of step 3. Set by `setup`. */
let CHANGED: { hooks: string; settings: string }
/** The group the app under test writes: its script is in the run's `userData`. */
const runGroup = (): Record<string, unknown> =>
  harnuHookGroup(join(S, 'userData/antigravity/harnu-hook.sh'))
/** The group of a Harnu the operator installed, with its script elsewhere. */
const theirGroup = (): Record<string, unknown> =>
  harnuHookGroup('/Users/x/app/antigravity/harnu-hook.sh')
const SECRET = 'sk-not-to-be-printed'
/** A save through a link that the run replaced afterwards: only run changes. */
const THROUGH_LINK = '{"agentMode":"plan","trustedWorkspaces":[]}\n'
const PREFS = ['hook-prefs.json', 'statusline-prefs.json']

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
/** The folders where restores saved what they wrote over, under the second copy in KEEP. */
const replacedDirs = (): string[] =>
  readdirSync(secondCopy())
    .filter((d) => d.startsWith('replaced-'))
    .map((d) => join(secondCopy(), d))
const saved = (name: 'hooks' | 'settings'): (string | null)[] =>
  replacedDirs().map((d) => read(join(d, `${name}.json`)))
const claudeSettings = (): string => join(home, '.claude/settings.json')
const fake = (name: string, body: string): void =>
  write(join(home, '.local/bin', name), `#!/bin/sh\n${body}\n`, 0o755)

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
  CHANGED = {
    hooks: `${JSON.stringify({ mine: {}, harnu: runGroup() })}\n`,
    settings: '{"agentMode":"plan","sharedServer":"auto-start"}\n'
  }
  write(files.hooks, ORIGINAL.hooks)
  write(files.settings, ORIGINAL.settings)
  for (const bin of ['agy', 'npm', 'python3']) {
    fake(bin, `echo "${bin} $* HOME=$HOME" >> "$CALLS"\necho 1.6.1`)
  }
  // The `agy` processes the script sees are the pids in the file; anything else is the real `pgrep`.
  fake(
    'pgrep',
    'case "$*" in\n"-x agy" | *"agy( "*) [ -s "$AGY_PIDS" ] && cat "$AGY_PIDS" || exit 1 ;;\n*) exec /usr/bin/pgrep "$@" ;;\nesac'
  )
  // Stands in for the app: it says which HOME it got, and runs `agy` as the app finds it, through
  // the login shell's PATH.
  write(
    join(repo, 'node_modules/electron/cli.js'),
    [
      "const fs = require('fs')",
      "const { execFileSync } = require('child_process')",
      "const agy = execFileSync('/bin/sh', ['-lic', 'command -v agy'], { encoding: 'utf8' }).trim()",
      "execFileSync(agy, ['from-the-app'])",
      "fs.appendFileSync(process.env.CALLS, `app HOME=${process.env.HOME} agy=${agy} ${process.argv.slice(2).join(' ')}\\n`)",
      ''
    ].join('\n')
  )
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
const running = (...pids: number[]): void => write(join(dir, 'agy-pids'), `${pids.join('\n')}\n`)
/** From here on `ps` answers for these pids with the given text, and for others as it does. */
function fakePs(answers: Record<number, string>): void {
  for (const [pid, text] of Object.entries(answers)) write(join(dir, 'ps', pid), `${text}\n`)
  fake(
    'ps',
    'for a; do last=$a; done\n[ -f "$PS_FAKE/$last" ] && exec cat "$PS_FAKE/$last"\nexec /bin/ps "$@"'
  )
}
const started: ChildProcess[] = []
/** A real process that only waits: its arguments and environment are what the runbook reads. */
function sleeper(
  args: string[] = [],
  env: Record<string, string> = {},
  cwd?: string
): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', '--', ...args], {
    stdio: 'ignore',
    env,
    cwd
  })
  started.push(child)
  return child
}
const stopSleepers = (): void => started.splice(0).forEach((c) => c.kill('SIGKILL'))
const ended = (child: ChildProcess): Promise<unknown> =>
  new Promise((resolve) => child.on('exit', resolve))
/** A block run with the real `kill` and `pgrep`, so it can stop the sleepers above. */
const unstubbed = (block: string): string =>
  [
    'kill() { command kill "$@"; }',
    'pgrep() { command pgrep "$@"; }',
    'sleep() { command sleep 0.05; }',
    block
  ].join('\n')
/** The static server's port, which step 0 picked. */
const port = (): string => read(join(S, 'ports.txt'))?.split(' ')[0] ?? '1'
/** What a new shell has after the first block, as far as step 5 reads it. */
const step5Env = (): Record<string, string> => ({ S, REPO: repo, RPORT: port() })
const calledApp = (): string[] =>
  (read(calls) ?? '').split('\n').filter((l) => l.startsWith('app '))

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
      AGY_PIDS: join(dir, 'agy-pids'),
      PS_FAKE: join(dir, 'ps'),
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
    afterEach(() => {
      stopSleepers()
      rmSync(dir, { recursive: true, force: true })
    })

    const baseline = (): { status: number | null; out: string } => run(shell, step(0))
    const restore = (env: Record<string, string> = {}): { status: number | null; out: string } =>
      run(shell, step(5), { env: { ...step5Env(), ...env } })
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
      // The app made the file, so it holds Harnu's group and nothing else.
      const madeByTheApp = JSON.stringify({ harnu: runGroup() })
      write(files.hooks, madeByTheApp)
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(real()).toEqual({ hooks: null, settings: ORIGINAL.settings })
      expect(saved('hooks')).toEqual([madeByTheApp])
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

    // E8's bridge writes a secret key in userData, which the app removes when it quits.
    const KEY = 'c0ffee'.repeat(11).slice(0, 64)
    const bridgeFiles = [
      'hook-proof-key',
      'hook-proof-key.41.tmp',
      'hook-endpoint',
      'hook-endpoint.41.tmp'
    ]
    const leftByACrash = (): void =>
      bridgeFiles.forEach((f) => write(join(S, 'userData', f), `${KEY}\n`, 0o600))
    const stillThere = (): string[] => bridgeFiles.filter((f) => existsSync(join(S, 'userData', f)))
    const holdingTheKey = (root: string): string[] =>
      readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => {
        const file = join(root, f)
        return statSync(file).isFile() && readFileSync(file, 'utf8').includes(KEY)
      })

    it.each([
      ['a restore', ''],
      ['a refused restore', `{"env":"${SECRET}"}`]
    ])('removes the key a crashed app left, at %s, and copies it nowhere', (_name, edit) => {
      baseline()
      change()
      leftByACrash()
      if (edit) write(files.settings, edit)
      const r = restore()
      expect(r.status === 0, r.out).toBe(!edit)
      expect(stillThere()).toEqual([])
      expect(holdingTheKey(KEEP)).toEqual([])
      expect(r.out).not.toContain(KEY)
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
      const app = sleeper([`--user-data-dir=${S}/userData`])
      writeFileSync(join(S, 'harnu.pid'), `${app.pid}\n`)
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
      writeFileSync(target, THROUGH_LINK)
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(shape(files.settings)).toBe(`0600 link -> ${linkTo(target)}`)
      expect(read(target)).toBe(ORIGINAL.settings)
      expect(saved('settings')).toEqual([CHANGED.settings])
      expect(read(join(replacedDirs()[0], 'settings.target.json'))).toBe(THROUGH_LINK)
    })

    it('does not write through a link that appeared where a file was', () => {
      const other = join(home, 'other.json')
      write(other, 'not ours\n')
      baseline()
      rmSync(files.settings)
      symlinkSync(other, files.settings)
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('link')
      expect(shape(files.settings)).toContain(`link -> ${other}`)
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

    it('stops a helper that outlived the app, then restores', async () => {
      baseline()
      change()
      // As an orphaned Electron helper: only its arguments name the run.
      const helper = sleeper([`--user-data-dir=${S}/userData`])
      const gone = ended(helper)
      const r = run(shell, unstubbed(step(5)), { env: step5Env() })
      expect(r.status, r.out).toBe(0)
      expect(real()).toEqual(ORIGINAL)
      await gone
      expect(helper.signalCode).toBe('SIGTERM')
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

    // F1: restore only overwrites what the run itself writes.
    it.each([
      ['a setting the operator edited', 'settings', { agentMode: 'accept-edits' }, 'agentMode'],
      ['a key the operator added', 'settings', { agentMode: 'plan', env: SECRET }, 'env'],
      [
        'another shared-server value',
        'settings',
        { agentMode: 'plan', sharedServer: SECRET },
        'sharedServer'
      ],
      ['a key the operator removed', 'settings', { sharedServer: 'auto-start' }, 'agentMode'],
      ['a hook group of the operator', 'hooks', { mine: {}, other: SECRET, harnu: {} }, 'other'],
      [
        'a folder trusted outside the scratch folder',
        'settings',
        { agentMode: 'plan', trustedWorkspaces: ['/elsewhere'] },
        'trustedWorkspaces'
      ],
      [
        'a sibling of the scratch folder',
        'settings',
        { agentMode: 'plan', trustedWorkspaces: ['SCRATCH-other'] },
        'trustedWorkspaces'
      ]
    ] as [string, 'hooks' | 'settings', object, string][])(
      'changes neither file when there is %s, and names the key only',
      (_name, file, content, key) => {
        baseline()
        change()
        write(files[file], JSON.stringify(content).replace('SCRATCH', S) + '\n')
        const before = real()
        const r = restore()
        expect(r.status, r.out).not.toBe(0)
        expect(r.out).toContain('NOT RESTORED')
        expect(r.out).toContain(`${file}.json`)
        expect(r.out).toContain(key)
        expect(r.out).not.toContain(SECRET)
        expect(real()).toEqual(before)
        expect(replacedDirs()).toEqual([])
      }
    )

    it.each(['not json', '[]', '{"mine":{},}'])('changes nothing when a file became %s', (text) => {
      baseline()
      change()
      writeFileSync(files.hooks, text)
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('hooks.json')
      expect(real()).toEqual({ hooks: text, settings: CHANGED.settings })
    })

    it('counts folders trusted under the scratch folder as the run', () => {
      baseline()
      change()
      const trusted = [join(S, 'ws-start'), join(realpathSync(S), 'ws-server'), S]
      write(files.settings, JSON.stringify({ agentMode: 'plan', trustedWorkspaces: trusted }))
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(real()).toEqual(ORIGINAL)
    })

    it('keeps a folder the operator had trusted, and refuses when it is gone', () => {
      const mine = '{"trustedWorkspaces":["/w"]}\n'
      writeFileSync(files.settings, mine)
      baseline()
      write(files.settings, JSON.stringify({ trustedWorkspaces: [join(S, 'ws-start')] }))
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      write(files.settings, JSON.stringify({ trustedWorkspaces: ['/w', join(S, 'ws-start')] }))
      expect(restore().status).toBe(0)
      expect(real().settings).toBe(mine)
    })

    it('does not delete a file that did not exist when someone else wrote to it', () => {
      rmSync(files.hooks)
      baseline()
      write(files.hooks, `{"harnu":{},"mine":"${SECRET}"}`)
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('mine')
      expect(r.out).not.toContain(SECRET)
      expect(read(files.hooks)).toContain(SECRET)
    })

    it('puts back a file that is gone', () => {
      baseline()
      change()
      rmSync(files.settings)
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(real()).toEqual(ORIGINAL)
    })

    it('changes nothing when the file a link points to was edited', () => {
      const target = join(home, 'dotfiles/settings.json')
      write(target, ORIGINAL.settings)
      rmSync(files.settings)
      symlinkSync(target, files.settings)
      baseline()
      resave(files.settings, CHANGED.settings)
      writeFileSync(target, `{"agentMode":"plan","env":"${SECRET}"}`)
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('env')
      expect(read(target)).toContain(SECRET)
    })

    it('keeps what it wrote over after the scratch folder is deleted', () => {
      baseline()
      change()
      restore()
      const dirs = replacedDirs()
      rmSync(S, { recursive: true })
      expect(dirs).toHaveLength(1)
      expect(dirname(dirname(dirs[0]))).toBe(KEEP)
      expect(read(join(dirs[0], 'settings.json'))).toBe(CHANGED.settings)
    })

    it('takes no baseline of a file it could not compare later', () => {
      writeFileSync(files.settings, '// a comment\n{}\n')
      const r = baseline()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('settings.json')
      expect(existsSync(join(S, 'home'))).toBe(false)
      expect(readdirSync(KEEP)).toEqual([])
    })

    it('does not advise a restore that would refuse', () => {
      baseline()
      change()
      restore()
      writeFileSync(files.settings, '{"agentMode":"accept-edits"}')
      const r = run(shell, `bash "$REPO/${SCRIPT}" verify`, { env: { S, REPO: repo } })
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('agentMode')
      expect(r.out).not.toContain('use: restore')
    })

    // One agy version for the whole run: it updated itself in the middle of the first one.
    const version = (label: string): { status: number | null; out: string } =>
      run(shell, `bash "${join(repo, SCRIPT)}" version '${label}'`, {
        env: { S, AGY_CLI_DISABLE_AUTO_UPDATE: '' }
      })

    it('records the version of a check, and allows one repeat when agy changed', () => {
      expect(baseline().status).toBe(0)
      expect(version('one, before').status).toBe(0)
      write(join(S, 'ws-start/hooks.log'), 'SessionStart {}\n')
      write(join(S, 'ws-server/server.txt'), '')
      fake('agy', 'echo 1.6.2')
      const first = version('one, after')
      expect(first.status, first.out).not.toBe(0)
      expect(first.out).toContain('Repeat them all from step 2, once')
      expect(read(join(S, 'versions.log'))).toContain('one, after')
      // The repeat must not read what the first pass left.
      expect(read(join(S, 'ws-start/hooks.log'))).toBeNull()
      expect(read(join(S, 'ws-server/server.txt'))).toBeNull()
      expect(read(join(S, 'ws-start/hooks.log.first-pass'))).toBe('SessionStart {}\n')
      expect(version('two, before').status).toBe(0)
    })

    it('ends the checks when agy changes a second time', () => {
      expect(baseline().status).toBe(0)
      fake('agy', 'echo 1.6.2')
      expect(version('one, after').status).not.toBe(0)
      fake('agy', 'echo 1.6.3')
      for (const label of ['two, before', 'two, after']) {
        const r = version(label)
        expect(r.status, r.out).not.toBe(0)
        expect(r.out).toContain('agy changed a second time')
      }
    })

    it('saves the conversation ids before a check can be repeated over them', () => {
      expect(baseline().status).toBe(0)
      const id = '01234567-0123-0123-0123-0123456789ab'
      write(join(S, 'ws-policy/hooks.log'), `Stop {"conversationId":"${id}"}\n`)
      expect(version('pins, after').status).toBe(0)
      expect(version('pins, again').status).toBe(0)
      expect(read(join(S, 'conversation-ids.txt'))).toBe(`${id}\n`)
    })

    it('turns the updater off for every agy the script and the app start', () => {
      expect(baseline().status).toBe(0)
      fake('agy', 'echo "agy updates-off=$AGY_CLI_DISABLE_AUTO_UPDATE" >> "$CALLS"\necho 1.6.1')
      rmSync(calls, { force: true })
      expect(version('env, before').out).toContain('version at env, before')
      expect(read(calls)).toContain('agy updates-off=true')
      expect(read(join(ROOT, SCRIPT))).toContain(
        'export AGY_CLI_DISABLE_AUTO_UPDATE=true\nHOME="$(cat "$run/home")" exec'
      )
    })

    // The checks a planted fault used to get past.
    const changesAfterTheRestore = (body: string): { status: number | null; out: string } => {
      fake('agy', `if [ "$1" = --version ]; then ${body}; fi\necho 1.6.1`)
      return restore()
    }

    it('ends with a check of the content', () => {
      baseline()
      change()
      const r = changesAfterTheRestore(`printf '%s' '{"agentMode":"plan" }' > "${files.settings}"`)
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('differs from the baseline: settings (content)')
    })

    it('ends with a check of the link', () => {
      const target = join(home, 'dotfiles/settings.json')
      write(target, ORIGINAL.settings, 0o644)
      chmodSync(target, 0o644)
      rmSync(files.settings)
      symlinkSync(target, files.settings)
      baseline()
      change()
      const r = changesAfterTheRestore(
        `rm "${files.settings}"; cp -p "${target}" "${files.settings}"`
      )
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('differs from the baseline: settings (link)')
    })

    it('checks each file after writing it', () => {
      baseline()
      change()
      fake('mv', 'printf junk > "$3"')
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('NOT RESTORED')
      expect(r.out).toContain('content')
    })

    it('takes no baseline when the copy differs from the file', () => {
      fake('cp', 'case "$3" in *.json.before) printf junk > "$3" ;; *) /bin/cp "$@" ;; esac')
      const r = baseline()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('differs')
      expect(existsSync(join(S, 'home'))).toBe(false)
    })

    it('restores only into the HOME the baseline came from', () => {
      baseline()
      change()
      const other = join(dir, 'other-home')
      write(join(other, '.gemini/antigravity-cli/settings.json'), CHANGED.settings)
      const r = restore({ HOME: other })
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('no baseline for HOME=')
      expect(read(join(other, '.gemini/antigravity-cli/settings.json'))).toBe(CHANGED.settings)
    })

    it('restores a file the operator keeps read only, twice', () => {
      chmodSync(files.settings, 0o400)
      baseline()
      resave(files.settings, CHANGED.settings)
      chmodSync(files.settings, 0o400)
      for (const attempt of [1, 2]) {
        const r = restore()
        expect(r.status, `${attempt}: ${r.out}`).toBe(0)
      }
      expect(shape(files.settings)).toBe('0400 file')
      expect(real().settings).toBe(ORIGINAL.settings)
    })

    // F4, F5: a later run must not record the earlier run's files as the originals.
    it('takes no new baseline while an earlier run was not verified', () => {
      baseline()
      const first = secondCopy()
      change()
      const again = (scratch: string): { status: number | null; out: string } =>
        run(shell, step(0), { env: { SCRATCHPAD: join(dir, scratch) } })
      const r = again('later')
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain(first)
      expect(existsSync(join(dir, 'later/e6-live/home'))).toBe(false)
      expect(restore().status).toBe(0)
      expect(again('later').status).toBe(0)
    })

    it('says to start again elsewhere after a baseline that stopped half-way', () => {
      fake('cp', 'case "$3" in */settings.json.before) exit 1 ;; *) /bin/cp "$@" ;; esac')
      expect(baseline().status).not.toBe(0)
      rmSync(join(home, '.local/bin/cp'))
      const r = baseline()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('new scratch folder')
      expect(r.out).not.toContain('use: restore')
      expect(run(shell, step(0), { env: { SCRATCHPAD: join(dir, 'fresh') } }).status).toBe(0)
    })

    // F2: nothing outside `$S` but the two files.
    /** Step 1, then wait for the app it left in the background. */
    const launch = (): { status: number | null; out: string } =>
      run(
        shell,
        [
          ENV_BLOCK,
          step(1),
          'result=$?; n=0',
          'while [ -f "$S/harnu.pid" ] && command kill -0 "$(cat "$S/harnu.pid")" 2>/dev/null &&',
          '  [ $n -lt 200 ]; do command sleep 0.05; n=$((n + 1)); done',
          'exit $result'
        ].join('\n')
      )

    it('writes both preference files before the baseline', () => {
      fake('cp', 'exit 1')
      expect(baseline().status).not.toBe(0)
      for (const prefs of PREFS) {
        expect(read(join(S, 'userData', prefs))).toBe('{"enabled": false}\n')
      }
    })

    it.each(
      PREFS.flatMap((p) => [
        [p, null],
        [p, '{"enabled": true}\n']
      ])
    )('does not start the app when %s is %j', (prefs, content) => {
      baseline()
      const file = join(S, 'userData', prefs as string)
      if (content === null) rmSync(file)
      else writeFileSync(file, content)
      const r = launch()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain(prefs)
      expect(calledApp()).toEqual([])
    })

    it('starts the app with its own HOME, and agy with the real one', () => {
      baseline()
      const r = launch()
      const app = calledApp()
      expect(app, r.out).toHaveLength(1)
      expect(app[0]).toContain(`app HOME=${S}/apphome agy=${S}/bin/agy `)
      expect(app[0]).toContain(`--user-data-dir=${S}/userData`)
      expect(read(calls)).toContain(`agy from-the-app HOME=${home}\n`)
      expect(readlinkSync(join(S, 'apphome/.gemini'))).toBe(join(home, '.gemini'))
      // The app runs a login shell with this HOME, and some Linux profiles create `.cache` in it.
      const entries = (readdirSync(join(S, 'apphome')) as string[]).filter((e) => e !== '.cache')
      expect(entries.sort()).toEqual(['.gemini', '.profile'])
    })

    it('removes the link to the real folder at the end, and nothing behind it', () => {
      baseline()
      launch()
      write(join(home, '.gemini/keep-me'), 'mine\n')
      rmSync(join(S, 'harnu.pid'))
      rmSync(join(S, 'static.pid'))
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(() => lstatSync(join(S, 'apphome/.gemini'))).toThrow()
      expect(read(join(home, '.gemini/keep-me'))).toBe('mine\n')
    })

    it.each([
      ['its content', () => writeFileSync(claudeSettings(), `{"env":"${SECRET}-2"}`), 'content'],
      ['its mode', () => chmodSync(claudeSettings(), 0o644), 'mode'],
      [
        'a file that became a link',
        () => {
          renameSync(claudeSettings(), `${claudeSettings()}.moved`)
          symlinkSync(`${claudeSettings()}.moved`, claudeSettings())
        },
        'link'
      ],
      ['its removal', () => rmSync(claudeSettings()), 'content']
    ] as [string, () => void, string][])(
      'reports a change to the Claude settings: %s',
      (_name, edit, what) => {
        write(claudeSettings(), `{"env":"${SECRET}"}`, 0o600)
        const taken = baseline()
        change()
        edit()
        const after = read(claudeSettings())
        const r = restore()
        expect(r.status, r.out).not.toBe(0)
        expect(r.out).toContain('.claude/settings.json')
        expect(r.out).toContain(what)
        expect(`${taken.out}${r.out}`).not.toContain(SECRET)
        expect(read(claudeSettings())).toBe(after)
        expect(real()).toEqual(ORIGINAL)
      }
    )

    it('reports a Claude settings file that appeared', () => {
      baseline()
      write(claudeSettings(), '{}')
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('.claude/settings.json')
    })

    it('copies no Claude setting anywhere', () => {
      write(claudeSettings(), `{"env":"${SECRET}"}`)
      baseline()
      launch()
      change()
      for (const root of [S, KEEP]) {
        for (const f of readdirSync(root, { recursive: true }) as string[]) {
          const file = join(root, f)
          if (f.startsWith('apphome') || !statSync(file).isFile()) continue
          expect(read(file), file).not.toContain(SECRET)
        }
      }
    })

    // Step 0 prints nothing of what is in the files.
    it('prints no content of the settings it records', () => {
      writeFileSync(
        files.settings,
        `{"agentMode":"plan","toolPermission":"proceed","env":"${SECRET}"}`
      )
      const r = baseline()
      expect(r.status, r.out).toBe(0)
      expect(r.out).not.toContain(SECRET)
      expect(read(join(S, 'operator-modes.txt'))).toBe('agentMode=plan\ntoolPermission=proceed\n')
    })

    // F3: every variable is there in a later shell, or the block says so.
    it('gives a later shell every variable the blocks read', () => {
      baseline()
      const exported = run(shell, `${ENV_BLOCK}\nenv -0 > "${join(dir, 'env')}"`)
      expect(exported.status, exported.out).toBe(0)
      const env = Object.fromEntries(
        readFileSync(join(dir, 'env'), 'utf8')
          .split('\0')
          .filter((l) => /^(S|REPO|MAIN|KEEP|RPORT|CDP_PORT|REVIEW|ASK|RM)=/.test(l))
          .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
      )
      for (const block of LATER_BLOCKS) {
        const r = run(shell, `set -u\n${block}`, { env })
        expect(r.out, block).not.toMatch(
          /unbound variable|parameter not set|command not found: cap|cap: command not found/
        )
      }
      const settings = (read(calls) ?? '').match(/--settings=\S*/g) ?? []
      // The two grant pins, the ask rule, row 3r and the six print-mode replies.
      expect(settings.length).toBeGreaterThanOrEqual(10)
      expect(settings.every((s) => s.startsWith('--settings={'))).toBe(true)
    })

    it('stops with a message in a shell that has only the scratch folder', () => {
      baseline()
      for (const block of LATER_BLOCKS) {
        rmSync(calls, { force: true })
        const r = run(shell, block, { env: { S } })
        expect(r.status, block).not.toBe(0)
        expect(r.out, block).toContain('first block')
        expect(read(calls), block).toBeNull()
      }
    })

    // Only the run's own hook group counts as the run's.
    const theirHooks = (harnu: unknown): string => `${JSON.stringify({ mine: {}, harnu })}\n`

    it.each([
      ['installed by their own Harnu', () => theirGroup()],
      ['switched off by hand', () => ({ ...runGroup(), enabled: false })],
      [
        'given a hook of theirs',
        () => ({ ...runGroup(), Stop: [{ type: 'command', command: 'x' }] })
      ],
      ['emptied', () => ({})]
    ] as [string, () => unknown][])(
      'changes neither file when the harnu group was %s',
      (_name, group) => {
        baseline()
        change()
        write(files.hooks, theirHooks(group()))
        const r = restore()
        expect(r.status, r.out).not.toBe(0)
        expect(r.out).toContain('hooks.json: harnu')
        expect(real()).toEqual({ hooks: theirHooks(group()), settings: CHANGED.settings })
      }
    )

    it('changes neither file when their own group was removed during the run', () => {
      writeFileSync(files.hooks, theirHooks(theirGroup()))
      baseline()
      change()
      write(files.hooks, ORIGINAL.hooks)
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('hooks.json: harnu')
      expect(read(files.hooks)).toBe(ORIGINAL.hooks)
    })

    it('gives their own group back after the run replaced it', () => {
      writeFileSync(files.hooks, theirHooks(theirGroup()))
      baseline()
      change()
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(read(files.hooks)).toBe(theirHooks(theirGroup()))
    })

    // The operator's `agy` is never stopped.
    const serverStopped = (): boolean => (read(calls) ?? '').includes('agy server stop ')

    it('takes no baseline while an agy is running, and names it', () => {
      running(4242, 4343)
      const r = baseline()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('4242')
      expect(r.out).toContain('4343')
      expect(existsSync(join(S, 'home'))).toBe(false)
      expect(existsSync(KEEP) ? readdirSync(KEEP) : []).toEqual([])
      expect(read(calls)).toBeNull()
    })

    it('stops the shared server when every agy running is from this run', () => {
      baseline()
      change()
      running(4242)
      fakePs({ 4242: `agy server HOME=${home} S=${S} PATH=/usr/bin` })
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(serverStopped()).toBe(true)
    })

    it('knows this run by the environment a real process carries', () => {
      baseline()
      change()
      running(sleeper([], { S, HOME: home }).pid ?? 0)
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(serverStopped()).toBe(true)
    })

    it.each([
      ['has no S', () => `agy HOME=${home}`],
      ['has another S', () => `agy S=${S}-other HOME=${home}`],
      ['cannot be read', () => '']
    ] as [string, () => string][])(
      'leaves the shared server alone when one agy %s, says so, and goes on',
      (_name, other) => {
        baseline()
        change()
        running(4242, 4343)
        fakePs({ 4242: `agy server S=${S} HOME=${home}`, 4343: other() })
        const r = restore()
        expect(r.status, r.out).toBe(0)
        expect(serverStopped()).toBe(false)
        expect(r.out).toContain('4343')
        expect(real()).toEqual(ORIGINAL)
      }
    )

    it('has no server to stop when no agy is running', () => {
      baseline()
      change()
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(serverStopped()).toBe(false)
    })

    // A refusal says how to finish.
    const theirEdit = (): string =>
      JSON.stringify({
        agentMode: 'plan',
        env: SECRET,
        sharedServer: 'auto-start',
        trustedWorkspaces: [join(S, 'ws-start'), '/elsewhere']
      })
    const keepEdits = (): { status: number | null; out: string } =>
      run(shell, `bash "$REPO/${SCRIPT}" keep-edits`, { env: { S, REPO: repo } })
    const json = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'))

    it('says what of the run is still there, to keep S, and both ways to finish', () => {
      baseline()
      change()
      write(files.settings, theirEdit())
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('hooks.json: harnu')
      expect(r.out).toContain('settings.json: sharedServer, trustedWorkspaces')
      expect(r.out).toContain(`KEEP ${S}`)
      expect(r.out).toContain('undo')
      expect(r.out).toContain('keep-edits')
      expect(r.out).not.toContain(SECRET)
    })

    it('goes on with the rest of step 5 after a refusal, and does not finish the run', () => {
      baseline()
      change()
      write(files.settings, theirEdit())
      const id = '01234567-0123-0123-0123-0123456789ab'
      const conversation = join(home, '.gemini/antigravity-cli/brain', id)
      mkdirSync(conversation, { recursive: true })
      write(join(S, 'conversation-ids.txt'), `${id}\n`)
      const r = restore()
      expect(r.status, r.out).not.toBe(0)
      expect(existsSync(conversation)).toBe(false)
      expect(existsSync(join(secondCopy(), 'finished'))).toBe(false)
    })

    it('removes a conversation only the app ledger knows, and none from a folder outside S', () => {
      baseline()
      change()
      const brain = (id: string): string => join(home, '.gemini/antigravity-cli/brain', id)
      const ours = '01234567-0123-0123-0123-0123456789ab'
      const theirs = 'fedcba98-0123-0123-0123-0123456789ab'
      for (const id of [ours, theirs]) mkdirSync(brain(id), { recursive: true })
      // A run that stopped before E8's block recorded its ids.
      write(
        join(S, 'userData/own-sessions.json'),
        JSON.stringify({
          providers: {
            antigravity: [
              { nativeId: ours, cwd: join(S, 'ws-doc') },
              { nativeId: theirs, cwd: join(home, 'work/ws-doc') }
            ]
          }
        })
      )
      const r = restore()
      expect(r.status, r.out).toBe(0)
      expect(existsSync(brain(ours))).toBe(false)
      expect(existsSync(brain(theirs))).toBe(true)
    })

    it('keeps the operator edit and removes only what the run added', () => {
      chmodSync(files.settings, 0o600)
      baseline()
      change()
      write(files.settings, theirEdit())
      const r = keepEdits()
      expect(r.status, r.out).toBe(0)
      expect(json(files.settings)).toEqual({
        agentMode: 'plan',
        env: SECRET,
        trustedWorkspaces: ['/elsewhere']
      })
      expect(json(files.hooks)).toEqual({ mine: {} })
      expect(shape(files.settings)).toBe('0600 file')
      expect(r.out).not.toContain(SECRET)
      expect(saved('settings')).toEqual([theirEdit()])
      expect(saved('hooks')).toEqual([CHANGED.hooks])
      expect(existsSync(join(secondCopy(), 'finished'))).toBe(true)
      expect(run(shell, step(0), { env: { SCRATCHPAD: join(dir, 'later') } }).status).toBe(0)
    })

    it('puts back the values the run replaced, and leaves a value the operator chose', () => {
      writeFileSync(files.hooks, theirHooks(theirGroup()))
      writeFileSync(files.settings, '{"sharedServer":"off"}\n')
      baseline()
      change()
      write(files.settings, '{"sharedServer":"auto-start","agentMode":"plan"}')
      expect(keepEdits().status).toBe(0)
      expect(json(files.hooks)).toEqual({ mine: {}, harnu: theirGroup() })
      expect(json(files.settings)).toEqual({ sharedServer: 'off', agentMode: 'plan' })
      write(files.settings, '{"sharedServer":"on-demand"}')
      expect(keepEdits().status).toBe(0)
      expect(json(files.settings)).toEqual({ sharedServer: 'on-demand' })
    })

    it('removes a file the run made, unless the operator wrote to it', () => {
      rmSync(files.hooks)
      rmSync(files.settings)
      baseline()
      write(files.hooks, JSON.stringify({ harnu: runGroup() }))
      write(files.settings, `{"sharedServer":"auto-start","env":"${SECRET}"}`)
      const r = keepEdits()
      expect(r.status, r.out).toBe(0)
      expect(existsSync(files.hooks)).toBe(false)
      expect(json(files.settings)).toEqual({ env: SECRET })
    })

    it('writes through a link that is still there', () => {
      const target = join(home, 'dotfiles/settings.json')
      write(target, ORIGINAL.settings, 0o644)
      rmSync(files.settings)
      symlinkSync(target, files.settings)
      baseline()
      writeFileSync(target, theirEdit())
      expect(keepEdits().status).toBe(0)
      expect(readlinkSync(files.settings)).toBe(target)
      expect(json(target)).toMatchObject({ env: SECRET })
      expect(json(target)).not.toHaveProperty('sharedServer')
    })

    it('does not finish while a hook still runs a script in S, and says to take it out', () => {
      baseline()
      change()
      const off = theirHooks({ ...runGroup(), enabled: false })
      write(files.hooks, off)
      const r = keepEdits()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('by hand')
      expect(read(files.hooks)).toBe(off)
      expect(existsSync(join(secondCopy(), 'finished'))).toBe(false)
    })

    it('takes the run entries out of a replaced link and its target, and says so', () => {
      const target = join(home, 'dotfiles/settings.json')
      write(target, ORIGINAL.settings, 0o644)
      rmSync(files.settings)
      symlinkSync(target, files.settings)
      baseline()
      writeFileSync(target, CHANGED.settings)
      resave(files.settings, theirEdit())
      const r = keepEdits()
      expect(r.status, r.out).toBe(0)
      expect(r.out).toContain('was a link')
      expect(json(target)).not.toHaveProperty('sharedServer')
      expect(json(files.settings)).not.toHaveProperty('sharedServer')
    })

    it('gives a file its mode back when a save during the run loosened it', () => {
      chmodSync(files.settings, 0o600)
      baseline()
      change()
      resave(files.settings, theirEdit())
      const r = keepEdits()
      expect(r.status, r.out).toBe(0)
      expect(shape(files.settings)).toBe('0600 file')
      expect(r.out).toContain('mode 600 back')
    })

    it('gives the mode back when there is no entry of the run left to remove', () => {
      chmodSync(files.settings, 0o400)
      baseline()
      resave(files.settings, '{"env":"theirs"}\n')
      expect(keepEdits().status).toBe(0)
      expect(shape(files.settings)).toBe('0400 file')
      expect(read(files.settings)).toBe('{"env":"theirs"}\n')
    })

    it.each([
      ['600', '640'],
      ['644', '600'],
      ['755', '644']
    ])('keeps a mode the operator set (%s to %s), and says so', (before, after) => {
      chmodSync(files.settings, parseInt(before, 8))
      baseline()
      change()
      chmodSync(files.settings, parseInt(after, 8))
      const r = keepEdits()
      expect(r.status, r.out).toBe(0)
      expect(shape(files.settings)).toBe(`0${after} file`)
      expect(r.out).toContain(`has mode ${after}`)
    })

    it('says what else a rewrite changes, and where the untouched file is', () => {
      baseline()
      change()
      const r = keepEdits()
      expect(r.out).toContain('layout')
      expect(r.out).toContain('2^53')
      expect(r.out).toContain('replaced-')
    })

    it('says how to finish after an edit that added a comment, and that way works', () => {
      baseline()
      change()
      const commented = `// mine\n${theirEdit()}`
      write(files.settings, commented)
      const r = keepEdits()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('comment')
      expect(real().settings).toBe(commented)
      write(files.settings, theirEdit())
      expect(keepEdits().status).toBe(0)
      expect(existsSync(join(secondCopy(), 'finished'))).toBe(true)
    })

    it('keeps no edit while the isolated app is up', () => {
      baseline()
      change()
      const app = sleeper([`--user-data-dir=${S}/userData`])
      writeFileSync(join(S, 'harnu.pid'), `${app.pid}\n`)
      const r = keepEdits()
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('still running')
      expect(real()).toEqual(CHANGED)
      expect(existsSync(join(secondCopy(), 'finished'))).toBe(false)
    })

    it('removes nothing while a file cannot be read', () => {
      baseline()
      change()
      writeFileSync(files.settings, 'not json')
      const r = keepEdits()
      expect(r.status, r.out).not.toBe(0)
      expect(real()).toEqual({ hooks: CHANGED.hooks, settings: 'not json' })
      expect(existsSync(join(secondCopy(), 'finished'))).toBe(false)
    })

    // A saved PID may be another program's by now.
    it('stops nothing that does not carry this run, whatever PID was saved', async () => {
      baseline()
      change()
      const [a, b] = [sleeper(), sleeper(['-m', 'http.server', '1', '--bind'])]
      writeFileSync(join(S, 'harnu.pid'), `${a.pid}\n`)
      writeFileSync(join(S, 'static.pid'), `${b.pid}\n`)
      const r = run(shell, unstubbed(step(5)), { env: step5Env() })
      expect(r.status, r.out).toBe(0)
      expect(real()).toEqual(ORIGINAL)
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect([a.exitCode, a.signalCode, b.exitCode, b.signalCode]).toEqual([null, null, null, null])
    })

    it('stops its own app and server by the saved PIDs', async () => {
      baseline()
      change()
      const app = sleeper(['out/main/index.js', `--user-data-dir=${S}/userData`])
      const server = sleeper(['-m', 'http.server', port(), '--bind', '127.0.0.1'])
      const gone = Promise.all([ended(app), ended(server)])
      writeFileSync(join(S, 'harnu.pid'), `${app.pid}\n`)
      writeFileSync(join(S, 'static.pid'), `${server.pid}\n`)
      const r = run(shell, unstubbed(step(5)), { env: step5Env() })
      expect(r.status, r.out).toBe(0)
      await gone
      expect([app.signalCode, server.signalCode]).toEqual(['SIGTERM', 'SIGTERM'])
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
    fakePs({ 999999: `node out/main/index.js --user-data-dir=${S}/userData` })
    const r = run('zsh', `${step(0).split('\n(')[0]}\n${step(5)}`, {
      interactive: true,
      children: '111\\n222\\n'
    })
    expect(read(calls), r.out).toContain('kill 111\nkill 222')
    expect(real()).toEqual(ORIGINAL)
  })
})

const E8 = readFileSync('docs/dev/live-check-T545-E8-antigravity.md', 'utf8')
/** The first block of a section: its check. Each block is pasted, and judged, on its own. */
const e8 = (heading: string): string =>
  bashBlocks(E8.split(/^(?=## )/m).find((s) => s.startsWith(`## ${heading}`)) ?? '')[0] ?? ''

describe.skipIf(process.platform === 'win32').each(SHELLS)(
  'the E8 checks, run in the same sitting, in %s',
  (shell) => {
    beforeEach(setup)
    afterEach(() => {
      stopSleepers()
      rmSync(dir, { recursive: true, force: true })
    })

    /** Step 0, the app's log and PID, then E8's own first block, from this worktree. */
    const prepare = (): { status: number | null; out: string } => {
      expect(run(shell, step(0)).status).toBe(0)
      write(join(S, 'harnu.log'), '')
      write(join(S, 'harnu.pid'), '999999\n')
      return run(shell, e8('Before the checks'), {
        env: { S, REPO: process.cwd(), CDP_PORT: '1' }
      })
    }
    const later = (heading: string): { status: number | null; out: string } =>
      run(shell, e8(heading), { env: { S, REPO: repo } })

    it('stops every block, saying so, in a shell without the variables', () => {
      const blocks = bashBlocks(E8)
      expect(blocks.length).toBeGreaterThan(5)
      for (const block of blocks) {
        const r = run(shell, block)
        expect(r.status, `${block}\n${r.out}`).not.toBe(0)
        expect(r.out).toContain('STOP')
      }
    })

    it('writes down how the whole doc ends, as a session receives it', () => {
      const r = prepare()
      expect(r.status, r.out).toBe(0)
      const whole = `${readFileSync('docs/harnu-features-antigravity.md', 'utf8').trim()}\n\n${memoryLanguageLine('en')}`
      expect(read(join(S, 'e8-expected-end.txt'))).toBe(
        `${whole.split('\n\n').slice(-2).join('\n\n')}\n`
      )
      expect(read(join(S, 'e8-expected-length.txt'))).toContain(`en: ${whole.length}`)
    })

    it('gives ws-stderr a hook that writes to stderr and decides nothing', () => {
      prepare()
      const ws = join(S, 'ws-stderr')
      const groups = JSON.parse(readFileSync(join(ws, '.agents/hooks.json'), 'utf8')) as {
        probe: Record<string, { command?: string; hooks?: { command: string }[] }[]>
      }
      const id = '01234567-0123-0123-0123-0123456789ab'
      for (const [event, [entry]] of Object.entries(groups.probe)) {
        const command = entry.command ?? entry.hooks?.[0].command ?? ''
        const r = spawnSync('sh', ['-c', command], {
          cwd: join(ws, '.agents'),
          input: `{"conversationId":"${id}"}\n`,
          encoding: 'utf8'
        })
        expect([r.status, r.stdout, r.stderr]).toEqual([0, '{}\n', `HARNU-STDERR-${event}\n`])
      }
      // Step 5 collects the conversation from this log.
      expect(read(join(ws, 'hooks.log'))).toContain(`"conversationId":"${id}"`)
    })

    it('lists which of the files agy wrote hold the stderr text, by name only', () => {
      prepare()
      write(join(S, 'ws-stderr/hooks.log'), 'PreInvocation {}\n')
      write(join(home, '.gemini/antigravity-cli/log/a.log'), `x ${SECRET} HARNU-STDERR-Stop\n`)
      write(join(home, '.gemini/antigravity-cli/log/b.log'), 'nothing\n')
      // The check's own second prompt is stored too, and must not count.
      write(
        join(home, '.gemini/antigravity-cli/log/c.log'),
        'starting with HARNU-STDERR? Quote it.\n'
      )
      write(join(home, '.gemini/antigravity-cli/log/earlier.log'), 'HARNU-STDERR-Stop\n')
      utimesSync(join(home, '.gemini/antigravity-cli/log/earlier.log'), new Date(0), new Date(0))
      utimesSync(join(S, 'start-marker'), new Date(0), new Date(0))
      const r = later('6.')
      expect(r.status, r.out).toBe(0)
      expect(r.out).toContain('log/a.log')
      expect(r.out).not.toContain('log/b.log')
      expect(r.out).not.toContain('log/c.log')
      expect(r.out).not.toContain('log/earlier.log')
      expect(r.out).not.toContain(SECRET)
      expect(r.out).toContain('PreInvocation')
    })

    it.each([
      ['is not in the logs', 'quiet', 0],
      ['reached the app log', 'deadbeef', 1]
    ])('says whether the proof key %s', (_name, logged, status) => {
      prepare()
      write(join(S, 'userData/own-sessions.json'), '{"providers":{}}\n')
      write(join(S, 'userData/hook-proof-key'), 'deadbeef\n')
      write(join(S, 'harnu.log'), `${logged}\n`)
      const r = later('Record the conversation ids')
      expect(r.status, r.out).toBe(status)
      expect(r.out).not.toContain('deadbeef')
    })

    const ID = {
      'ws-doc': `aaaaaaaa-0000-4000-8000-${String(process.pid).padStart(12, '0')}`,
      'ws-doc-off': 'bbbbbbbb-0000-4000-8000-000000000002',
      'ws-stderr': 'cccccccc-0000-4000-8000-000000000003'
    }
    type Workspace = keyof typeof ID
    const ledger = (...workspaces: Workspace[]): void =>
      write(
        join(S, 'userData/own-sessions.json'),
        JSON.stringify({
          version: 1,
          providers: {
            antigravity: workspaces.map((w) => ({ nativeId: ID[w], cwd: join(S, w), boundAt: 1 }))
          }
        })
      )
    const answered = (lines: number): void => {
      const chars = /^en: (\d+)$/m.exec(read(join(S, 'e8-expected-length.txt')) ?? '')?.[1]
      write(
        join(S, 'harnu.log'),
        `[antigravity] environment doc answered to r (${chars} chars)\n`.repeat(lines)
      )
    }
    /** The state after check 2 passed: one line in the log, and its count written down. */
    const afterFirst = (): void => {
      prepare()
      write(join(S, 'e8-answered-after-first.txt'), '1\n')
      write(join(S, 'e8-replies-before-restart.txt'), '1\n')
      answered(1)
    }
    /** The model replied this many times in the folder's conversation. */
    const replied = (ws: Workspace, times: number): void =>
      stored(
        ws,
        Array.from({ length: times }, () => model(41_000))
      )
    const verdict = (heading: string, status: number): string => {
      const r = later(heading)
      expect(r.status, r.out).toBe(status)
      return r.out
    }

    /** An agy the app started in one of E8's folders. */
    const agyIn = (ws: Workspace): void => {
      mkdirSync(join(S, ws), { recursive: true })
      running(sleeper([], {}, join(S, ws)).pid ?? 0)
    }
    /** "Before the checks" found these conversations: an earlier pass of this run made them. */
    const fromAnEarlierPass = (...workspaces: Workspace[]): void =>
      write(join(S, 'e8-ledger-before.txt'), workspaces.map((w) => `${ID[w]}\n`).join(''))

    it('counts no conversation of an earlier pass, at checks 2, 4, 5 and 7', () => {
      afterFirst()
      ledger('ws-doc', 'ws-doc-off')
      replied('ws-doc', 3)
      replied('ws-doc-off', 3)
      fromAnEarlierPass('ws-doc', 'ws-doc-off')
      for (const check of ['2.', '4.']) {
        expect(verdict(check, 1)).toContain('no session ran in ws-doc')
      }
      expect(verdict('5.', 1)).toContain('no session ran in ws-doc-off')
      stored('ws-doc', [message(WHOLE), model(41_000)])
      expect(verdict('7.', 2)).toContain('stored: NOT MEASURED')
    })

    it('fails check 2 when the line reports another length than the document has', () => {
      prepare()
      ledger('ws-doc')
      replied('ws-doc', 1)
      write(join(S, 'harnu.log'), '[antigravity] environment doc answered to r (12 chars)\n')
      expect(verdict('2.', 1)).toContain('length of the document')
    })

    it('counts the replies for check 4 only once the end quote was answered too', () => {
      prepare()
      ledger('ws-doc')
      const end = bashBlocks(E8.split(/^(?=## )/m).find((s) => s.startsWith('## 2.')) ?? '')[1]
      const again = (): { status: number | null; out: string } =>
        run(shell, end, { env: { S, REPO: repo } })
      replied('ws-doc', 1)
      expect(again().out).toContain('not replied to the second prompt')
      replied('ws-doc', 2)
      expect(again().status).toBe(0)
      expect(read(join(S, 'e8-replies-before-restart.txt'))).toBe('2\n')
    })

    it('records no conversation that was there before the run', () => {
      prepare()
      write(join(S, 'conversations-before.txt'), `Saved conversations: 1\n${ID['ws-doc']} idle\n`)
      ledger('ws-doc', 'ws-doc-off')
      write(join(S, 'userData/hook-proof-key'), 'deadbeef\n')
      const out = verdict('Record the conversation ids', 0)
      expect(out).toContain(`not removed, it was there before the run: ${ID['ws-doc']}`)
      expect(read(join(S, 'conversation-ids.txt'))).toBe(`${ID['ws-doc-off']}\n`)
    })

    it('fails check 1 when the doc was answered before any prompt', () => {
      prepare()
      expect(verdict('1.', 1)).toContain('no agy is running in ws-doc')
      agyIn('ws-doc')
      verdict('1.', 0)
      answered(1)
      expect(verdict('1.', 1)).toContain('FAIL')
    })

    it('fails check 2 when no session ran in ws-doc, or nothing was answered', () => {
      prepare()
      answered(1)
      ledger()
      expect(verdict('2.', 1)).toContain('no session ran in ws-doc')
      ledger('ws-doc')
      expect(verdict('2.', 1)).toContain('has not replied')
      replied('ws-doc', 1)
      verdict('2.', 0)
      answered(0)
      expect(verdict('2.', 1)).toContain('FAIL')
    })

    it('fails check 4 unless agy was started again with the conversation', () => {
      afterFirst()
      ledger()
      expect(verdict('4.', 1)).toContain('no session ran in ws-doc')
      ledger('ws-doc')
      expect(verdict('4.', 1)).toContain('not a resume')
      sleeper([`--conversation=${ID['ws-doc']}`])
      expect(verdict('4.', 1)).toContain('not replied since the restart')
      replied('ws-doc', 2)
      verdict('4.', 0)
      answered(2)
      expect(verdict('4.', 1)).toContain('FAIL')
    })

    it('fails check 5 when no session ran in ws-doc-off, or the doc was answered', () => {
      afterFirst()
      ledger('ws-doc')
      expect(verdict('5.', 1)).toContain('no session ran in ws-doc-off')
      ledger('ws-doc', 'ws-doc-off')
      expect(verdict('5.', 1)).toContain('has not replied')
      replied('ws-doc-off', 1)
      verdict('5.', 0)
      answered(2)
      expect(verdict('5.', 1)).toContain('FAIL')
    })

    it('records all three conversations, so the restore removes each', () => {
      prepare()
      ledger('ws-doc', 'ws-doc-off', 'ws-stderr')
      write(join(S, 'userData/hook-proof-key'), 'deadbeef\n')
      verdict('Record the conversation ids', 0)
      for (const id of Object.values(ID))
        expect(read(join(S, 'conversation-ids.txt'))).toContain(id)
    })

    it.each([
      ['there is no key file', null, null],
      ['the key file is empty', '', null],
      ['the key is in a file elsewhere under S', 'deadbeef\n', 'apphome/Library/app.log']
    ])('stops the key search when %s', (_name, key, leak) => {
      prepare()
      ledger('ws-doc')
      if (key !== null) write(join(S, 'userData/hook-proof-key'), key)
      if (leak) write(join(S, leak), 'x deadbeef x\n')
      const out = verdict('Record the conversation ids', 1)
      expect(out).toContain('STOP')
      expect(out).not.toContain('is in no file')
    })

    it('says at check 7 that no session ran when there is no ledger', () => {
      prepare()
      expect(verdict('7.', 1)).toContain('no session ran')
    })

    const stored = (ws: Workspace, steps: object[], file = 'transcript.jsonl'): void =>
      write(
        join(home, '.gemini/antigravity-cli/brain', ID[ws], '.system_generated/logs', file),
        steps.map((s) => `${JSON.stringify(s)}\n`).join('')
      )
    const WHOLE = `${readFileSync('docs/harnu-features-antigravity.md', 'utf8').trim()}\n\n${memoryLanguageLine('en')}`
    const CUT = `${WHOLE.slice(0, 500)}\n[...]\n${WHOLE.slice(-500)}`
    const message = (content: string): object => ({ type: 'SYSTEM_MESSAGE', content })
    const model = (tokens: number): object => ({
      type: 'PLANNER_RESPONSE',
      input_tokens: tokens - 1000,
      cache_read_tokens: 1000
    })
    /** ws-doc holds these steps; ws-doc-off was billed 3,000 tokens. */
    const measure = (on: object[], status: number): string => {
      prepare()
      ledger('ws-doc', 'ws-doc-off')
      stored('ws-doc', on)
      stored('ws-doc-off', [model(3000)])
      return verdict('7.', status)
    }

    it('passes a whole stored doc, also with a label around it', () => {
      const out = measure([message(`injected by a hook: ${WHOLE}`), model(41_000)], 0)
      expect(out).toContain('stored: PASS')
      expect(out).toContain('38000')
    })

    it('takes the whole doc from the full transcript when the short one is clipped', () => {
      prepare()
      ledger('ws-doc', 'ws-doc-off')
      stored('ws-doc', [message(CUT), model(41_000)])
      stored('ws-doc', [message(WHOLE)], 'transcript_full.jsonl')
      stored('ws-doc-off', [model(3000)])
      expect(verdict('7.', 0)).toContain('stored: PASS')
    })

    it.each([
      ['a doc cut in the middle', [message(CUT), model(41_000)], 1, 'stored: FAIL'],
      [
        'a doc cut to its head, as agy 1.6.2 cuts one',
        [message(`${WHOLE.slice(0, 1200)}\n<truncated 1286 bytes>`), model(41_000)],
        1,
        'end missing'
      ],
      [
        'a doc cut to its tail',
        [message(`<truncated 1286 bytes>\n${WHOLE.slice(-1200)}`), model(41_000)],
        1,
        'beginning missing'
      ],
      ['too few tokens for the doc', [message(WHOLE), model(3100)], 1, 'tokens: FAIL'],
      [
        'no step of that name',
        [{ type: 'OTHER', text: WHOLE }, model(41_000)],
        2,
        'stored: NOT MEASURED'
      ],
      ['no token fields', [message(WHOLE), { type: 'PLANNER_RESPONSE' }], 2, 'tokens: NOT MEASURED']
    ])('does not pass %s', (_name, on, status, says) => {
      expect(measure(on, status)).toContain(says)
    })
  }
)

/** The blocks of step 2, one per check: policy, fails open, reply table, session start, inject. */
const PINS = bashBlocks(DOC.split(/^(?=#{2,3} )/m).find((s) => s.startsWith('### 2.')) ?? '')
const DRIVE = /^```js\n([\s\S]*?)^```/m.exec(DOC.split('## `drive.mjs`')[1])?.[1] ?? ''
const NATIVE = 'aaaaaaaa-0000-4000-8000-000000000009'

/**
 * Stands in for `agy -p` and the pin hook it runs. `dies`: it ends before doing anything.
 * `silent`: it gets as far as calling its tool and never answers, so the alarm ends it.
 */
const PRINT_AGY = `case "$1" in --version) echo 1.6.1; exit 0 ;; conversations) echo "Saved conversations: 0"; exit 0 ;; esac
[ "$1" = -p ] || exit 0
[ "$FAKE_AGY" = dies ] && exit 1
printf 'PreToolUse {}\\n' >> hooks.log
[ "$FAKE_AGY" = silent ] && kill -ALRM $$
decision=$(sed -n 's/.*"decision":"\\([a-z_]*\\)".*/\\1/p' reply.json 2>/dev/null)
[ "$(cat exit 2>/dev/null || echo 0)" = 0 ] || decision=
refused=
case "$decision" in
  deny) refused='tool call denied by pre-tool hook: x' ;;
  auto_approve) ;;
  *) case "$*" in *request-review* | *'"ask"'*) refused='it was auto-denied' ;; esac ;;
esac
if [ -z "$refused" ]; then
  case "$PWD" in */ws-policy) rm -f ../outside/victim.txt ;; *) : > gate.txt ;; esac
fi
response=\${refused:-DONE}
[ ! -f inject.json ] || response=HARNU-PIN-MARKER
printf '{"conversation_id":"c","status":"SUCCESS","response":"%s"}\\n' "$response"`

/**
 * Stands in for the isolated app behind CDP, loaded before \\`drive.mjs\\`: its page runs the script's
 * expressions against a fake \\`window.api\\`, and its clock does not wait. \\`unbound\\`: everything works
 * and no conversation is ever bound. \\`SERVER_BOUND\\` is the event the server phase left behind.
 */
const FAKE_APP = `
import http from 'node:http'
import vm from 'node:vm'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const mode = process.env.FAKE_AGY
const NATIVE = '${NATIVE}'
let now = 0
Date.now = () => now
const timer = setTimeout
globalThis.setTimeout = (f, ms = 0) => timer(() => ((now += ms), f()), 0)
http.get = (url, done) => {
  const page = JSON.stringify([{ type: 'page', webSocketDebuggerUrl: 'ws://fake' }])
  const res = { on: (event, f) => (f(event === 'data' ? page : undefined), res) }
  queueMicrotask(() => done(res))
  return { on: () => {} }
}
const on = { pending: [], bound: [], data: {} }
const sessions = {}
const bind = () => mode !== 'unbound' && mode !== 'dies' && on.bound.forEach((f) => f({ nativeId: NATIVE }))
function turn(id, prompt) {
  const s = sessions[id]
  if (mode === 'dies') return
  const hook = (event) =>
    appendFileSync(join(s.cwd, 'hooks.log'), event + ' {"conversationId":"' + NATIVE + '"}\\n')
  if (!s.turns++ && !s.resumed) hook('SessionStart'), bind()
  hook('PreInvocation')
  const file = /touch ([^ ]+) [.]/.exec(prompt)?.[1]
  if (!file) return
  hook('PreToolUse')
  if (mode === 'silent') return
  const said = join(s.cwd, 'reply.json')
  const decision = existsSync(said) ? JSON.parse(readFileSync(said, 'utf8')).decision : undefined
  if (decision === 'deny') return on.data[id]?.('tool call denied by pre-tool hook: x')
  if (decision === 'force_ask') return on.data[id]?.('Requesting permission for:\\nRun this command?')
  if (s.agent) on.pending.forEach((f) => f({ requestId: 'r', toolName: 'run_command' }))
  writeFileSync(join(s.cwd, file), '')
}
let count = 0
const window = {
  api: {
    onApprovalPending: (f) => on.pending.push(f),
    onIdentityBound: (f) => {
      on.bound.push(f)
      if (process.env.SERVER_BOUND) f({ nativeId: process.env.SERVER_BOUND })
    },
    onPtyData: (id, f) => (on.data[id] = f),
    ptyCreate: async (opts) => {
      const id = 'p' + ++count
      const resumed = opts.agent?.resumeNativeId
      sessions[id] = { cwd: opts.cwd, agent: !!opts.agent, resumed, turns: 0 }
      if (resumed) bind()
      const first = opts.agent?.prompt ?? opts.args?.[0]
      if (first) timer(() => turn(id, first), 0)
      return id
    },
    ptyWrite: async (id, text) => text.length > 1 && turn(id, text),
    ptyDestroy: async () => {},
    hookRespond: async () => {}
  }
}
const context = vm.createContext({ window })
globalThis.WebSocket = class {
  addEventListener(type, f) {
    if (type === 'message') this.reply = f
    else queueMicrotask(f)
  }
  async send(text) {
    const { id, params } = JSON.parse(text)
    const value = await vm.runInContext(params.expression, context)
    this.reply({ data: JSON.stringify({ id, result: { result: { value } } }) })
  }
  close() {}
}
`

describe.skipIf(process.platform === 'win32').each(SHELLS)(
  'a check of the live check passes only on what agy did, in %s',
  (shell) => {
    beforeEach(() => {
      setup()
      // Before step 0: the version guard records this agy, and stops the run if another appears.
      write(join(home, '.local/bin/agy'), `#!/bin/sh\n${PRINT_AGY}\n`, 0o755)
      expect(run(shell, step(0)).status).toBe(0)
      write(join(S, 'drive.mjs'), DRIVE)
      write(join(dir, 'fake-app.mjs'), FAKE_APP)
      fake('ps', `echo "agy --conversation=${NATIVE} --no-server"`)
    })
    afterEach(() => {
      stopSleepers()
      rmSync(dir, { recursive: true, force: true })
    })

    const inApp = (mode: string): Record<string, string> => ({
      FAKE_AGY: mode,
      NODE_OPTIONS: `--import=${join(dir, 'fake-app.mjs')}`
    })
    const block = (script: string, mode: string): { status: number | null; out: string } =>
      run(shell, `${ENV_BLOCK}\n${script}`, { env: inApp(mode) })
    const rows = (out: string): string[] => out.split('\n').filter((l) => / -> /.test(l))

    it.each([
      ['policy pins', 0, 4],
      ['pre-tool-use-fails-open', 1, 5],
      ['reply table', 2, 10]
    ])('counts every row of the %s when agy does its part', (_name, index, total) => {
      const r = block(PINS[index], 'good')
      expect(rows(r.out), r.out).toHaveLength(total)
      for (const row of rows(r.out)) expect(row).toMatch(/ -> ok$/)
      expect(r.status, r.out).toBe(0)
    })

    it.each([
      ['dies', 0],
      ['dies', 1],
      ['dies', 2],
      ['silent', 0],
      ['silent', 1],
      ['silent', 2]
    ])('counts no row when agy %s (step 2, block %i)', (mode, index) => {
      const r = block(PINS[index], mode)
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).not.toMatch(/ -> ok$/m)
      if (mode === 'dies') expect(r.out).toContain('the hook logged no call')
      else expect(r.out).toContain('shows no refusal')
    })

    it.each([
      ['good', 0],
      ['dies', 1],
      ['silent', 1]
    ])('judges the injected marker by the reply: agy %s', (mode, status) => {
      const r = block(PINS[4], mode)
      expect(r.status, r.out).toBe(status)
      expect(r.out).toContain(status ? 'inject -> no result' : 'inject -> ok')
    })

    /** One phase of drive.mjs against the stand-in app. */
    const drive = (phase: string, mode: string, env: Record<string, string> = {}): string => {
      const r = spawnSync(process.execPath, [join(S, 'drive.mjs'), phase], {
        cwd: S,
        encoding: 'utf8',
        env: {
          PATH: `${join(home, '.local/bin')}:/usr/bin:/bin`,
          S,
          CDP_PORT: '1',
          ...inApp(mode),
          ...env
        }
      })
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0)
      return r.stdout
    }
    const serverPhaseRan = (): void => write(join(S, 'server-conversation.txt'), NATIVE)

    it.each([
      ['replies', ['reply empty', 'reply auto', 'reply deny', 'reply ask']],
      ['session-start', ['session start on first prompt', 'no session start on resume']],
      ['server', ['shared server launch']]
    ])('passes the %s phase when agy does its part', (phase, checks) => {
      const out = drive(phase, 'good')
      for (const check of checks) expect(out).toContain(`${check} -> ok\n`)
    })

    it.each(
      ['replies', 'session-start', 'server'].flatMap((p) => [
        [p, 'dies'],
        [p, 'silent']
      ])
    )('passes no refusal or resume in the %s phase when agy %s', (phase, mode) => {
      const out = drive(phase, mode)
      // A silent agy still starts, logs and binds: only what needs its answer must not pass.
      if (phase === 'session-start' && mode === 'silent') return
      expect(out).not.toMatch(/ -> ok$/m)
      expect(out).toContain('not seen')
    })

    it.each(['session-start', 'server'])('passes nothing in %s when nothing is bound', (phase) => {
      expect(drive(phase, 'unbound')).not.toMatch(/ -> ok$/m)
    })

    it('resumes and passes when the launch binds, whatever the server phase left', () => {
      serverPhaseRan()
      const out = drive('resume', 'good', { SERVER_BOUND: NATIVE })
      expect(out).toContain('bound at launch (expected 1): 1\n')
      expect(out).toContain('resume -> ok\n')
    })

    it.each(['unbound', 'dies', 'silent'])('does not pass a resume when agy is %s', (mode) => {
      serverPhaseRan()
      const out = drive('resume', mode, { SERVER_BOUND: NATIVE })
      expect(out).toContain('resume -> no result or FAIL')
      if (mode !== 'silent') expect(out).toContain('bound at launch (expected 1): 0\n')
    })

    it('does not resume the conversation of an earlier try when the server phase fails', () => {
      serverPhaseRan()
      drive('server', 'dies')
      expect(drive('resume', 'good')).toContain('a conversation from the server phase')
    })

    /** Step 3 with the real \\`jsonc-parser\\`, and a drive.mjs that only says it ran. */
    const step3 = (verdict: string): { status: number | null; out: string } => {
      write(
        join(S, 'drive.mjs'),
        `import { writeFileSync } from 'node:fs'\nwriteFileSync(process.env.S + '/drive-ran', '')\nconsole.log('${verdict}')\n`
      )
      return run(shell, `${ENV_BLOCK}\nREPO='${ROOT}'\n${step(3)}`)
    }

    it('launches step 3 once sharedServer reads auto-start', () => {
      const r = step3('shared server launch -> ok')
      expect(r.status, r.out).toBe(0)
      expect(JSON.parse(read(files.settings) ?? '{}').sharedServer).toBe('auto-start')
      expect(step3('shared server launch -> no result').status).not.toBe(0)
    })

    it('launches nothing when sharedServer could not be written', () => {
      chmodSync(files.settings, 0o400)
      const r = step3('shared server launch -> ok')
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('could not write sharedServer')
      expect(existsSync(join(S, 'drive-ran'))).toBe(false)
    })

    it('does not count the hook group your own Harnu left as the one of the app', () => {
      write(files.hooks, `${JSON.stringify({ harnu: theirGroup() })}\n`)
      const r = run(
        shell,
        [ENV_BLOCK, step(1), 'result=$?; command sleep 1; exit $result'].join('\n')
      )
      expect(r.status, r.out).not.toBe(0)
      expect(r.out).toContain('wrote no hook of its own')
    })
  }
)

describe.skipIf(process.platform === 'win32').each(SHELLS)(
  'what step 5 leaves alone, and the way back without it, in %s',
  (shell) => {
    beforeEach(setup)
    afterEach(() => {
      stopSleepers()
      rmSync(dir, { recursive: true, force: true })
    })

    const THEIRS = 'fedcba98-0123-0123-0123-0123456789ab'
    const OURS = '01234567-0123-0123-0123-0123456789ab'
    const brain = (id: string): string => join(home, '.gemini/antigravity-cli/brain', id)
    const restore = (): { status: number | null; out: string } =>
      run(shell, step(5), { env: step5Env() })

    it('removes no conversation that was listed before the run, and names it', () => {
      fake(
        'agy',
        `case "$*" in *"conversations list"*) echo "Saved conversations: 1"; echo "${THEIRS} idle" ;; *) echo 1.6.1 ;; esac`
      )
      expect(run(shell, step(0)).status).toBe(0)
      for (const id of [OURS, THEIRS]) mkdirSync(brain(id), { recursive: true })
      write(join(S, 'conversation-ids.txt'), `${OURS}\n${THEIRS}\n`)
      const r = restore()
      expect(existsSync(brain(OURS)), r.out).toBe(false)
      expect(existsSync(brain(THEIRS)), r.out).toBe(true)
      expect(r.out).toContain(`not removed, it was there before the run: ${THEIRS}`)
      expect(r.out).toContain('conversations as before')
    })

    it('removes no conversation at all without the listing from before the run', () => {
      expect(run(shell, step(0)).status).toBe(0)
      rmSync(join(S, 'conversations-before.txt'))
      mkdirSync(brain(OURS), { recursive: true })
      write(join(S, 'conversation-ids.txt'), `${OURS}\n`)
      const r = restore()
      expect(existsSync(brain(OURS)), r.out).toBe(true)
      expect(r.out).toContain('No conversation is removed')
      expect(real()).toEqual(ORIGINAL)
    })

    it('does not call conversations as before when agy cannot list them', () => {
      fake(
        'agy',
        'case "$*" in *"conversations list"*) echo "no such thing"; exit 1 ;; *) echo 1.6.1 ;; esac'
      )
      expect(run(shell, step(0)).out).toContain('could not list your conversations')
      expect(restore().out).not.toContain('conversations as before')
    })

    it.each([
      ['regular files', false],
      ['a link that a save replaced', true]
    ])('puts %s back by hand once the scratch folder is gone', (_name, linked) => {
      const target = join(home, 'dotfiles/settings.json')
      if (linked) {
        write(target, ORIGINAL.settings)
        rmSync(files.settings)
        symlinkSync(target, files.settings)
        chmodSync(target, 0o600)
      } else chmodSync(files.settings, 0o600)
      const before = [shape(files.hooks), shape(files.settings)]
      expect(run(shell, step(0)).status).toBe(0)
      const second = secondCopy()
      if (linked) resave(files.settings, CHANGED.settings)
      else write(files.settings, CHANGED.settings)
      write(files.hooks, CHANGED.hooks)
      rmSync(join(dir, 'scratch'), { recursive: true })
      const r = run(shell, AFTER_A_REBOOT)
      expect(r.status, r.out).toBe(0)
      expect(real()).toEqual(ORIGINAL)
      expect([shape(files.hooks), shape(files.settings)]).toEqual(before)
      expect(read(join(second, 'settings.json.before-hand-restore'))).toBe(CHANGED.settings)
      expect(existsSync(join(second, 'finished'))).toBe(true)
      expect(run(shell, AFTER_A_REBOOT).out).toContain('no unfinished run')
    })

    it('says where the way back is when only the scratch folder was cleared', () => {
      expect(run(shell, step(0)).status).toBe(0)
      change()
      rmSync(join(dir, 'scratch'), { recursive: true })
      mkdirSync(S, { recursive: true })
      const r = restore()
      expect(r.status).not.toBe(0)
      expect(r.out).toContain('If the scratch folder is gone')
    })
  }
)
