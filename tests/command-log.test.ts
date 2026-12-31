/**
 * What past commands printed: one masked line per Bash call, kept outside the repository. Looked
 * for on disk, in every file of the folder. Invented transcripts, real git repositories, the real
 * digest switch. Secret shapes are built at run time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  BrowserWindow: { getAllWindows: (): never[] => [] },
  ipcMain: { handle: (): void => {} }
}))

import {
  createPromptIndex,
  setPromptIndex,
  type PromptIndex,
  type PromptIndexDeps,
  type PromptSession
} from '../src/main/mcp/prompt-index'
import {
  createCommandLog,
  excerptOutput,
  maskedCommand,
  withholdsOutput,
  COMMAND_MAX_CHARS,
  OUTPUT_MAX_BYTES,
  type CommandRecord
} from '../src/main/mcp/command-log'
import { keptOutput } from '../src/main/mcp/command-withhold'
import { WIRED_TOOLS, type ToolHandlerCtx } from '../src/main/mcp/tool-handlers'
import { digestRefusal, sessionDigestsStamp, setSessionDigests } from '../src/main/session-digests'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const T0 = Date.parse('2026-12-20T10:00:00.000Z')
const at = (n: number): string => new Date(T0 + n * 60_000).toISOString()

let tmp: string
let repo: string
let sessions: PromptSession[]
let index: PromptIndex
let made: PromptIndex[]
let uuid = 0

const git = (cwd: string, ...args: string[]): void => {
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args],
    { stdio: 'ignore' }
  )
}

async function makeRepo(name: string): Promise<string> {
  const dir = path.join(tmp, name)
  await fs.mkdir(dir, { recursive: true })
  git(dir, 'init', '-q')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'first')
  return dir
}

function addWorktree(main: string, name: string): string {
  const dir = path.join(main, '.claude', 'worktrees', name)
  git(main, 'worktree', 'add', '-q', '-b', name, dir)
  return dir
}

const logDir = (): string => path.join(userData.dir, 'command-log')

function newIndex(over: Partial<PromptIndexDeps> = {}): PromptIndex {
  const out = createPromptIndex({
    dir: () => path.join(userData.dir, 'prompt-index'),
    sessions: async () => sessions,
    refusal: digestRefusal,
    switchStamp: sessionDigestsStamp,
    now: () => T0 + 86_400_000,
    ...over
  })
  made.push(out)
  return out
}

beforeEach(async () => {
  tmp = mkRealTmp('command-log-')
  userData.dir = path.join(tmp, 'userData')
  await fs.mkdir(userData.dir, { recursive: true })
  sessions = []
  made = []
  repo = await makeRepo('example-web')
  index = newIndex()
})

afterEach(async () => {
  for (const each of made) {
    each.close()
    await each.settled()
  }
  setPromptIndex(null)
  await fs.rm(tmp, { recursive: true, force: true })
})

// ---- Invented transcripts -----------------------------------------------------

type Rec = Record<string, unknown>

const call = (id: string, command: string, minute = 1, over: Rec = {}): Rec => ({
  uuid: `u-${++uuid}`,
  type: 'assistant',
  timestamp: at(minute),
  message: {
    id: `msg_${id}`,
    role: 'assistant',
    content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }]
  },
  ...over
})

const result = (id: string, stdout: string, minute = 1, over: Rec = {}): Rec => ({
  uuid: `u-${++uuid}`,
  type: 'user',
  timestamp: at(minute),
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content: stdout }]
  },
  toolUseResult: { stdout, stderr: '', interrupted: false, isImage: false },
  ...over
})

const ran = (id: string, command: string, stdout: string, minute = 1, over: Rec = {}): Rec[] => [
  call(id, command, minute, over),
  result(id, stdout, minute, over)
]

const lines = (records: Rec[]): string => records.map((r) => `${JSON.stringify(r)}\n`).join('')

let nextSession = 0
async function session(folder: string, records: Rec[]): Promise<PromptSession> {
  const sessionId = `${(++nextSession).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  const transcriptPath = path.join(tmp, 'projects', 'slug', `${sessionId}.jsonl`)
  await fs.mkdir(path.dirname(transcriptPath), { recursive: true })
  await fs.writeFile(transcriptPath, lines(records))
  const out = { sessionId, transcriptPath, folder }
  sessions.push(out)
  return out
}

const append = (s: PromptSession, records: Rec[]): Promise<void> =>
  fs.appendFile(s.transcriptPath, lines(records))

async function subagent(s: PromptSession, name: string, records: Rec[]): Promise<void> {
  const dir = path.join(path.dirname(s.transcriptPath), s.sessionId, 'subagents')
  const file = path.join(dir, `${name}.jsonl`)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const own = records.map((r) => ({ ...r, isSidechain: true, agentId: name }))
  await fs.writeFile(file, lines(own))
}

/** A transcript Claude Code removed: no longer on disk, no longer listed. */
async function remove(s: PromptSession): Promise<void> {
  await fs.rm(s.transcriptPath)
  sessions = sessions.filter((other) => other !== s)
}

/** Every file of the command log, temporary and set-aside ones included. */
async function onDisk(): Promise<string> {
  const names = await fs.readdir(logDir()).catch((): string[] => [])
  const texts = await Promise.all(
    names.sort().map((name) => fs.readFile(path.join(logDir(), name), 'utf8'))
  )
  return texts.join('')
}

async function records(): Promise<CommandRecord[]> {
  const names = await fs.readdir(logDir()).catch((): string[] => [])
  const out: CommandRecord[] = []
  for (const name of names.filter((n) => n.endsWith('.jsonl'))) {
    const text = await fs.readFile(path.join(logDir(), name), 'utf8')
    for (const line of text.split('\n').slice(1)) {
      if (line) out.push(JSON.parse(line) as CommandRecord)
    }
  }
  return out.sort((a, b) => (a.toolUseId < b.toolUseId ? -1 : 1))
}

const found = async (
  query: string,
  opts: Parameters<PromptIndex['search']>[2] = {}
): Promise<string[]> =>
  ((await index.search(repo, query, { build: false, ...opts })).commands ?? []).map(
    (c) => c.command
  )

// ---- Secrets, built at run time -----------------------------------------------

const tail = 'Zq7Rk2Wm9Xc4Vb6Nt1Hy8Ld3Gf5Js0Pa'
/** A token with a known prefix, and a password only its name gives away. */
const TOKEN = ['gh', 'p_', tail, 'Qx7Z'].join('')
const PASSWORD = `Kp9${tail}`
const assignment = ['DB_PASS', 'WORD=', PASSWORD].join('')

/** Whether any six characters in a row of `secret` are in `text`. */
function partOf(secret: string, text: string): boolean {
  const body = secret.replace(/^gh[a-z]_/, '')
  for (let i = 0; i + 6 <= body.length; i++) {
    if (text.includes(body.slice(i, i + 6))) return true
  }
  return false
}

const filler = (chars: number): string => 'lorem ipsum \n'.repeat(Math.ceil(chars / 13))

/** `chars` of filler with `secret` starting at `position`. */
const placed = (secret: string, position: number, chars: number): string => {
  const body = filler(chars).slice(0, chars)
  return `${body.slice(0, position)} ${secret} ${body.slice(position)}`
}

// ---- AC-12 --------------------------------------------------------------------

describe('one masked line per Bash call', () => {
  it('records a masked excerpt under the cap', async () => {
    const s = await session(repo, [
      ...ran('toolu_main', 'npm test', `walrus ${TOKEN}`, 1),
      ...ran('toolu_set', `export ${assignment} && npm publish`, 'walrus published', 1),
      call('toolu_late', 'npm run slow', 2)
    ])
    await subagent(s, 'agent-a1', ran('toolu_sub', 'ls narwhal', 'narwhal', 3))
    await subagent(s, 'workflows/wf_1/agent-b2', ran('toolu_wf', 'ls ibex', 'ibex', 3))
    await index.refresh(repo)
    expect((await records()).map((r) => r.toolUseId)).toEqual([
      'toolu_main',
      'toolu_set',
      'toolu_sub',
      'toolu_wf'
    ])

    // The result arrives after that pass; a fork carries a copy of the first call.
    await append(s, [result('toolu_late', 'otter', 4)])
    const fork = await session(repo, ran('toolu_main', 'npm test', 'walrus', 1))
    await index.refresh(repo)
    // A resume of Harnu: a new index over the same files.
    await newIndex().refresh(repo)

    const all = await records()
    expect(all.map((r) => r.toolUseId)).toEqual([
      'toolu_late',
      'toolu_main',
      'toolu_set',
      'toolu_sub',
      'toolu_wf'
    ])
    expect(all.map((r) => r.sessionId)).toEqual(all.map(() => s.sessionId))
    expect(all.map((r) => r.sessionId)).not.toContain(fork.sessionId)
    const main = all.find((r) => r.toolUseId === 'toolu_main')!
    expect(main).toMatchObject({ folder: repo, at: at(1), failed: false, cut: false })
    expect(main.command).toContain('npm test')
    expect(main.output).toContain('walrus')
    expect(all.find((r) => r.toolUseId === 'toolu_set')!.output).toBe('')
    expect(partOf(TOKEN, await onDisk())).toBe(false)
    expect(partOf(PASSWORD, await onDisk())).toBe(false)
  })

  it('keeps head and tail, masked before the cut: no part of a secret across either', () => {
    for (const secret of [TOKEN, assignment]) {
      const value = secret === TOKEN ? TOKEN : PASSWORD
      // Across the head cut, near byte 1,000, and across the tail cut, as far from the end.
      for (let shift = 0; shift < 80; shift += 3) {
        for (const position of [950 + shift, 10_000 - 1_060 + shift]) {
          const { output, cut } = excerptOutput(placed(secret, position, 10_000))
          expect(cut).toBe(true)
          expect(Buffer.byteLength(output)).toBeLessThanOrEqual(OUTPUT_MAX_BYTES)
          expect(partOf(value, output), `${position}`).toBe(false)
        }
      }
    }
    const whole = excerptOutput('short\n')
    expect(whole).toEqual({ output: 'short\n', cut: false })
    const long = excerptOutput(`first line\n${filler(9_000)}last line`)
    expect(long.output.startsWith('first line')).toBe(true)
    expect(long.output.endsWith('last line')).toBe(true)
  })

  it('counts the excerpt in bytes', () => {
    const { output } = excerptOutput('é€𝄞 '.repeat(2_000))
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(OUTPUT_MAX_BYTES)
    expect(Buffer.byteLength(output)).toBeGreaterThan(OUTPUT_MAX_BYTES - 20)
    expect(output).not.toContain('�')
  })

  it('masks only the two ends of a 50 MB output, and still leaves no part', () => {
    const size = 50 * 1024 * 1024
    const body = filler(size).slice(0, size)
    // Across every place a window of up to 128 KB from either end could start or stop.
    let text = body
    const edges = [1_000, 2_000, 16_384, 18_384, 32_768, 34_768, 65_536, 131_072]
    for (const edge of edges) {
      for (const position of [edge - 20, size - edge - 20]) {
        text = `${text.slice(0, position)} ${TOKEN} ${text.slice(position + TOKEN.length + 2)}`
      }
    }
    const { output, cut } = excerptOutput(text)
    expect(cut).toBe(true)
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(OUTPUT_MAX_BYTES)
    expect(partOf(TOKEN, output)).toBe(false)
  })

  it('leaves nothing of a key block that began before the end it reads', () => {
    const marker = (edge: string): string => `-----${edge} RSA ${'PRIVATE'} KEY-----`
    const body = `${tail}\n`.repeat(3_000)
    const text = `${filler(200_000)}${marker('BEGIN')}\n${body}${marker('END')}\ndone\n`
    const { output } = excerptOutput(text)
    expect(output).not.toContain(tail.slice(0, 12))
    expect(output.endsWith('done\n')).toBe(true)
  })

  it('keeps only the head of an output Claude Code cut itself', async () => {
    const stdout = `beginning\n${filler(28_000)}${TOKEN.slice(0, 12)}`
    await session(repo, [
      call('toolu_big', 'npm run noisy'),
      result('toolu_big', '<persisted-output>\nToo large\n</persisted-output>', 1, {
        toolUseResult: { stdout, stderr: '', persistedOutputPath: '/nowhere' }
      }),
      // A subagent's line carries the preview alone, cut anywhere.
      call('toolu_preview', 'npm run noisy'),
      result(
        'toolu_preview',
        `<persisted-output>\nOutput too large (40KB). Full output saved to: /nowhere\n\n` +
          `Preview (first 2KB):\nshown line\n${TOKEN.slice(0, 12)}\n...\n</persisted-output>`,
        1,
        { toolUseResult: undefined }
      )
    ])
    await index.refresh(repo)
    const [big, preview] = await records()
    expect(big.output.startsWith('beginning')).toBe(true)
    expect(big.cut).toBe(true)
    expect(preview.output).toBe('shown line')
    expect(await onDisk()).not.toContain(TOKEN.slice(4, 12))
  })

  it('keeps nothing of the end of an output that was cut short', async () => {
    const stdout = `beginning\n${filler(3_000)}${TOKEN.slice(0, 10)}\n... [412 lines truncated] ...`
    await session(repo, ran('toolu_a', 'npm run noisy', stdout))
    await index.refresh(repo)
    const [record] = await records()
    expect(record.output.startsWith('beginning')).toBe(true)
    expect(record.cut).toBe(true)
    expect(await onDisk()).not.toContain(TOKEN.slice(4, 10))
  })

  it('cuts a command to 500 characters, masked first', () => {
    for (let shift = 0; shift < 40; shift += 3) {
      const command = `echo ${'a'.repeat(450 + shift)} ${TOKEN} && ${assignment} make`
      const { command: kept, cut } = maskedCommand(command)
      expect(cut).toBe(true)
      expect([...kept].length).toBeLessThanOrEqual(COMMAND_MAX_CHARS)
      expect(partOf(TOKEN, kept), `${shift}`).toBe(false)
    }
  })

  it('records a call whose result line was too long to read', async () => {
    const s = await session(repo, [
      ...ran('toolu_huge', 'cat huge.log', 'x'.repeat(1_100_000)),
      call('toolu_next', 'ls', 2)
    ])
    await index.refresh(repo)
    await append(s, [result('toolu_next', 'marmot', 2)])
    await index.refresh(repo)
    const all = await records()
    expect(all.map((r) => [r.toolUseId, r.output, r.cut])).toEqual([
      ['toolu_huge', '', true],
      ['toolu_next', 'marmot', false]
    ])
  })

  it('drops the oldest past the cap, and does not read them back in', async () => {
    const small = newIndex({ commandLogMaxBytes: 20_000 })
    const many = Array.from({ length: 60 }, (_, i) =>
      ran(`toolu_${String(i).padStart(2, '0')}`, `echo ${i}`, 'walrus '.repeat(100), i)
    ).flat()
    const s = await session(repo, many)
    await small.refresh(repo)
    const [name] = (await fs.readdir(logDir())).filter((n) => n.endsWith('.jsonl'))
    const size = async (): Promise<number> => (await fs.stat(path.join(logDir(), name))).size
    expect(await size()).toBeLessThanOrEqual(20_000)
    const kept = (await records()).map((r) => r.toolUseId)
    expect(kept.length).toBeGreaterThan(5)
    expect(kept.at(-1)).toBe('toolu_59')
    expect(kept).not.toContain('toolu_00')

    // Read from the start again: what was dropped stays dropped.
    await fs.writeFile(s.transcriptPath, lines(many))
    await small.refresh(repo)
    expect((await records()).map((r) => r.toolUseId)).toEqual(kept)
  })

  it('is private to its owner', async () => {
    await session(repo, ran('toolu_a', 'ls', 'walrus'))
    await index.refresh(repo)
    expect((await fs.stat(logDir())).mode & 0o777).toBe(0o700)
    for (const name of await fs.readdir(logDir())) {
      expect((await fs.stat(path.join(logDir(), name))).mode & 0o777, name).toBe(0o600)
    }
  })

  it('goes on where it was stopped', async () => {
    for (let i = 0; i < 8; i++) await session(repo, ran(`toolu_${i}`, `echo ${i}`, 'walrus'))
    let pauses = 0
    const stopped: PromptIndex = newIndex({
      // The prompt index reads its eight first; stop among the command log's.
      pause: async () => {
        if (++pauses === 12) stopped.close()
      }
    })
    await stopped.refresh(repo)
    const before = (await records()).length
    expect(before).toBeLessThan(8)
    await index.refresh(repo)
    expect(await records()).toHaveLength(8)
  })
})

// ---- AC-13 --------------------------------------------------------------------

const WITHHELD = [
  'cat app/.env',
  'env | grep X',
  'kubectl get secret -o yaml',
  'kubectl -n prod get secrets db -o json',
  'cat .env.local',
  'cat "app/.env"',
  `cat 'app/.e''nv'`,
  'cat \\.env',
  'cd app && cat .env',
  'echo "$(cat .env)"',
  'echo `cat .env`',
  'wc -l < .env',
  'base64 < server.pem',
  'sudo cat /etc/ssl/private/server.key',
  'ls | xargs cat',
  'echo .env | xargs cat',
  'F=.env; cat "$F"',
  'cat "$ENV_FILE"',
  'cat $(ls -a | head -1)',
  'while read l; do echo "$l"; done < "$FILE"',
  `python3 - <<'EOF'\nprint(open('.env').read())\nEOF`,
  `bash <<'EOF'\ncat "$target"\nEOF`,
  'git show HEAD:.env',
  'docker exec web env',
  'docker compose exec app printenv',
  'docker exec -it web sh -c "env | sort"',
  'printenv',
  'printenv DB_HOST',
  '/usr/bin/env',
  'env -0',
  'sudo env',
  `bash -c 'env'`,
  'ssh host env',
  'export -p',
  'export',
  'set',
  'declare -x',
  'echo $API_KEY',
  'echo "it is ${GITHUB_TOKEN}"',
  'cat <<EOF\n$DB_PASSWORD\nEOF',
  'cat ~/.ssh/config',
  'ls ~/.ssh',
  'cat ~/.aws/config',
  'cd ~/.kube && cat config',
  'cat ~/.docker/config.json',
  'cat ~/.netrc',
  'cat .npmrc',
  'cat ~/.pypirc',
  'cat ~/.pgpass',
  'cat ~/.git-credentials',
  'cat credentials.json',
  'cat terraform.tfstate',
  'cat id_ed25519',
  'cat .en*',
  'head .??v',
  'cat *.pem',
  'cat .{env,local}',
  `find . -name '.en*' -exec cat {} +`,
  'gh auth token',
  `node -e 'console.log(process.env)'`,
  `node -e 'console.log(process.env.HOME)'`,
  `echo '$API_KEY'`,
  'curl -s -H "Authorization: Bearer $TOKEN" https://api.example.test/x',
  `python3 -c "import os; print(dict(os.environ))"`,
  'gcloud auth print-access-token',
  'cat /proc/self/environ',
  `cat 'unterminated`
]

const KEPT = [
  'env X=1 npm test',
  'cat README.md',
  'npm test',
  'ls -la src',
  'git status && git diff src/main',
  'grep -rn "useEnv" src',
  'echo "$HOME"',
  'cd "$DIR" && npm test',
  'kubectl get pods',
  'grep -rn "process.env" src',
  'export FOO=1',
  'set -euo pipefail; npm run build',
  'env FOO=bar BAZ=1 node script.js',
  'docker exec web npm test',
  'cat package.json',
  `sed -n '5,$p' src/index.ts`,
  `awk '{print $1}' list.txt`,
  'for f in a b; do echo "$f"; done',
  'wc -l src/*.ts',
  `git commit -m "fix: it's done"`,
  `cat <<'EOF' > notes.md\nit's fine\nEOF`,
  'echo $PWD',
  'git log --oneline | head -20',
  'grep -i env notes.txt',
  '{ cat notes.txt; }'
]

describe('output that comes from a secret source', () => {
  it('withholds output for secret sources', async () => {
    expect(WITHHELD.filter((c) => !withholdsOutput(c))).toEqual([])
    expect(KEPT.filter((c) => withholdsOutput(c))).toEqual([])

    await session(repo, [
      ...ran('toolu_1', 'cat app/.env', 'walrus=1'),
      ...ran('toolu_2', 'env | grep X', 'X=walrus'),
      ...ran('toolu_3', 'kubectl get secret -o yaml', 'data: walrus'),
      ...ran('toolu_4', 'env X=1 npm test', 'walrus passed'),
      ...ran('toolu_5', 'cat README.md', '# walrus')
    ])
    await index.refresh(repo)
    expect((await records()).map((r) => [r.command, r.output])).toEqual([
      ['cat app/.env', ''],
      ['env | grep X', ''],
      ['kubectl get secret -o yaml', ''],
      ['env X=1 npm test', 'walrus passed'],
      ['cat README.md', '# walrus']
    ])
  })

  // A rule that takes a long command apart again and again would run past the test's time limit.
  it('reads a hostile command to its end', () => {
    for (const piece of ['gcloud ', 'kubectl ', 'gh auth status ', 'ssm get-parameter ']) {
      expect(typeof withholdsOutput(piece.repeat(30_000)), piece).toBe('boolean')
    }
    expect(withholdsOutput(`cat ${'*?'.repeat(40)}x`)).toBe(true)
    for (const c of [
      'gh auth status -t',
      'gcloud auth print-access-token',
      'kubectl create token x'
    ]) {
      expect(withholdsOutput(c), c).toBe(true)
    }
    expect(withholdsOutput('gh repo view')).toBe(false)
  })

  it('withholds an output that shows the lines of a secret file, whatever the command', async () => {
    await session(repo, [
      ...ran('toolu_1', 'grep -r walrus .', 'src/a.ts: walrus\n./app/.env:PIN=walrus'),
      ...ran('toolu_2', 'git show', 'diff --git a/.env b/.env\n+PIN=walrus'),
      ...ran('toolu_3', 'head -n 2 app/*', '==> app/server.key <==\nwalrus'),
      ...ran('toolu_4', 'grep -r walrus src', 'src/a.ts: walrus')
    ])
    await index.refresh(repo)
    expect((await records()).map((r) => r.output)).toEqual(['', '', '', 'src/a.ts: walrus'])
  })
})

// ---- AC-15 --------------------------------------------------------------------

async function verb(
  args: Record<string, unknown>,
  caller?: ToolHandlerCtx['caller'],
  denyFolders: string[] = []
): Promise<Record<string, unknown>> {
  const handler = WIRED_TOOLS.find((t) => t.op === 'memory_query')!.handler!
  const res = await handler({ folder: repo, query: 'walrus', ...args }, {
    folder: repo,
    folders: [],
    denyFolders,
    bridge: undefined,
    ...(caller ? { caller } : {})
  } as ToolHandlerCtx)
  return JSON.parse((res.content[0] as { text: string }).text) as Record<string, unknown>
}

describe('who gets no command, and what erases the log', () => {
  it('forget and switches erase the log', async () => {
    const side = addWorktree(repo, 'side')
    const gone = await session(repo, ran('toolu_gone', 'echo gone-walrus', 'walrus', 1))
    await session(repo, ran('toolu_here', 'echo here-walrus', 'walrus', 2))
    await session(side, ran('toolu_side', 'echo side-walrus', 'walrus', 3))
    await index.refresh(repo)
    setPromptIndex(index)

    await remove(gone)
    await index.refresh(repo)
    // Kept: its transcript is gone, and the count says so.
    expect(await found('walrus')).toContain('echo gone-walrus')
    expect(await index.keptSessions(repo)).toBe(1)
    expect(await index.forget(repo)).toBe(1)
    expect(await onDisk()).not.toContain('gone-walrus')
    expect(await onDisk()).toContain('here-walrus')
    await index.refresh(repo)
    expect((await records()).map((r) => r.toolUseId)).toEqual(['toolu_here', 'toolu_side'])

    await setSessionDigests(side, false)
    expect(await found('walrus')).toEqual(['echo here-walrus'])
    await index.refresh(repo)
    expect(await onDisk()).not.toContain('side-walrus')
    expect(await onDisk()).toContain('here-walrus')

    await setSessionDigests(repo, false)
    await index.refresh(repo)
    expect(await onDisk()).not.toContain('walrus')
  })

  it('erases the kept commands of a repository with no session left listed', async () => {
    const s = await session(repo, ran('toolu_a', 'echo walrus', 'walrus'))
    await index.refresh(repo)
    await remove(s)
    await setSessionDigests(repo, false)
    await newIndex().refresh()
    expect(await onDisk()).not.toContain('walrus')
  })

  it('leaves none of what ran while its folder was off', async () => {
    const s = await session(repo, ran('toolu_before', 'echo before-walrus', 'walrus', 1))
    await setSessionDigests(repo, false)
    await append(s, ran('toolu_off', 'echo off-walrus', 'walrus', 5))
    await index.refresh(repo)
    await setSessionDigests(repo, true, Date.parse(at(10)))
    await append(s, ran('toolu_on', 'echo on-walrus', 'walrus', 11))
    await index.refresh(repo)
    expect((await records()).map((r) => r.toolUseId)).toEqual(['toolu_on'])
    expect(await onDisk()).not.toContain('off-walrus')
  })

  it('judges a command by the folder it ran in too', async () => {
    const side = addWorktree(repo, 'side')
    await session(repo, ran('toolu_a', 'echo walrus', 'walrus', 1, { cwd: side }))
    await index.refresh(repo)
    expect(await found('walrus', { denied: (dir) => dir === side })).toEqual([])
    await setSessionDigests(side, false)
    expect(await found('walrus')).toEqual([])
    await index.refresh(repo)
    expect(await onDisk()).not.toContain('echo walrus')
  })

  it('answers none of a blocked folder, nor to a session without prompt search', async () => {
    await session(repo, ran('toolu_a', 'echo walrus', 'walrus'))
    await index.refresh(repo)
    setPromptIndex(index)
    expect((await verb({})).commands).toHaveLength(1)
    expect((await verb({ prompts: false })).commands).toBeUndefined()
    expect((await verb({ scope: 'global' })).commands).toBeUndefined()
    expect((await verb({}, undefined, [repo])).commands).toBeUndefined()
    for (const role of ['reader', 'worker', 'verifier']) {
      const scoped = { kind: 'scoped', scope: { role } } as ToolHandlerCtx['caller']
      expect((await verb({}, scoped)).commands, role).toBeUndefined()
    }
  })

  it('follows a transcript that was rewritten: Forget takes what none holds any more', async () => {
    const s = await session(repo, [
      ...ran('toolu_a', 'echo first-walrus', 'walrus', 1),
      ...ran('toolu_b', 'echo second-walrus', 'walrus', 2)
    ])
    await index.refresh(repo)
    await fs.writeFile(s.transcriptPath, lines(ran('toolu_b', 'echo second-walrus', 'walrus', 2)))
    await index.refresh(repo)
    expect(await index.keptSessions(repo)).toBe(1)
    await index.forget(repo)
    expect((await records()).map((r) => r.toolUseId)).toEqual(['toolu_b'])
  })
})

// ---- Leave it out when in doubt -------------------------------------------------

const all = (commands: readonly string[]): string[] => commands.filter((c) => !withholdsOutput(c))
const none = (commands: readonly string[]): string[] => commands.filter((c) => withholdsOutput(c))

/** `inner`, handed to a shell `depth` times over. */
function nested(inner: string, depth: number): string {
  let command = inner
  for (let i = 0; i < depth; i++) command = `bash -c ${JSON.stringify(command)}`
  return command
}

describe('the string a command hands to another is read too', () => {
  it('judges it as a command of its own', () => {
    expect(
      all([
        `bash -c 'cat $KEYFILE'`,
        `zsh -lc 'cat "$F"'`,
        `eval 'cat $F'`,
        `sh -c 'cat *'`,
        `bash -c "cat $(ls -a | head -1)"`,
        `docker exec web sh -c 'cat $KEYFILE'`,
        `podman exec db bash -c 'printenv'`,
        `kubectl exec deploy/web -- sh -c 'cat $F'`,
        `ssh deploy@host.test 'cat $KEYFILE'`,
        `ssh -p 2222 -i ~/k host.test "cat \\$HOME/conf/s*"`,
        `sudo bash -c 'cat $F'`,
        `env A=1 sh -c 'cat $F'`,
        `watch -n 5 'cat $F'`,
        `time nohup bash -c 'cat $F'`,
        `ls | xargs -I{} sh -c 'cat {}'`,
        `bash -c 'cd deploy && cat $(ls | head -1)'`,
        nested('cat $F', 4),
        nested('ls', 5),
        `bash -c 'cat "unterminated'`
      ])
    ).toEqual([])
    expect(
      none([`bash -c 'npm run build'`, nested('ls src', 4), `ssh host.test 'uptime'`])
    ).toEqual([])
  })
})

describe('an environment read in inline code', () => {
  it('leaves the output out, one variable or all', () => {
    expect(
      all([
        `ruby -e 'puts ENV.to_h'`,
        `ruby -e 'puts ENV["HOME"]'`,
        `php -r 'var_dump(getenv());'`,
        `php -r 'print_r($_ENV);'`,
        `php -r 'print_r($_SERVER);'`,
        `perl -e 'print %ENV'`,
        `deno eval 'console.log(Deno.env.toObject())'`,
        `bun -e 'console.log(Bun.env)'`,
        `node -p 'process.env.HOME'`,
        `python3 -c 'import os;[print(k) for k in os.environ.items()]'`,
        `python3.12 -c 'import os; print(os.getenv("HOME"))'`,
        `docker exec -i web python3 <<'EOF'\nimport os\nprint(os.getenv('HOME'))\nEOF`,
        `node - <<'EOF'\nconsole.log(process.env)\nEOF`
      ])
    ).toEqual([])
    expect(none([`node -e 'console.log(1 + 1)'`, 'python3 manage.py migrate'])).toEqual([])
  })
})

describe('a secret’s name in the command', () => {
  it('leaves the output out', () => {
    expect(
      all([
        'echo $DB_PW',
        'echo $GH_PAT',
        'echo $STRIPE_SK',
        'echo $JWT_SIGNING',
        'echo $DATABASE_DSN',
        'echo $ROOT_PW',
        'echo $SMTP_PASS',
        'declare -p GH_PAT',
        './scripts/mint-token.sh',
        'bash scripts/print-password.sh',
        'cat secrets/prod.txt',
        'cat ~/.config/tool/token',
        './cli get --name apiKey',
        'ls app/private_key',
        "mysql -e 'select user, authentication_string from mysql.user'",
        'curl -s https://api.example.test/oauth/token',
        'export DB_PASSWORD=x && npm publish'
      ])
    ).toEqual([])
  })

  it('but not in what a search looks for, a source file’s path or a test filter', () => {
    expect(
      none([
        'grep -rn "token" src',
        'rg -n password app',
        'git grep -n "secret" -- src',
        'grep -e auth -e token -r src',
        "find . -name '*secret*'",
        'cat src/auth/token.ts',
        'sed -n 1,40p app/Http/Controllers/Auth/password-reset.php',
        'cat docs/auth.md',
        'npm test -- auth',
        'npm run test:unit -- token',
        'npx vitest run tests/auth token',
        'pytest -k password',
        'php artisan test --filter Token',
        'go test -run Secret ./...',
        'git log --author=someone -3',
        'echo $PWD && ls authors'
      ])
    ).toEqual([])
  })
})

describe('a secret file by its name', () => {
  it('is one in the command', () => {
    expect(
      all(
        [
          '.secrets',
          '.vault-token',
          '.vault_pass',
          'prod.tfvars',
          '/etc/shadow',
          '.htpasswd',
          'api_token.txt',
          '/run/secrets/db',
          '/var/run/secrets/kubernetes.io/serviceaccount/ca.crt',
          'env.local',
          'config/env.production',
          'certs/server.key.bak',
          'certs/server.pem.old',
          'certs/server.key~',
          'server.key.orig',
          'server.key.2',
          '.env.swp',
          'id_rsa-1'
        ].map((file) => `cat ${file}`)
      )
    ).toEqual([])
    expect(none(['cat src/env.ts', 'cat env.d.ts', 'cat notes.old', 'cat src/token.ts'])).toEqual(
      []
    )
  })

  it('is one as the prefix of an output line', async () => {
    const shown = [
      'server.key:2:walrus',
      'id_rsa:2:walrus',
      'server.key-3-walrus',
      'certs/server.pem.bak:1:walrus',
      'prod.env:2:X=walrus',
      'credentials:2:walrus',
      'api_token.txt:1:walrus',
      './.vault_pass:walrus',
      'x\nprod.env\n2:X=walrus'
    ]
    await session(
      repo,
      shown.flatMap((out, i) => ran(`toolu_${String(i).padStart(2, '0')}`, 'grep -rn x d', out))
    )
    await session(repo, ran('toolu_99', 'grep -rn x src', 'src/token.ts:4: walrus\nname: walrus'))
    await index.refresh(repo)
    const kept = (await records()).filter((r) => r.output !== '')
    expect(kept.map((r) => r.toolUseId)).toEqual(['toolu_99'])
  })
})

describe('commands that print a configuration or a state', () => {
  it('leaves their output out', () => {
    expect(
      all([
        'terraform output',
        'terraform -chdir=infra output -json',
        'terraform show',
        'tofu state pull',
        'aws configure get region',
        'aws --profile x configure list',
        'gcloud secrets versions access latest --secret=db',
        'az keyvault secret show --name db',
        'bw get item db',
        'op item get db',
        'pass work/db',
        'heroku config -a app',
        'heroku config:get X',
        'supabase status',
        'redis-cli -h cache config get requirepass',
        'php artisan config:show database',
        'composer config --global --list',
        'npm config ls -l',
        'htpasswd -nb admin x',
        'openssl rand -hex 20',
        'openssl enc -d -a -in a',
        'openssl rsa -in a',
        'docker inspect web',
        'docker compose -f a.yml config',
        'helm get values web',
        'sops -d config/enc.yaml',
        'ansible-vault view group_vars/all.yml',
        'gpg -d file.gpg',
        'git config -l',
        'git -C app config --list',
        'curl -sv https://api.example.test',
        'curl --verbose https://api.example.test'
      ])
    ).toEqual([])
    expect(
      none([
        'terraform plan',
        'docker compose up -d',
        'git config user.name',
        'curl -s https://api.example.test/version',
        'npm run build',
        'grep -rn "terraform output" docs',
        'ls terraform'
      ])
    ).toEqual([])
  })
})

// ---- One log never takes the other down ------------------------------------------

/** A typed prompt, so the prompt index has something of its own. */
const typed = (text: string, minute = 1): Rec => ({
  uuid: `h-${++uuid}`,
  type: 'user',
  origin: { kind: 'human' },
  promptSource: 'typed',
  timestamp: at(minute),
  message: { role: 'user', content: text }
})

async function logFile(dir: 'command-log' | 'prompt-index', suffix = '.jsonl'): Promise<string> {
  const root = path.join(userData.dir, dir)
  const name = (await fs.readdir(root)).find((n) => n.endsWith(suffix))!
  return path.join(root, name)
}

/** What a later Harnu would leave: a schema this one does not know. */
async function newer(file: string): Promise<void> {
  const [head, ...rest] = (await fs.readFile(file, 'utf8')).split('\n')
  await fs.writeFile(file, [head.replace(/"schema":\d+/, '"schema":99'), ...rest].join('\n'))
}

/** A log that cannot be read at all, for any user: a folder stands where the file was. */
async function unreadable(file: string): Promise<void> {
  await fs.rm(file)
  await fs.mkdir(file)
}

async function both(): Promise<PromptSession> {
  const s = await session(repo, [
    typed('remember the walrus', 1),
    ...ran('toolu_a', 'echo walrus', 'walrus', 2)
  ])
  await index.refresh(repo)
  return s
}

const everything = async (): Promise<string> => {
  const root = userData.dir
  const names = await fs.readdir(root, { recursive: true, withFileTypes: true })
  const texts = await Promise.all(
    names.filter((e) => e.isFile()).map((e) => fs.readFile(path.join(e.parentPath, e.name), 'utf8'))
  )
  return texts.join('')
}

describe('a broken log takes nothing else down', () => {
  for (const [how, spoil] of [
    ['from a newer Harnu', newer],
    ['unreadable', unreadable]
  ] as const) {
    it(`prompts are answered when the command log is ${how}, and Forget says so`, async () => {
      const s = await both()
      await spoil(await logFile('command-log'))
      await index.refresh(repo)
      const answer = await index.search(repo, 'walrus', { build: false })
      expect(answer.prompts).toHaveLength(1)
      expect(answer.commands).toBeUndefined()
      expect(answer.promptIndex).toBe('unavailable')

      await remove(s)
      await expect(index.forget(repo)).rejects.toThrow(
        /command log.*not be erased.*typed prompts.*erased/i
      )
      expect(await everything()).not.toContain('remember the walrus')
    })

    it(`commands are answered when the prompt index is ${how}, and Forget says so`, async () => {
      const s = await both()
      await spoil(await logFile('prompt-index', '.kept.jsonl'))
      const answer = await index.search(repo, 'walrus', { build: false })
      expect(answer.commands).toHaveLength(1)

      await remove(s)
      await expect(index.forget(repo)).rejects.toThrow(
        /typed prompts.*not be erased.*command log.*erased/i
      )
      expect(await everything()).not.toContain('echo walrus')
    })
  }

  it('a command search that runs out of time never costs the prompts', async () => {
    await both()
    const slow = newIndex({ commandBudgetMs: 0 })
    const answer = await slow.search(repo, 'walrus', { build: false })
    expect(answer.prompts).toHaveLength(1)
    expect(answer.commands).toBeUndefined()
    expect(answer.promptIndex).toBe('unavailable')
  })

  it('finds an accented word without its accents', async () => {
    await session(
      repo,
      ran('toolu_a', 'echo x', 'The CAF\u00c9 R\u00c9SUM\u00c9 is ready \u2014 yes', 1)
    )
    await index.refresh(repo)
    expect(await found('cafe resume')).toEqual(['echo x'])
  })
})

// ---- The write loop and the files ------------------------------------------------

function commandLog(over: Partial<Parameters<typeof createCommandLog>[0]> = {}) {
  return createCommandLog({
    dir: logDir,
    refusal: async (folder, ownerRepo, lastAt) => digestRefusal({ folder, ownerRepo, lastAt }),
    refusalOf: async (folder, ownerRepo, lastAt) => digestRefusal({ folder, ownerRepo, lastAt }),
    locked: async (_hash, work) => work(),
    markOf: async (_path, offset) => String(offset),
    pause: async () => undefined,
    closed: () => false,
    ...over
  })
}

const listed = (): Map<string, PromptSession[]> => new Map(sessions.map((s) => [s.sessionId, [s]]))

describe('the files', () => {
  it('pauses inside the write of one long transcript', async () => {
    const many = Array.from({ length: 2_000 }, (_, i) => ran(`toolu_${i}`, 'ls', 'x', i)).flat()
    await session(repo, many)
    let pauses = 0
    await commandLog({ pause: async () => void pauses++ }).build(repo, listed())
    // Once for the file, then as it judges the records and as it writes them.
    expect(pauses).toBeGreaterThanOrEqual(1 + 3 + 3)
    expect(await records()).toHaveLength(2_000)
  })

  it('does not parse the log again in a pass with nothing new', async () => {
    await session(repo, ran('toolu_a', 'ls', 'walrus'))
    const log = commandLog()
    await log.build(repo, listed())
    await log.build(repo, listed())
    const file = await logFile('command-log')
    await fs.chmod(file, 0o000)
    try {
      await expect(log.build(repo, listed())).resolves.toBeUndefined()
    } finally {
      await fs.chmod(file, 0o600)
    }
  })

  it('records a call whose result was too long to read, also when it is the last', async () => {
    await session(repo, ran('toolu_huge', 'cat huge.log', 'x'.repeat(1_100_000)))
    await index.refresh(repo)
    expect((await records()).map((r) => [r.command, r.output, r.cut])).toEqual([
      ['cat huge.log', '', true]
    ])
  })

  it('makes an existing folder private', async () => {
    await fs.mkdir(logDir(), { recursive: true, mode: 0o755 })
    await fs.chmod(logDir(), 0o755)
    await session(repo, ran('toolu_a', 'ls', 'walrus'))
    await index.refresh(repo)
    expect((await fs.stat(logDir())).mode & 0o777).toBe(0o700)
  })

  it('writes a set-aside copy anew only when something of it has to go', async () => {
    await session(repo, ran('toolu_a', 'ls', 'walrus'))
    await index.refresh(repo)
    const file = await logFile('command-log')
    const line = (await fs.readFile(file, 'utf8')).split('\n')[1]
    await fs.writeFile(file, `{"schema":1,"ma\n${line}\n`)
    await index.refresh(repo)
    const aside = await logFile('command-log', '.aside')
    await index.refresh(repo)
    // Writing it anew would give it the time of the write.
    const past = new Date(T0)
    await fs.utimes(aside, past, past)
    await newIndex().refresh(repo)
    await newIndex().refresh(repo)
    expect((await fs.stat(aside)).mtimeMs).toBe(T0)
  })

  it('takes away the temporary copy a killed write left', async () => {
    await session(repo, ran('toolu_a', 'ls', 'walrus'))
    await index.refresh(repo)
    const file = await logFile('command-log')
    const left = path.join(logDir(), `.${path.basename(file)}.x.tmp`)
    await fs.writeFile(left, 'walrus')
    await newIndex().refresh(repo)
    await expect(fs.stat(left)).rejects.toThrow()
  })

  it('keeps a rewritten log private', async () => {
    const side = addWorktree(repo, 'side')
    await session(repo, ran('toolu_a', 'ls', 'walrus'))
    await session(side, ran('toolu_b', 'ls', 'walrus'))
    await index.refresh(repo)
    await setSessionDigests(side, false)
    await index.refresh(repo)
    expect((await fs.stat(await logFile('command-log'))).mode & 0o777).toBe(0o600)
  })

  it('drops a call that waits for its result once its folder is turned off', async () => {
    const side = addWorktree(repo, 'side')
    await session(repo, ran('toolu_a', 'ls', 'walrus'))
    await session(side, [call('toolu_b', 'echo waiting-narwhal', 2)])
    await index.refresh(repo)
    expect(await onDisk()).toContain('waiting-narwhal')
    await setSessionDigests(side, false)
    await index.refresh(repo)
    expect(await onDisk()).not.toContain('waiting-narwhal')
  })

  it('drops a waiting call that ran in a folder turned off since', async () => {
    const side = addWorktree(repo, 'side')
    await session(repo, [call('toolu_b', 'echo waiting-narwhal', 2, { cwd: side })])
    await index.refresh(repo)
    expect(await onDisk()).toContain('waiting-narwhal')
    await setSessionDigests(side, false)
    await index.refresh(repo)
    expect(await onDisk()).not.toContain('waiting-narwhal')
  })

  it('does not take in what is older than what it dropped for size', async () => {
    const small = newIndex({ commandLogMaxBytes: 20_000 })
    const many = Array.from({ length: 60 }, (_, i) =>
      ran(`toolu_${String(i).padStart(2, '0')}`, `echo ${i}`, 'walrus '.repeat(100), i + 100)
    ).flat()
    await session(repo, many)
    await small.refresh(repo)
    await session(repo, ran('toolu_old', 'echo old', 'walrus', 1))
    await small.refresh(repo)
    expect((await records()).map((r) => r.toolUseId)).not.toContain('toolu_old')
  })

  it('masks again on the way out', async () => {
    await session(repo, ran('toolu_a', 'ls', 'walrus'))
    await index.refresh(repo)
    const file = await logFile('command-log')
    const [head, line] = (await fs.readFile(file, 'utf8')).split('\n')
    const spoiled = line.replace('"output":"walrus"', `"output":"walrus ${TOKEN}"`)
    await fs.writeFile(file, `${head}\n${spoiled}\n`)
    const [hit] = (await index.search(repo, 'walrus', { build: false })).commands!
    expect(partOf(TOKEN, hit.output)).toBe(false)
  })
})

describe('a search that names no file', () => {
  it('leaves the output out when it looks through folders', () => {
    expect(
      all([
        'grep -rh walrus .',
        'grep -r --no-filename walrus .',
        'grep -ho walrus -R conf',
        'grep -h walrus conf/*',
        'rg -I walrus',
        'rg --no-filename walrus conf',
        'git grep -h walrus'
      ])
    ).toEqual([])
    expect(
      none([
        'grep -h walrus src/a.ts',
        'grep -rIn walrus src',
        'rg -n walrus',
        'grep -rn -- -h src'
      ])
    ).toEqual([])
  })
})

describe('what was left out before is left out still', () => {
  it('keeps no output where an interpreter and the whole environment share a command', () => {
    expect(
      all([
        'node build.js && grep -rn "process.env" src',
        `cat > x.py <<'EOF'\nimport os\nprint(os.environ)\nEOF\npython3 x.py`,
        'echo "run gh auth token"',
        'grep -rn "gh auth token" docs'
      ])
    ).toEqual([])
  })
})

describe('the end of a key block with no beginning', () => {
  it('leaves the whole output out', async () => {
    const end = ['-----END ', 'PRIVATE KEY-----'].join('')
    await session(repo, ran('toolu_a', './show', `${`${'A'.repeat(64)}\n`.repeat(3)}${end}\n`, 1))
    await index.refresh(repo)
    expect((await records()).map((r) => [r.command, r.output])).toEqual([['./show', '']])
  })
})

// ---- A variable the same command sets --------------------------------------------

describe('a variable the command itself sets to plain text', () => {
  it('is read as if it had been typed', () => {
    expect(
      none([
        'F=src/a.ts; cat $F',
        'F=notes.txt && wc -l $F',
        'D=src; grep -rn walrus $D',
        'D=/tmp/work; cat $D/out.log',
        'export D=docs; cat ${D}/guide.md',
        'A=src; B=$A/lib; sed -n 1,5p $B/x.ts',
        'cd app && F=a.txt && cat $F',
        'echo start; F=a.txt\ncat $F',
        'F=a.txt || true; cat $F',
        'cat $HOME/notes.txt',
        'grep -rn walrus "$PWD/src"',
        'tail -20 $TMPDIR/build.log',
        'for f in a.ts b.ts c.ts; do head -5 $f; done',
        'for d in src tests; do grep -rn walrus $d; done',
        'F=a.txt; cat < $F',
        'LOG=out.log; npm run build > $LOG 2>&1; tail -20 $LOG',
        'F=a.txt; cat "$F" 2>&1 | grep -c walrus; G=b.txt; cat $G'
      ])
    ).toEqual([])
  })

  it('judges what it stands for by the same rules', () => {
    expect(
      all([
        'F=.en; cat ${F}v',
        'A=.e; B=nv; cat $A$B',
        "F='a.txt .env'; cat $F",
        'F=.env; cat "$F"',
        'N=secr; cat conf/${N}ets.json',
        'for f in a.txt .env; do cat $f; done',
        'for f in a.ts token; do cat $f; done',
        'cat $HOME/.netrc',
        'D=~/.ssh; cat $D/id',
        'C=printenv; $C',
        'T=terraform; $T output',
        'C=\'cat .env\'; bash -c "$C"'
      ])
    ).toEqual([])
  })

  // Where it cannot be told what the variable holds, the output is left out as before.
  it('is not believed when something else could have set it', () => {
    expect(
      all([
        'F=$(echo .env); cat $F',
        'F=`echo .env`; cat $F',
        'F=a.txt; F=b.txt; cat $F',
        'F=a.txt; F+=.bak; cat $F',
        'F=a.txt cat $F',
        'cat $F; F=a.txt',
        'false && F=a.txt; cat $F',
        'true || F=a.txt; cat $F',
        'cd x && F=a.txt; cat $F',
        'cd x && F=a.txt; echo $(cat $F)',
        'cd x && F=a.txt || cat $F',
        'F=a.txt | true; cat $F',
        'F=a.txt & cat $F',
        'echo x | F=a.txt; cat $F',
        '(F=a.txt); cat $F',
        'echo $(F=a.txt); cat $F',
        'if false; then F=a.txt; fi; cat $F',
        'while false; do F=a.txt; done; cat $F',
        'for i in 1; do F=a.txt; done; cat $F',
        'case x in y) F=a.txt;; esac; cat $F',
        'f() { F=a.txt; }; cat $F',
        '{ F=a.txt; }; cat $F',
        "'F=a.txt'; cat $F",
        '\\F=a.txt; cat $F',
        'F=a.txt; read F; cat $F',
        'F=a.txt; read -r F <<< b; cat $F',
        'F=a.txt; . ./vars; cat $F',
        'F=a.txt; source vars; cat $F',
        'F=a.txt; eval "$X"; cat $F',
        'F=a.txt; export $(cat list); cat $F',
        'F=a.txt; printf -v F %s b; cat $F',
        'F=a.txt; declare -n R=F; R=b; cat $F',
        'F=a.txt; unset F; cat $F',
        'F=a.env.txt; cat $F:r',
        'F=a.envx; cat $F[1,5]',
        'F=conf/x; cat "$F:t"',
        'F=a.env.txt; G=$F:r; cat $G',
        'if false; then :; F=a.txt; fi; cat $F',
        'while false; do :; F=a.txt; done; cat $F',
        'f() { :; F=a.txt; }; cat $F',
        'F=logs/run-*; cat $F',
        'for f in out/run-*; do cat $f; done',
        '(false) && F=a.txt; cat $F',
        'x=$(false) && F=a.txt; cat $F',
        '((0)) && F=a.txt; cat $F',
        'F=a.txt; ((F++)); cat $F',
        'F=a.txt; : $[F=1]; cat $F',
        'F=a.txt; x=$(( (1+2) * F )); cat $F',
        'F=a.txt; (( x )) ; eval y; cat $F',
        'F=a.txt; F[0]=$S; cat $F',
        'F=a.txt; F[1]+=x; cat $F',
        'F=a.txt; command -p source x; cat $F',
        'F=a.txt; time -p eval x; cat $F',
        'F=a.txt; noglob source x; cat $F',
        'F=a.txt; - source x; cat $F',
        'F=a.txt; print -vF x; cat $F',
        'f() F=a.txt; cat $F',
        '(true; case x in a) :;; esac; F=a.txt); cat $F',
        'F=a.txt; FOO=1 source x; cat $F',
        'F=a.txt; FOO=1 eval x; cat $F',
        'F=a.txt; >log source x; cat $F',
        'F=a.txt; >>log 2>err eval x; cat $F',
        'F=a.txt; printf -vF %s b; cat $F',
        'F=a.txt; read -aF <<< b; cat $F',
        'F=a.txt; $RUN; cat $F',
        'F=a.txt; trap "F=.env" DEBUG; cat $F',
        'F=a.txt; ((F=1)); cat $F',
        'F=a.txt; : ${F:=b}; cat $F',
        'G=a; F=${G:-b}; cat $F',
        'F=a.txt; cat ${!F}',
        'F=a/b.txt; cat ${F/b/c}',
        'F=(a.txt b); cat ${F[1]}',
        'IFS=:; F=a.txt:b; cat $F',
        'set -a; F=a.txt; cat $F',
        "F='*'; cat $F",
        'F=src/*; cat $F',
        'F=a.txt; for F in .env; do :; done; cat $F',
        'for f in $(ls -a); do cat $f; done',
        'for f in conf/*; do cat $f; done',
        'for f; do cat $f; done',
        'for f in {a,b}; do cat $f; done',
        'if true; then for f in a.ts; do :; done; fi; cat $f',
        'HOME=/x; cat $HOME/y.txt',
        'D=$PWD; cat $D/$UNKNOWN',
        "F=a.txt; bash -c 'cat $F'",
        'API_KEY=a.txt; cat $API_KEY',
        'KEYFILE=a.txt; cat $KEYFILE',
        'F=\'$G\'; cat "$F"',
        'REPLY=a.txt; cat $REPLY'
      ])
    ).toEqual([])
  })
})

// ---- Only the forms it knows ------------------------------------------------------

describe('a variable is followed only through the forms the reader names', () => {
  it('follows it through plain commands, redirections and comments', () => {
    expect(
      none([
        'F=a.txt; sed -n 1,5p $F 2>/dev/null | grep -c walrus',
        'F=src/*.ts; wc -l $F',
        'for f in a.ts "b c.ts"\ndo\n  cat $f\ndone',
        'F=a.txt; cat $F | head -3 || echo none',
        'export D=docs\ncat "$D/guide.md" # read it',
        'F=a.txt; LANG=C sort $F',
        'F=a.txt; echo "exit $?"; cat $F',
        'F=a.log; ./build.sh >> $F 2>&1; cat $F',
        'F=a.txt; git log --oneline; cat $F',
        'F=a.txt; echo "a \\"quoted\\" $F"; cat $F',
        'F=a.txt; echo ok \\\n  && cat $F',
        'C=cat; $C notes.txt',
        'R=a.txt; cat $R $HOME/b.txt'
      ])
    ).toEqual([])
  })

  it('knows no variable where anything else stands in the command', () => {
    expect(
      all([
        'F=($(ls | grep ^prod)); cat $F',
        'FILES=(\n  $(ls | grep ^prod)\n)\ncat $FILES',
        'F=("$(ls | grep ^prod)") && cat $F',
        'F=(conf/*); cat ${F}',
        'files=(prod.*); cat $files',
        "ls | grep ^prod | xargs -I{} sh -c 'F={}; cat $F'",
        'F=a.log; print -rvF -- $(ls); cat $F',
        'MATCH=a.log; [[ $(ls) =~ .+ ]]; cat $MATCH',
        "F=a.log; printf $'-vF' %s x; cat $F",
        'F=a.log; printf x; cat $F',
        'F=a.log; (true); cat $F',
        'true || F=a.log && cat $F',
        'F=a.log; env sh -c ls; cat $F',
        'F=a.log; docker exec box sh -c ls; cat $F',
        'F=a.log; echo {a,b}; cat $F',
        'F=a.log; echo $(date); cat $F',
        'F=a.log; echo `date`; cat $F',
        'F=a.log; echo "`date`"; cat $F',
        'F=a.log; echo $((1)); cat $F',
        'F=a.log; [ -f x ]; cat $F',
        'F=a.log; test -f x; cat $F',
        'F=a.log; vared F; cat $F',
        'F=a.log; some_function; cat $F',
        'F=a.log; wait -p F; cat $F',
        'F=a.log; command ls; cat $F',
        'F=a.log; sh -c ls; cat $F',
        'F=a.log; ls | xargs -I% echo %; cat $F',
        'F=a.log; echo x & cat $F',
        'F=a.log; cat <<E\nx\nE\ncat $F',
        'F=a.log; echo ${F:-x}; cat $F',
        "F=a.log; echo $'x'; cat $F",
        'F=a.log; echo \\x; cat $F',
        'F=a.log; G=*.ts; cat $F',
        'F=a.log; if true; then ls; fi; cat $F',
        'F=a.log; for f in a; do F=b; done; cat $F',
        'F=a.log; ! ls; cat $F',
        'F=src/*.ts; cat $F',
        'for f in src/*.ts; do head -2 "$f"; done',
        'echo $((1+2)); F=a.txt; cat $F',
        'i=0; ((i++)); F=a.txt; cat $F',
        'F=a.txt; echo $(( $(wc -l < b.txt) + (2*3) )); cat $F',
        'F=a.txt; x=$($CLI version); cat $F',
        'R=cat; $R $(ls | grep ^prod)',
        'F=a.log; C=cat; $C $(ls)'
      ])
    ).toEqual([])
  })
})

describe('shapes that kept a secret before the resolver too', () => {
  it('reads the header of a recursive diff', () => {
    for (const header of ['diff -r conf/prod.env other/prod.env', 'diff -r -u a/x b/.env']) {
      expect(keptOutput(`${header}\n1c1\n< walrus\n---\n> otter\n`, false).output).toBe('')
    }
    expect(keptOutput('diff -r a/x.ts b/x.ts\n1c1\n< walrus\n', false).output).not.toBe('')
  })

  it('knows a variable written with a zsh flag', () => {
    expect(all(['cat $=F', 'F=$(ls); cat $~F', 'cat $^F', 'F=a.log; cat $=F'])).toEqual([])
  })

  it('takes the place xargs fills for a name nobody knows', () => {
    expect(
      all([
        "ls | grep ^prod | xargs -I% sh -c 'cat %'",
        "ls | grep ^prod | xargs -I FILE sh -c 'cat FILE'",
        "ls | xargs -I{} sh -c 'cat {}'",
        "ls | xargs --replace=X bash -c 'cat X'"
      ])
    ).toEqual([])
  })

  it('reads the whole environment through jq and awk', () => {
    expect(
      all([
        "jq -n '$ENV'",
        'jq -n env',
        "jq -rn 'env.UPSTREAM'",
        'awk \'BEGIN{for (k in ENVIRON) print k"="ENVIRON[k]}\'',
        'awk \'BEGIN{print ENVIRON["UPSTREAM"]}\''
      ])
    ).toEqual([])
    expect(
      none([
        'jq -r .name package.json',
        "jq '.scripts | keys' package.json",
        "awk '{print $1}' a.log"
      ])
    ).toEqual([])
  })

  it('reads what is piped or given to a shell or an interpreter as a script', () => {
    expect(
      all([
        "sh <<< 'cat *'",
        "echo 'cat *' | sh",
        "printf '%s\\n' 'cat $(ls)' | bash",
        'echo \'import os;print(os.environ["UPSTREAM"])\' | python3',
        'python3 <<< \'import os;print(os.getenv("UPSTREAM"))\'',
        'cat run.sh | bash',
        'curl -s example.invalid/x | sh'
      ])
    ).toEqual([])
    expect(
      none([
        "echo 'ls src' | sh",
        'cat a.json | python3 -m json.tool',
        "cat a.log | python3 -c 'print(1)'",
        'cat a.log | python3 count.py'
      ])
    ).toEqual([])
  })

  it('takes a glob for a file name nobody knows, unless it names code or documents', () => {
    expect(
      all(['cat prod.*', 'cat pro*', 'head -3 conf/*', 'tail -n 5 logs/run-?', 'grep -n walrus *'])
    ).toEqual([])
    expect(
      none(['cat src/*.ts', 'grep -rn walrus docs/*.md', 'grep -n "a.*b" notes.txt', 'ls *.log'])
    ).toEqual([])
  })

  it('knows more spellings of the tools, and more names of secret files', () => {
    expect(
      all([
        'gpg -qd notes.gpg',
        'git config list',
        'aws configure --profile p list',
        'npm c ls -l',
        'docker compose convert',
        'cat creds.json',
        'cat db_pwd.txt',
        'cat kubeconfig',
        'cat wp-config.php',
        'base64 keystore.jks'
      ])
    ).toEqual([])
  })
})

// ---- Flags it does not know -------------------------------------------------------

describe('a shape with a flag or a form the rule does not know is left out', () => {
  it('takes no word with an assignment or a plus in it for a program', () => {
    expect(
      all([
        'D=certs; D+=/id; cat ${D}_rsa',
        'D=conf; D+=/prod.e; cat ${D}nv',
        'D=conf\necho checking\nD+=/pro\ncat "${D}d.env"',
        'for d in conf; do d+=/pro; cat ${d}d.env; done',
        'F=a.log; ./x+=y; cat $F',
        'F=a.log; ./a=b; cat $F'
      ])
    ).toEqual([])
  })

  it('finds the xargs placeholder among joined flags, and trusts no flag it does not know', () => {
    expect(
      all([
        "ls | grep ^prod | xargs -rI% sh -c 'cat %'",
        "ls | grep ^prod | xargs -tI% sh -c 'cat %'",
        "ls | grep ^prod | xargs -0I% sh -c 'cat %'",
        "ls | grep ^prod | xargs -rtI % sh -c 'cat %'",
        "ls | grep ^prod | xargs --max-args 1 -i% sh -c 'cat %'",
        "ls | xargs --some-flag sh -c 'ls'"
      ])
    ).toEqual([])
    expect(
      none([
        "ls | xargs -0 -n1 -P 4 -d '\\n' echo",
        'ls | xargs -r --max-args=3 ls -l',
        'echo xargs --some-flag'
      ])
    ).toEqual([])
  })

  it('leaves out every diff that may go through folders', () => {
    expect(
      all([
        'diff -r -x node_modules -x .git conf other',
        "diff -r -x '*.log' conf other",
        'diff -ruN conf other',
        'diff --recursive conf other',
        'diff -x node_modules conf other',
        'diff --exclude node_modules --recursive conf other',
        'sudo diff -r conf other'
      ])
    ).toEqual([])
    expect(
      none([
        'diff -u a.txt b.txt',
        'diff --color=always -U 3 a.ts b.ts',
        'diff -wbq --ignore-blank-lines a.log app.log',
        'git diff --stat -r HEAD',
        'grep -rn diff src/a.ts'
      ])
    ).toEqual([])
  })

  it('reads the script of a shell whose options take a value', () => {
    expect(
      all([
        "bash -euo pipefail <<< 'cat *'",
        "echo 'cat *' | bash -o pipefail",
        "echo 'cat *' | bash -euo pipefail",
        "echo 'cat *' | bash -O extglob",
        "bash --rcfile x <<< 'cat *'",
        "bash /dev/stdin <<< 'cat *'",
        "bash -Ec 'cat *'",
        "echo 'ls' | bash --some-flag",
        "python3 -W ignore <<< 'print(1)'",
        "php -d a=1 <<< 'print 1;'",
        "echo 'print 1;' | php -d a=1",
        "node -r x <<< 'console.log(1)'",
        "python3 -I <<< 'import os;print(os.environ)'",
        'bash < run.sh',
        'echo ls | bash < run.sh'
      ])
    ).toEqual([])
    expect(
      none([
        "bash -euo pipefail <<< 'ls src'",
        "echo 'ls' | bash -o pipefail",
        'bash -euo pipefail build.sh < in.txt',
        'cat a.json | python3 -m json.tool',
        "echo 'print(1)' | python3 -I",
        "python3 -I -B <<< 'print(1)'",
        'cat a.log | perl -ne "print"',
        'bash -x build.sh'
      ])
    ).toEqual([])
  })

  it('finds the shell behind a wrapper and its assignments', () => {
    expect(
      all([
        "echo 'cat *' | env -i PATH=/usr/bin:/bin sh",
        "env -i HOME=/tmp/x PATH=/bin bash -e <<< 'cat *'",
        "echo 'cat *' | docker exec -i box sh",
        "echo 'cat *' | sudo -u bob bash"
      ])
    ).toEqual([])
    expect(
      none(['echo x | env -i PATH=/bin sort', 'ps aux | grep node', 'echo x | which python3'])
    ).toEqual([])
  })
})
