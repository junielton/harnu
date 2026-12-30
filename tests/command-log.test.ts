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
  excerptOutput,
  maskedCommand,
  withholdsOutput,
  COMMAND_MAX_CHARS,
  OUTPUT_MAX_BYTES,
  type CommandRecord
} from '../src/main/mcp/command-log'
import { WIRED_TOOLS, type ToolHandlerCtx } from '../src/main/mcp/tool-handlers'
import { digestRefusal, sessionDigestsStamp, setSessionDigests } from '../src/main/session-digests'
import { useFakeHome } from './helpers/fake-home'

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
      ...ran('toolu_main', `export ${assignment} && npm test`, `walrus ${TOKEN}`, 1),
      call('toolu_late', 'npm run slow', 2)
    ])
    await subagent(s, 'agent-a1', ran('toolu_sub', 'ls narwhal', 'narwhal', 3))
    await subagent(s, 'workflows/wf_1/agent-b2', ran('toolu_wf', 'ls ibex', 'ibex', 3))
    await index.refresh(repo)
    expect((await records()).map((r) => r.toolUseId)).toEqual([
      'toolu_main',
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
      'toolu_sub',
      'toolu_wf'
    ])
    expect(all.map((r) => r.sessionId)).toEqual(all.map(() => s.sessionId))
    expect(all.map((r) => r.sessionId)).not.toContain(fork.sessionId)
    const main = all.find((r) => r.toolUseId === 'toolu_main')!
    expect(main).toMatchObject({ folder: repo, at: at(1), failed: false, cut: false })
    expect(main.command).toContain('npm test')
    expect(main.output).toContain('walrus')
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
    const started = performance.now()
    const { output, cut } = excerptOutput(text)
    expect(performance.now() - started).toBeLessThan(500)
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
  `echo '$API_KEY'`,
  'kubectl get pods',
  `node -e 'console.log(process.env.HOME)'`,
  'grep -rn "process.env" src',
  'export FOO=1',
  'set -euo pipefail; npm run build',
  'env FOO=bar BAZ=1 node script.js',
  'docker exec web npm test',
  'cat package.json',
  `sed -n '5,$p' src/index.ts`,
  `awk '{print $1}' list.txt`,
  'for f in a b; do echo "$f"; done',
  'curl -s -H "Authorization: Bearer $TOKEN" https://api.example.test/x',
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

  it('reads a hostile command in no time', () => {
    for (const piece of ['gcloud ', 'kubectl ', 'gh auth status ', 'ssm get-parameter ']) {
      const started = performance.now()
      withholdsOutput(piece.repeat(30_000))
      expect(performance.now() - started, piece).toBeLessThan(500)
    }
    const started = performance.now()
    expect(withholdsOutput(`cat ${'*?'.repeat(40)}x`)).toBe(true)
    expect(performance.now() - started).toBeLessThan(500)
    for (const c of [
      'gh auth status -t',
      'gcloud auth print-access-token',
      'kubectl create token x'
    ]) {
      expect(withholdsOutput(c), c).toBe(true)
    }
    expect(withholdsOutput('gh auth status')).toBe(false)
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
