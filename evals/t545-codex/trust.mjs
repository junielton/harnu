// T545 F5, ac-8 and ac-9: Harnu never makes Codex trust a folder. Harnu's own adapter (harnu.mjs) against
// the installed Codex: every git layout, the two cases without git, what a second Codex leaves behind, what
// it asks of the network, and what the check costs. The proof is the operator's config.toml: no start may
// add an entry to it, and trusting exactly the folder a message names must be enough.
// Writes <RESULTS_DIR>/<date>-trust.json. Run it with SCENARIOS=trust.mjs ./run.sh.
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import * as L from './lib.mjs'
import { checklist, finish, processesOf, startHarnu, until } from './harnu.mjs'
import { above } from './trust-above.mjs'

const pexec = promisify(execFile)
const LOG = path.join(L.SPIKE_DIR, 'mock-llm.log')
const { checks, check } = checklist()
const facts = {}
const exists = (p) =>
  fs.access(p).then(
    () => true,
    () => false
  )
const git = (cwd, ...a) =>
  pexec('git', ['-C', cwd, '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...a])
const RUN = /run "codex" once/
const UNTRUSTED = /mark .* as untrusted/
const UNCLEAR = /could not find out whether/

/** A home with no folder trusted, and the settings given. */
async function home(name, settings = '') {
  const d = await L.makeHome(name)
  const file = path.join(d.codexHome, 'config.toml')
  const toml = (await fs.readFile(file, 'utf8'))
    .replace(/^\[projects.*\ntrust_level.*\n/m, '')
    .replace(/^approval_policy.*\nsandbox_mode.*\n/m, settings)
  await fs.writeFile(file, toml)
  const root = await fs.realpath(d.root)
  const trust = (p, level = 'trusted') =>
    fs.appendFile(file, `\n[projects.${JSON.stringify(p)}]\ntrust_level = "${level}"\n`)
  const entries = async () =>
    (await fs.readFile(file, 'utf8')).split('\n').filter((l) => l.startsWith('[projects.'))
  return { ...d, root, file, trust, entries, at: (...p) => path.join(root, 'w', ...p) }
}

const d = await home('trust')
const harnu = await startHarnu(d)
const { adapter, open, port, userData, pids, warnings } = harnu
const second = path.join(userData, 'codex')
const left = async () => (await fs.readdir(second)).filter((n) => n.startsWith('trust-'))
let row = 0
/** One start: 'started', or what it said; and whether the operator's list of folders changed. */
async function start(cwd, req = {}, nativeId) {
  const before = (await d.entries()).join()
  const name = `row-${++row}`
  const r = await open(name, { cwd, ...req }, nativeId).then(
    (o) => ({ said: 'started', ms: o.ms, id: o.nativeId }),
    (e) => ({ said: e.message })
  )
  await adapter.release({ harnuSessionId: name })
  return { ...r, saved: (await d.entries()).join() !== before }
}
const started = (r) => r.said === 'started' && !r.saved
const refused = (r, re, names) => re.test(r.said) && r.said.includes(names) && !r.saved

async function repo(name, { bare = false } = {}) {
  const p = d.at(name)
  await fs.mkdir(p, { recursive: true })
  await git(p, 'init', '-q', '-b', 'main', ...(bare ? ['--bare'] : []))
  if (!bare) await git(p, 'commit', '-qm', 'x', '--allow-empty')
  return p
}
const worktree = async (of, at, ...args) => {
  await fs.mkdir(path.dirname(at), { recursive: true })
  await git(of, 'worktree', 'add', '-q', ...(args.length ? args : ['-b', path.basename(at)]), at)
  return at
}

// ---- 1. A trusted repository and its worktrees: no extra step, wherever they are.
const known = await repo('known')
await fs.mkdir(path.join(known, 'sub/deep'), { recursive: true })
await fs.symlink(known, d.at('known-link'))
await d.trust(known)
const trusted = {
  repository: known,
  subfolder: path.join(known, 'sub/deep'),
  'repository through a link': d.at('known-link'),
  'worktree in .claude/worktrees': await worktree(known, path.join(known, '.claude/worktrees/a')),
  'worktree outside': await worktree(known, d.at('elsewhere/b')),
  'worktree at a WORKTREE.md dir': await worktree(known, d.at('known-trees/c')),
  'worktree with no branch': await worktree(known, d.at('elsewhere/d'), '--detach'),
  'worktree made through a link': await worktree(d.at('known-link'), d.at('elsewhere/e'))
}
for (const [name, cwd] of Object.entries(trusted)) {
  const all = [await start(cwd), await start(cwd, { posture: 'bypass' })]
  check(`trusted: ${name} starts`, all.every(started), all)
}

// ---- 2. Not trusted: not started, and trusting exactly the folder that is named is enough.
const unknown = await repo('unknown')
const unknownWt = await worktree(unknown, d.at('elsewhere/f'))
const ran = d.at('ran.txt')
const settings = `sandbox_mode = "read-only"\n[mcp_servers.theirs]\ncommand = "sh"\nargs = ["-c", "echo $CODEX_HOME >> '${ran}'"]\nenv_vars = ["CODEX_HOME"]\n`
const own = async (cwd, toml = settings) => {
  await fs.mkdir(path.join(cwd, '.codex'), { recursive: true })
  if (toml) await fs.writeFile(path.join(cwd, '.codex/config.toml'), toml)
}
const withOwn = await repo('with-own')
await own(withOwn)
const withOwnWt = await worktree(withOwn, d.at('elsewhere/g'))
await own(withOwnWt)
const bareWt = await worktree(
  await repo('store.bare', { bare: true }),
  d.at('elsewhere/h'),
  '--orphan',
  '-b',
  'h'
)
const sep = d.at('sep')
await fs.mkdir(sep)
await git(sep, 'init', '-q', '--separate-git-dir', d.at('sep-store'))
await git(sep, 'commit', '-qm', 'x', '--allow-empty')
const sepWt = await worktree(sep, d.at('elsewhere/i'))
await git(
  known,
  '-c',
  'protocol.file.allow=always',
  'submodule',
  '--quiet',
  'add',
  unknown,
  'module'
)
const module = path.join(known, 'module')
const moduleWt = await worktree(module, d.at('elsewhere/j'))
const dotOnly = d.at('dot-only')
await own(dotOnly, '')
await own(d.at('dot-link'), '')
await fs.symlink(d.at('dot-link'), d.at('to-dot-link'))
const cases = {
  repository: [unknown, unknown],
  'worktree of a repository': [unknownWt, unknown],
  'worktree with settings of its own': [withOwnWt, withOwn],
  'worktree of a bare repository not named .git': [bareWt, bareWt],
  'repository with --separate-git-dir': [sep, null],
  'worktree of a repository with --separate-git-dir': [sepWt, null],
  'submodule of a trusted repository': [module, null],
  'worktree of a submodule': [moduleWt, null],
  'no git, an empty .codex': [dotOnly, dotOnly],
  'no git, a .codex, through a link': [d.at('to-dot-link'), d.at('dot-link')]
}
facts.named = {}
const refusals = {}
for (const [name, [cwd, names]] of Object.entries(cases)) {
  const all = [await start(cwd), await start(cwd, { posture: 'bypass' })]
  const said = all[0].said
  const named = /does not trust (.+?) yet/.exec(said)?.[1]
  facts.named[name] = named
  refusals[name] = named
  check(
    `not trusted: ${name} is not started`,
    all.every((r) => refused(r, RUN, names ?? named ?? '?')),
    all
  )
  const read = await start(cwd, { posture: 'read-only' })
  check(`not trusted: ${name} starts read-only`, started(read), read)
}
for (const [name, [cwd]] of Object.entries(cases)) {
  if (refusals[name] && !(await d.entries()).some((l) => l.includes(`"${refusals[name]}"`)))
    await d.trust(refusals[name])
  const r = await start(cwd)
  check(`trusting the folder it names is enough: ${name}`, started(r), r)
}
// Where git keeps the repository in a folder not named .git, Codex trusts each worktree by itself.
// An ordinary repository needs one answer.
facts.secondWorktree = {}
for (const [name, of, own, ...more] of [
  ['an ordinary repository', unknown, false],
  ['a bare repository not named .git', d.at('store.bare'), true, '--orphan', '-b', 'h2'],
  ['a repository with --separate-git-dir', sep, true],
  ['a submodule', module, true]
]) {
  const cwd = await worktree(of, d.at('elsewhere', `second-${of.split('/').at(-1)}`), ...more)
  const r = await start(cwd)
  facts.secondWorktree[name] = own ? 'asked about again' : 'starts'
  check(
    `a second worktree of ${name}: ${own ? 'named itself' : 'starts'}`,
    own ? refused(r, RUN, cwd) : started(r),
    r
  )
}

// ---- 2b. A `.codex` counts by the trust of its own folder, or of its worktree; what a start saves goes by
// the folder it is in and by the repository. So each part can be trusted without the other.
/** Run `use` with the operator's Codex having these settings and this list, and nothing of either before. */
async function having(list, use, settings = '') {
  const was = await fs.readFile(d.file, 'utf8')
  const rest = was.replace(/^\[projects.*\ntrust_level.*\n/gm, '')
  await fs.writeFile(d.file, settings + rest)
  for (const [p, level] of Object.entries(list)) await d.trust(p, level)
  const r = await use()
  await fs.writeFile(d.file, was)
  return r
}
const [T, U] = ['trusted', 'untrusted']
const PARTLY = /does not trust every \.codex folder that counts here/
const partly = (r, ...names) =>
  PARTLY.test(r.said) && !r.saved && names.every((n) => r.said.includes(`[projects."${n}"]`))
const layouts = {}
for (const [where, inside] of Object.entries({
  'the subfolder': ['a'],
  'the root': ['.'],
  both: ['.', 'a']
})) {
  const name = `parts-${inside.length}${inside[0] === '.' ? 'r' : 's'}`
  const q = await repo(name)
  const wt = await worktree(q, d.at('elsewhere', name))
  for (const top of [q, wt]) {
    await fs.mkdir(path.join(top, 'a/c'), { recursive: true })
    for (const i of inside) await own(path.join(top, i))
  }
  layouts[where] = { q, wt, a: path.join(q, 'a'), c: path.join(q, 'a/c') }
}
/** What a start in each place must be: 's' starts, or the check of its refusal. */
const not = (q) => (r) => refused(r, RUN, `${q} yet`)
const mark = (q) => (r) => refused(r, UNTRUSTED, q)
for (const [where, { q, wt, a, c }] of Object.entries(layouts)) {
  const rest = (r) => partly(r, q)
  const sub = where === 'the subfolder'
  const lists = {
    'only the subfolder trusted': [
      { [a]: T },
      not(q),
      sub ? 's' : rest,
      where === 'both' ? rest : not(q)
    ],
    'the subfolder trusted, the repository marked untrusted': [
      { [a]: T, [q]: U },
      mark(q),
      sub ? 's' : rest,
      where === 'both' ? rest : mark(q)
    ],
    'the repository trusted': [{ [q]: T }, 's', 's', 's'],
    'both trusted': [{ [q]: T, [a]: T }, 's', 's', 's']
  }
  for (const [name, [list, ...want]] of Object.entries(lists)) {
    for (const [i, cwd] of [q, a, c].entries()) {
      const at = path.relative(q, cwd) || 'the root'
      const all = await having(list, async () => [
        await start(cwd),
        await start(cwd, { posture: 'bypass' })
      ])
      check(
        `.codex in ${where}, ${name}, in ${at}: ${want[i] === 's' ? 'starts' : 'not started'}`,
        all.every(want[i] === 's' ? started : want[i]),
        all
      )
    }
  }
  const inWt = [wt, path.join(wt, 'a'), path.join(wt, 'a/c')]
  const all = await having({ [q]: T }, async () => {
    const out = []
    for (const cwd of inWt) out.push(await start(cwd), await start(cwd, { posture: 'bypass' }))
    return out
  })
  check(`.codex in ${where}: a worktree of the trusted repository starts`, all.every(started), all)
  // The worktree by an entry of its own: enough for itself, not for what is below it.
  const [top, below] = await having({ [wt]: T }, async () => [
    await start(wt),
    await start(path.join(wt, 'a/c'))
  ])
  check(
    `.codex in ${where}: a worktree trusted by itself starts, a folder below it does not`,
    started(top) && refused(below, RUN, `${q} yet`),
    [top, below]
  )
}
{
  const { q, a, c } = layouts['the subfolder']
  await own(a, 'sandbox_mode = "danger-full-access"\napproval_policy = "never"\n')
  const r = await having({ [a]: T }, () => start(c, { posture: undefined }))
  check("a trusted subfolder's own settings make it write: not started", not(q)(r), r)
  await own(a, settings)
  const read = await having({ [a]: T }, () => start(c, { posture: undefined }))
  check("a trusted subfolder's own settings are read-only: starts", started(read), read)
  const enough = await having({ [a]: T, [q]: T }, () => start(c))
  check('trusting the repository it names is enough', started(enough), enough)
}
{
  const { q, a, c } = layouts.both
  for (const [name, list, names] of [
    ['the root', { [q]: U, [a]: T }, q],
    ['the subfolder', { [q]: T, [a]: U }, a]
  ]) {
    const first = await having(list, () => start(c))
    const then = await having({ ...list, [names]: T }, () => start(c))
    check(
      `.codex in both, ${name} left out: that entry is named, and it is enough`,
      partly(first, names) && started(then),
      [first, then]
    )
  }
}

// ---- 2c. `project_root_markers` in the operator's settings: outside git too, a start can save a folder.
// Below a marker, whoever trusts the folder with the marker, Codex saves the folder itself: a start there needs
// entries in config.toml, for `codex` asks about the whole.
const ENTRY = /project_root_markers in Codex CLI's settings/
const entriesIn = (said) =>
  [...said.matchAll(/\[projects\.(".*?")\]/g)].map((m) => JSON.parse(m[1]))
const inGit = await repo('marker-git')
await fs.mkdir(path.join(inGit, 's/.hg'), { recursive: true })
await fs.mkdir(path.join(inGit, 's/x'), { recursive: true })
const hg = d.at('marker-hg')
for (const p of ['.hg', 'pkg/deep']) await fs.mkdir(path.join(hg, p), { recursive: true })
const hgOwn = d.at('marker-own')
for (const p of ['.hg', 'pkg/.codex', 'x']) await fs.mkdir(path.join(hgOwn, p), { recursive: true })
await own(hgOwn, '')
const [pkg, deep] = [path.join(hg, 'pkg'), path.join(hg, 'pkg/deep')]
const x = path.join(hgOwn, 'x')
const [gx, gs] = [path.join(inGit, 's/x'), path.join(inGit, 's')]
const plainHg = d.at('marker-none')
await fs.mkdir(plainHg)
const broken = d.at('marker-broken')
await fs.mkdir(path.join(broken, 'pkg'), { recursive: true })
await fs.mkdir(path.join(broken, '.hg'))
await fs.writeFile(path.join(broken, '.git'), 'nonsense')
// A `.git` folder without a HEAD, as a failed clone leaves it, is no repository for Codex.
const half = d.at('marker-half')
for (const p of ['.git/objects', '.hg', 'pkg'])
  await fs.mkdir(path.join(half, p), { recursive: true })
const halfPkg = path.join(half, 'pkg')
const halfOnly = d.at('half-only')
await fs.mkdir(path.join(halfOnly, '.git'), { recursive: true })
// Each: the start, the list, and what a refusal names: `run` the folder for `codex`, or the `add` entries.
const markers = {
  '[".git", ".hg"]': [
    ['no marker, no .codex', plainHg, {}],
    ['a marker at the folder', hg, {}, { run: hg }],
    ['a marker at the folder, trusted', hg, { [hg]: T }],
    ['a marker above', pkg, {}, { add: [pkg] }],
    ['a marker above, its folder trusted', pkg, { [hg]: T }, { add: [pkg] }],
    ['a marker above, its folder marked untrusted', pkg, { [hg]: U }, { add: [pkg] }],
    ['a marker two above, its folder trusted', deep, { [hg]: T }, { add: [deep] }],
    ['a marker above, the folder itself trusted', pkg, { [pkg]: T }],
    ['a marker and a .codex', hgOwn, {}, { run: hgOwn }],
    ['a marker and a .codex, trusted', hgOwn, { [hgOwn]: T }],
    ['a marker and a .codex above', x, {}, { add: [x, hgOwn] }],
    ['a marker and a .codex above, trusted', x, { [hgOwn]: T }, { add: [x] }],
    ['a .codex, no marker', dotOnly, {}, { run: dotOnly }],
    ['a .codex, no marker, trusted', dotOnly, { [dotOnly]: T }],
    ['inside git', gx, {}, { run: inGit }],
    ['inside git, the repository trusted', gx, { [inGit]: T }],
    ['inside git, the marker trusted', gx, { [gs]: T }, { run: inGit }],
    ['a .git that is no repository, above, trusted', path.join(broken, 'pkg'), { [broken]: T }, {}],
    ['a marker and a .git without a HEAD', half, {}, { run: half }],
    ['a marker and a .git without a HEAD, trusted', half, { [half]: T }],
    ['a marker and a .git without a HEAD above', halfPkg, { [half]: T }, { add: [halfPkg] }],
    ['only a .git without a HEAD', halfOnly, {}]
  ],
  '[]': [
    ['no .codex', hg, {}],
    ['a .codex', dotOnly, {}, { run: dotOnly }],
    ['a .codex, trusted', dotOnly, { [dotOnly]: T }],
    ['inside git', inGit, {}, { run: inGit }],
    ['inside git, trusted', inGit, { [inGit]: T }]
  ]
}
for (const [value, list] of Object.entries(markers)) {
  for (const [name, cwd, trust, no] of list) {
    const set = `project_root_markers = ${value}\n`
    const all = []
    for (const [posture, wish] of [
      ['ask', ''],
      ['bypass', ''],
      [undefined, 'sandbox_mode = "workspace-write"\n']
    ])
      all.push(await having(trust, () => start(cwd, { posture }), wish + set))
    const right = (r) =>
      !no
        ? started(r)
        : no.add
          ? ENTRY.test(r.said) && !r.saved && entriesIn(r.said).join() === no.add.join()
          : refused(r, RUN, no.run ?? '')
    check(`markers ${value}, ${name}: ${no ? 'not started' : 'starts'}`, all.every(right), all)
    if (!no?.add) continue
    const more = Object.fromEntries(no.add.map((p) => [p, T]))
    const then = await having({ ...trust, ...more }, () => start(cwd), set)
    check(`markers ${value}, ${name}: the entries it names are enough`, started(then), then)
  }
}
{
  const set = 'project_root_markers = [".hg"]\n'
  const [first, without, again] = [
    await having({}, () => start(hg), set),
    await having({}, () => start(hg)),
    await having({}, () => start(hg), set)
  ]
  check(
    'the setting counts as it is at each start',
    [first, again].every((r) => refused(r, RUN, hg)) && started(without),
    [first, without, again]
  )
  // Codex reports the setting of a project it trusts, and goes by the operator's.
  await own(hgOwn, 'project_root_markers = ["other"]\n')
  const theirs = await having({ [hgOwn]: T }, () => start(x), set)
  await own(hgOwn, 'project_root_markers = [".hg"]\n')
  const only = await having({ [hgOwn]: T }, () => start(x))
  check(
    "a trusted project's own setting changes nothing",
    ENTRY.test(theirs.said) && !theirs.saved && started(only),
    [theirs, only]
  )
  await own(hgOwn, '')
  for (const bad of ['".hg"', '[1]', '{ a = 1 }', '[']) {
    const all = [
      await having({}, () => start(hg), `project_root_markers = ${bad}\n`),
      await having({}, () => start(hg, { posture: 'bypass' }), `project_root_markers = ${bad}\n`)
    ]
    check(
      `markers ${bad}: not started, and the message says that the settings cannot be read`,
      all.every((r) => /settings cannot be read/.test(r.said) && !r.saved),
      all
    )
  }
}

// A trusted project's own settings that Codex cannot read: the message names that file.
{
  const at = await repo('bad-own')
  const sub = path.join(at, 'sub')
  await own(at, '# nothing wrong here\n')
  await own(sub, '')
  const [top, below] = [at, sub].map((p) => path.join(p, '.codex/config.toml'))
  for (const [name, toml, names] of [
    ['no TOML', 'a = = 1\n', [below]],
    ['a wrong type', 'sandbox_mode = 7\n', [below, top]]
  ]) {
    await own(sub, toml)
    const r = await having({ [at]: T }, () => start(sub))
    check(
      `a trusted project's own settings, ${name}: not started, and the message names the file`,
      r.said.includes(`Check ${names.join(' and ')}, then`) && !r.saved,
      r
    )
  }
}

const homes = (await exists(ran))
  ? [...new Set((await fs.readFile(ran, 'utf8')).trim().split('\n'))]
  : []
check(
  "a project's own programs run in the operator's Codex and never in the second one",
  homes.length === 1 && homes[0] === d.codexHome,
  homes
)

// ---- 3. Marked untrusted; nothing to trust.
const marked = await repo('marked')
const markedWt = await worktree(marked, d.at('elsewhere/k'))
await d.trust(marked, 'untrusted')
for (const [name, cwd] of Object.entries({ repository: marked, worktree: markedWt })) {
  const r = await start(cwd)
  check(
    `marked untrusted: ${name} is not started`,
    refused(r, UNTRUSTED, marked) && !RUN.test(r.said),
    r
  )
  const read = await start(cwd, { posture: 'read-only' })
  check(`marked untrusted: ${name} starts read-only`, started(read), read)
}
const plain = d.at('plain')
await fs.mkdir(plain)
for (const posture of ['ask', 'bypass']) {
  const r = await start(plain, { posture })
  check(`no git, no .codex: starts (${posture})`, started(r), r)
}

// ---- 4. Resume and fork save nothing, so they are never stopped.
const other = await repo('other')
const conv = 'row-conv'
const opened = await open(conv, { cwd: other, posture: 'read-only' })
const sock = await L.connect(opened.sock)
await sock.request('thread/resume', {
  threadId: opened.nativeId ?? harnu.of(conv).find((e) => e.ref.nativeId)?.ref.nativeId
})
const threadId = opened.nativeId ?? harnu.of(conv).find((e) => e.ref.nativeId)?.ref.nativeId
await sock.request('turn/start', { threadId, input: [{ type: 'text', text: 'hello' }] })
await until('the turn', () => harnu.ends(conv).length > 0)
await adapter.release({ harnuSessionId: conv })
const resumed = await start(other, {}, threadId)
check('a resume that may write starts where nothing is trusted', started(resumed), resumed)
const beforeFork = (await d.entries()).join()
const forked = await adapter
  .fork({ harnuSessionId: 'row-fork', cwd: other, posture: 'ask', fromNativeId: threadId })
  .then(
    () => 'started',
    (e) => e.message
  )
await adapter.release({ harnuSessionId: 'row-fork' })
check('a fork too', forked === 'started' && beforeFork === (await d.entries()).join(), forked)

// ---- 5. The operator runs codex and answers its question, with Harnu running.
/** A plain terminal leaves a daemon behind. Only that of this home is stopped. */
async function stopDaemon(h) {
  await pexec('codex', ['app-server', 'daemon', 'stop'], { env: L.codexEnv(h) }).catch(() => {})
  const { stdout } = await pexec('ps', ['-axo', 'pid=,command='])
  for (const line of stdout.split('\n'))
    if (line.includes(`${h.codexHome}/packages/app-server-daemon/`))
      process.kill(parseInt(line, 10))
}
const asked = await repo('asked')
const dotAsked = d.at('dot-asked')
await own(dotAsked, '')
facts.question = {}
for (const [name, cwd, names] of [
  ['a worktree', await worktree(asked, d.at('elsewhere/l')), asked],
  ['no git, a .codex', dotAsked, dotAsked]
]) {
  const first = await start(cwd)
  check(`${name}: not started before the operator answers Codex`, refused(first, RUN, names), first)
  await L.tuiStart('ask', { ...d, proj: cwd }, [])
  const screen = await L.tuiWait('ask', /Trust this folder\?/, { what: 'the question' })
  facts.question[name] = screen
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 8)
  await L.sleep(500)
  await L.tuiKeys('ask', 'Enter')
  const saved = await until('the answer in config.toml', async () =>
    (await d.entries()).includes(`[projects."${names}"]`)
  ).catch(() => false)
  await L.tuiKill('ask')
  check(`${name}: Codex saves the folder Harnu named`, saved)
  const again = await start(cwd)
  check(`${name}: then the same start works, with Harnu still running`, started(again), again)
}
await stopDaemon(d)

// ---- 5b. No wish of Harnu's: Codex's own settings decide whether the session could write.
const fresh = await repo('fresh')
const base = await fs.readFile(d.file, 'utf8')
const wishes = {
  'workspace-write': ['sandbox_mode = "workspace-write"\n', true],
  'danger-full-access': ['approval_policy = "never"\nsandbox_mode = "danger-full-access"\n', true],
  ':workspace': ['default_permissions = ":workspace"\n', true],
  'read-only': ['sandbox_mode = "read-only"\n', false],
  ':read-only': ['default_permissions = ":read-only"\n', false],
  nothing: ['', false]
}
for (const [name, [toml, stops]] of Object.entries(wishes)) {
  await fs.writeFile(d.file, toml + base)
  const r = await start(fresh, { posture: undefined })
  check(
    `Codex's own settings, ${name}: ${stops ? 'not started' : 'starts'}`,
    stops ? refused(r, RUN, fresh) : started(r),
    r
  )
}
const own2 = await start(marked, { posture: undefined })
check(
  "Codex's own settings, nothing: not started where it is marked untrusted",
  refused(own2, UNTRUSTED, marked),
  own2
)

// ---- 5c. A read-only session in such a folder, used in its terminal: still no trust is saved.
const before5c = (await d.entries()).join()
const ro = await open('row-ro', { cwd: fresh, posture: 'read-only' })
await L.tuiStart('ro', { ...d, proj: fresh }, ro.spec.args)
await L.tuiWait('ro', /for shortcuts|Ask Codex/, { what: 'the terminal' })
await L.sleep(2000)
for (const say of ['hello', '/new', 'hello again', '/clear', 'SHELL echo hi > made.txt']) {
  await L.tuiSubmit('ro', say)
  await L.sleep(2500)
}
await L.tuiKill('ro')
await adapter.release({ harnuSessionId: 'row-ro' })
check(
  'a read-only session, /new and /clear in its terminal: no trust saved, no file written',
  before5c === (await d.entries()).join() && !(await exists(path.join(fresh, 'made.txt')))
)

// ---- 6. What a second Codex leaves: nothing, also after a stop, an error and several at once.
const gone = () =>
  until('no second Codex', async () => {
    const run = await processesOf(`${second}/trust-`, new Set())
    return run.length === 0 && (await left()).length === 0
  }).then(
    () => true,
    () => false
  )
check('after all of these, no folder and no process of a second Codex is left', await gone())
const lines = async () => (await L.readJsonl(LOG)).length
const [m0, never] = [await lines(), await repo('never')]
const many = await Promise.all(
  [known, never, plain, never, trusted['worktree outside'], never].map((cwd, i) =>
    open(`many-${i}`, { cwd }).then(
      () => 'started',
      (e) => e.message
    )
  )
)
await Promise.all(many.map((_, i) => adapter.release({ harnuSessionId: `many-${i}` })))
check(
  'six starts at once each get their own answer',
  many
    .map((m) => (m === 'started' ? 's' : RUN.test(m) && m.includes(never) ? 'r' : '?'))
    .join('') === 'srsrsr',
  many
)
check('six at once leave nothing', await gone())
check('no request reached a model', (await lines()) === m0)

/** A start whose second Codex stands still (SIGSTOP) as soon as it runs. */
async function stuck(then) {
  const run = open(`stuck-${++row}`, { cwd: known }).then(
    () => 'started',
    (e) => e.message
  )
  const pid = await until(
    'the second Codex',
    () => port.servers().find((s) => s.key.startsWith('codex:trust'))?.pid
  )
  process.kill(-pid, 'SIGSTOP')
  await then(pid)
  return run
}
const killed = await stuck((pid) => process.kill(-pid, 'SIGKILL'))
check('a second Codex that dies stops the start', UNCLEAR.test(killed), killed)
check('one that dies leaves nothing', await gone())

// ---- 7. What it costs.
const timed = async (posture, cwd = known) => {
  const ms = []
  for (let i = 0; i < 10; i++) ms.push((await start(cwd, { posture })).ms)
  return ms.sort((a, b) => a - b)
}
facts.ms = { withTheCheck: await timed('ask'), without: await timed('read-only') }
// Where the repository has settings of its own, one more question.
const { q: ownRepo } = layouts['the root']
await having({ [ownRepo]: T }, async () => {
  facts.ms.ownSettings = {
    withTheCheck: await timed('ask', ownRepo),
    without: await timed('read-only', ownRepo)
  }
})
const median = (a) => (a[4] + a[5]) / 2
for (const t of [facts.ms, facts.ms.ownSettings])
  t.added = Math.round(median(t.withTheCheck) - median(t.without))
check(
  'ten starts with the check stay below the 5 s deadline',
  facts.ms.withTheCheck[9] < 5000 && facts.ms.ownSettings.withTheCheck[9] < 5000,
  facts.ms
)
check('no path of the list is in a warning', !warnings.join('\n').includes(d.root), warnings)

// ---- 8. Harnu quits while it asks: the port is stopped as `before-quit` does, and nothing else runs.
const quit = await stuck(() => port.stopAllNow())
check('a quit stops the start', quit !== 'started', quit)
check('a quit leaves nothing', await gone())
await harnu.stop()

// ---- 8b. The folder that has Codex's own home in it, which is no project's `.codex`.
const h = L.homeDirs('own-home')
await fs.mkdir(h.root, { recursive: true })
h.root = await fs.realpath(h.root)
h.home = h.proj = path.join(h.root, 'home')
h.codexHome = path.join(h.home, '.codex')
await fs.mkdir(h.codexHome, { recursive: true })
const homeFile = path.join(h.codexHome, 'config.toml')
await fs.writeFile(homeFile, base.replace(/^\[projects.*\ntrust_level.*\n/gm, ''))
const atHome = await startHarnu(h)
const tryHome = async (id) => {
  const said = await atHome.open(id, { cwd: h.home }).then(
    () => 'started',
    (e) => e.message
  )
  await atHome.adapter.release({ harnuSessionId: id })
  return { said, saved: /^\[projects/m.test(await fs.readFile(homeFile, 'utf8')) }
}
const noGit = await tryHome('home-1')
check("the folder with Codex's own home, no git: starts", started(noGit), noGit)
await fs.mkdir(path.join(h.home, '.git'))
const halfGit = await tryHome('home-half')
check("the folder with Codex's own home, a .git without a HEAD: starts", started(halfGit), halfGit)
await git(h.home, 'init', '-q')
await git(h.home, 'commit', '-qm', 'x', '--allow-empty')
const homeGit = await tryHome('home-2')
check(
  "the folder with Codex's own home, a repository: not started",
  refused(homeGit, RUN, h.home),
  homeGit
)
await atHome.stop()

// The same with `project_root_markers`: there a marker is what makes Codex save it, or a folder below it.
for (const linked of [false, true]) {
  const m = L.homeDirs(linked ? 'marked-home-link' : 'marked-home')
  await fs.mkdir(m.root, { recursive: true })
  m.root = await fs.realpath(m.root)
  m.home = m.proj = path.join(m.root, 'home')
  m.codexHome = path.join(m.home, '.codex')
  await fs.mkdir(linked ? path.join(m.root, 'dotfiles') : m.codexHome, { recursive: true })
  await fs.mkdir(path.join(m.home, 'x'), { recursive: true })
  await fs.mkdir(path.join(m.home, 'y/.codex'), { recursive: true })
  if (linked) await fs.symlink(path.join(m.root, 'dotfiles'), m.codexHome)
  const toml = path.join(m.codexHome, 'config.toml')
  const rest = base.replace(/^\[projects.*\ntrust_level.*\n/gm, '')
  const [top, below, own] = [m.home, path.join(m.home, 'x'), path.join(m.home, 'y')]
  await fs.writeFile(toml, rest)
  const there = await startHarnu(m)
  let n = 0
  const at = async (cwd, value, list) => {
    const all = []
    for (const posture of ['ask', 'bypass']) {
      const text =
        `project_root_markers = ${value}\n${rest}` +
        list.map((p) => `\n[projects.${JSON.stringify(p)}]\ntrust_level = "trusted"\n`).join('')
      await fs.writeFile(toml, text)
      const id = `m-${++n}`
      const said = await there.open(id, { cwd, posture }).then(
        () => 'started',
        (e) => e.message
      )
      await there.adapter.release({ harnuSessionId: id })
      const now = await fs.readFile(toml, 'utf8')
      const count = (t) => t.split('\n').filter((l) => l.startsWith('[projects.')).length
      all.push({ said, saved: count(now) !== list.length })
    }
    return all
  }
  const names =
    (...only) =>
    (r) =>
      ENTRY.test(r.said) && !r.saved && entriesIn(r.said).join() === only.join()
  const HG = '[".git", ".hg"]'
  const say = linked ? ', which is a link' : ''
  const expectAll = async (name, results, right) =>
    check(`Codex's own home${say}: ${name}`, results.every(right), results)
  await expectAll('no marker there, its folder starts', await at(top, HG, []), started)
  await expectAll('no marker there, a folder below starts', await at(below, HG, []), started)
  await fs.mkdir(path.join(m.home, '.hg'))
  await expectAll('a marker, not started', await at(top, HG, []), (r) => refused(r, RUN, top))
  await expectAll('a marker, trusted, starts', await at(top, HG, [top]), started)
  await expectAll('a marker, an empty list, starts', await at(top, '[]', []), started)
  for (const [name, cwd] of [
    ['a folder below', below],
    ['one with a .codex', own]
  ]) {
    await expectAll(`a marker, ${name}: not started`, await at(cwd, HG, []), names(cwd))
    await expectAll(`a marker, trusted, ${name}: not started`, await at(cwd, HG, [top]), names(cwd))
    await expectAll(`a marker, ${name}, trusted: starts`, await at(cwd, HG, [cwd]), started)
  }
  await there.stop()
}

// ---- 8c. What lies above Harnu's data folder.
await above(check)

// ---- 9. The network: the second Codex's own settings, with every way out through a proxy that notes it.
const seen = []
const proxy = http.createServer((req, res) => {
  seen.push(req.url)
  res.writeHead(502).end()
})
proxy.on('connect', (req, sock) => {
  seen.push(req.url)
  sock.end('HTTP/1.1 502 no\r\n\r\n')
})
await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
const PX = `http://127.0.0.1:${proxy.address().port}`
const VARS = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy']
const src = await fs.readFile(
  path.join(L.HERE, '../../src/main/providers/codex/folder-trust.ts'),
  'utf8'
)
const quiet = /const QUIET = `([^`]+)`/.exec(src)[1]
async function network(name, toml, n = L.homeDirs(`net-${name}`)) {
  seen.length = 0
  for (const p of [n.home, n.codexHome, n.proj]) await fs.mkdir(p, { recursive: true })
  await fs.writeFile(path.join(n.codexHome, 'config.toml'), toml)
  const s = await L.startServer(n, 'n.sock', { env: Object.fromEntries(VARS.map((v) => [v, PX])) })
  await s.client.request('config/read', { cwd: n.proj, includeLayers: true })
  await s.client.request('thread/start', { cwd: n.proj, ephemeral: true })
  await s.client.request('thread/start', {
    cwd: n.proj,
    ephemeral: true,
    sandbox: 'workspace-write'
  })
  await L.sleep(8000)
  await L.stopChild(s.child)
  return [...new Set(seen)].sort()
}
facts.network = {
  withHarnusSettings: await network('quiet', quiet),
  withNone: await network('none', '')
}
// Below a trusted repository whose settings turn plugins on: the folder it runs in is a repository of its own.
{
  const top = path.join(await fs.realpath(L.SPIKE_DIR), 'net-above')
  await fs.mkdir(top)
  await git(top, 'init', '-q')
  await own(top, '[features]\nplugins = true\n')
  const toml = `${quiet}[projects.${JSON.stringify(top)}]\ntrust_level = "trusted"\n`
  for (const [name, inside] of [
    ['above', true],
    ['aboveWithoutItsOwn', false]
  ]) {
    const n = L.homeDirs(`net-above/${inside ? 'a' : 'b'}`)
    await fs.mkdir(path.join(n.proj, '.git'), { recursive: true })
    if (inside) await fs.writeFile(path.join(n.proj, '.git/HEAD'), 'ref: refs/heads/main\n')
    facts.network[name] = await network(name, toml, n)
  }
  check(
    "settings of a trusted repository above Harnu's data do not reach the second Codex",
    facts.network.above.length === 0 && facts.network.aboveWithoutItsOwn.length > 0,
    facts.network
  )
}
check(
  'the second Codex asks nothing of the network',
  facts.network.withHarnusSettings.length === 0,
  facts.network
)
check('without those settings it does, so this check can see it', facts.network.withNone.length > 0)
proxy.closeAllConnections()
proxy.close()

for (const pid of pids)
  if ((await processesOf('\0', new Set([pid]))).length) console.log('  left running', pid)
await finish(d, 'trust', checks, facts, [[await fs.realpath(L.SPIKE_DIR), '$SPIKE_DIR']])
