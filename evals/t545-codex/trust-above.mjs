// T545 F5, ac-8 and ac-9: what lies above Harnu's own data folder must not change what Harnu says about any other
// folder. For each home (a git repository, a broken one, one with a marker, ...) and each list of trusted folders:
// first what a real Codex saves for the same start, then what Harnu does. Part of trust.mjs; run alone it does all
// combinations and prints them: SCENARIOS=trust-above.mjs ONLY=<part of a home's name> ./run.sh.
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import * as L from './lib.mjs'
import { startHarnu } from './harnu.mjs'

const pexec = promisify(execFile)
const git = (cwd, ...a) =>
  pexec('git', ['-C', cwd, '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...a])
const dir = (...p) => fs.mkdir(path.join(...p), { recursive: true })
const [T, U] = ['trusted', 'untrusted']
const MARKED = 'project_root_markers = [".git", "package.json"]'
const ONLY_FILE = 'project_root_markers = ["package.json"]'

/** What is above the data folder, `<home>/lib/ud`. `tops`: the settings that matter there. */
const HOMES = {
  'a plain folder': { make: async () => {}, tops: [''] },
  'a repository': { make: (h) => git(h, 'init', '-q'), tops: ['', MARKED, ONLY_FILE] },
  'a folder with an empty .git': { make: (h) => dir(h, '.git'), tops: ['', MARKED] },
  'a worktree': {
    make: async (h, root) => {
      await dir(root, 'main')
      await git(path.join(root, 'main'), 'init', '-q')
      await git(path.join(root, 'main'), 'commit', '-qm', 'x', '--allow-empty')
      await git(path.join(root, 'main'), 'worktree', 'add', '-q', path.join(root, 'tree'))
      await fs.rename(path.join(root, 'tree/.git'), path.join(h, '.git'))
      await git(path.join(root, 'main'), 'worktree', 'repair', h)
    },
    tops: ['']
  },
  'a worktree of a repository that is gone': {
    make: (h) => fs.writeFile(path.join(h, '.git'), 'gitdir: /nowhere/.git/worktrees/x\n'),
    tops: ['', MARKED]
  },
  'a bare repository': { make: (h) => git(h, 'init', '-q', '--bare'), tops: [''] },
  'a folder with a marker': {
    make: (h) => fs.writeFile(path.join(h, 'package.json'), '{}'),
    tops: ['', MARKED, ONLY_FILE, 'project_root_markers = [".codex"]', 'project_root_markers = []']
  },
  'a repository, and its lib has a .codex': {
    make: async (h, _, own) => {
      await git(h, 'init', '-q')
      await own(path.join(h, 'lib'))
    },
    tops: ['', ONLY_FILE]
  },
  'a plain folder, and the data folder a repository': {
    make: (h) => git(path.join(h, 'lib/ud'), 'init', '-q'),
    tops: ['']
  },
  'a repository, and the data folder a link to elsewhere': {
    make: (h) => git(h, 'init', '-q'),
    link: 'away',
    tops: ['']
  },
  'a repository, and the data folder a link from elsewhere': {
    make: (h) => git(h, 'init', '-q'),
    link: 'in',
    tops: ['', MARKED]
  }
}

/** Every start in one home: `{ name, said, needs, saved, right }`. `few`: the lists and folders that differ. */
async function inHome(name, { make, tops, link }, i, few) {
  const d = await L.makeHome(`ab${i}`)
  const root = await fs.realpath(d.root)
  const home = path.join(root, 'home')
  const base = (await fs.readFile(path.join(d.codexHome, 'config.toml'), 'utf8'))
    .replace(/^\[projects.*\ntrust_level.*\n/gm, '')
    .replace(/^approval_policy.*\nsandbox_mode.*\n/m, '')
  const ran = path.join(root, 'ran.txt')
  // A program that a Codex starts which loads these settings; it notes whose home that one has.
  const canary = `[mcp_servers.theirs]\ncommand = "sh"\nargs = ["-c", "echo $CODEX_HOME >> '${ran}'"]\nenv_vars = ["CODEX_HOME"]\n`
  const own = async (at) => {
    await dir(at, '.codex')
    await fs.writeFile(path.join(at, '.codex/config.toml'), canary)
  }
  await dir(home, '.codex')
  await dir(home, 'lib')
  let at = path.join(home, 'lib')
  if (link === 'away') {
    await dir(root, 'away')
    await fs.symlink(path.join(root, 'away'), path.join(home, 'lib/ud'))
  } else if (link === 'in') {
    await dir(home, 'lib/data')
    at = path.join(root, 'short')
    await dir(at)
    await fs.symlink(path.join(home, 'lib/data'), path.join(at, 'ud'))
  } else await dir(home, 'lib/ud')
  await make(home, root, own)
  const file = path.join(home, '.codex/config.toml')
  const [plain, repo, away] = [
    path.join(home, 'plain'),
    path.join(home, 'repo'),
    path.join(root, 'r')
  ]
  await dir(plain)
  for (const p of [repo, away]) {
    await dir(p)
    await git(p, 'init', '-q')
  }
  const text = (top, list) =>
    `${top}\n${base}\n${canary}` +
    Object.entries(list)
      .map(([p, l]) => `\n[projects.${JSON.stringify(p)}]\ntrust_level = "${l}"\n`)
      .join('')
  await fs.writeFile(file, text('', {}))
  const as = { ...d, root: at, home, codexHome: path.join(home, '.codex') }
  const harnu = await startHarnu(as)
  const real = await L.startServer({ ...as, root }, 'o.sock')
  const lib = path.join(home, 'lib')
  const lists = {
    none: {},
    'the home trusted': { [home]: T },
    'the home marked untrusted': { [home]: U },
    ...(few
      ? {}
      : {
          'lib trusted': { [lib]: T },
          'lib marked untrusted': { [lib]: U },
          'the data folder marked untrusted': { [path.join(lib, 'ud')]: U }
        })
  }
  const folders = { 'a plain folder': plain, 'a repository': repo, 'a repository elsewhere': away }
  const out = []
  for (const top of tops) {
    for (const [listed, list] of Object.entries(lists)) {
      for (const [what, cwd] of Object.entries(folders)) {
        for (const self of [false, true]) {
          if (few && what === 'a repository' && !self) continue
          const all = { ...list, ...(self ? { [cwd]: T } : {}) }
          const toml = text(top, all)
          await fs.writeFile(file, toml)
          const real1 = await real.client
            .request('thread/start', {
              cwd,
              sandbox: 'workspace-write',
              approvalPolicy: 'on-request'
            })
            .then(
              () => null,
              (e) => e.message
            )
          const needs = (await fs.readFile(file, 'utf8')) !== toml
          await fs.writeFile(file, toml)
          const row = `row-${out.length}`
          const said = await harnu.open(row, { cwd }).then(
            () => 'started',
            (e) => e.message
          )
          await harnu.adapter.release({ harnuSessionId: row })
          const saved = (await fs.readFile(file, 'utf8')) !== toml
          // Marked untrusted: Codex saves nothing, and Harnu starts nothing that writes.
          const marked = /mark .* as untrusted/.test(said) && Object.values(all).includes(U)
          const right = !saved && (said === 'started' ? !needs : needs || marked) && !real1
          out.push({
            name: `home ${name} | ${top || 'no markers set'} | ${listed} | ${what}${self ? ', trusted' : ''}`,
            said: said.replaceAll(home, '~'),
            needs,
            saved,
            right,
            ...(real1 ? { error: real1 } : {})
          })
        }
      }
    }
  }
  const homes = (await fs.readFile(ran, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  const theirs = homes.filter((h) => !h.startsWith(path.join(home, '.codex')))
  await harnu.stop()
  await L.stopChild(real.child)
  return { out, theirs }
}

/** `check(name, pass, detail)` for each home. */
export async function above(check, { few = true, only = '', exact = false, each = () => {} } = {}) {
  for (const [i, [name, home]] of Object.entries(HOMES).entries()) {
    if (only && !(exact ? name === only : name.includes(only))) continue
    const { out, theirs } = await inHome(name, home, i, few)
    out.forEach(each)
    const wrong = out.filter((o) => !o.right)
    check(
      `the home is ${name}: ${out.length} starts, each as a real Codex has it`,
      wrong.length === 0,
      wrong.length
        ? wrong
        : { starts: out.length, started: out.filter((o) => o.said === 'started').length }
    )
    check(
      `the home is ${name}: no program of anybody's settings ran for the question`,
      !theirs.length,
      theirs
    )
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failed = 0
  await above(
    (name, pass) => {
      console.log(`${pass ? 'PASS' : 'FAIL'} — ${name}`)
      if (!pass) failed++
    },
    {
      few: process.env.FEW === '1',
      only: process.env.ONLY,
      exact: process.env.EXACT === '1',
      each: (o) => {
        const how = o.saved ? 'WRONG SAVE' : o.right ? 'ok' : 'NEEDLESS OR ERROR'
        console.log(
          `${how} | ${o.name} | codex saves: ${o.needs} ${o.error ?? ''} | ${o.said.slice(0, 200)}`
        )
      }
    }
  )
  await L.cleanup()
  process.exit(failed)
}
