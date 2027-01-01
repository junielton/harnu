/**
 * BUG-55: a file the operator's permission profile hides stays unreadable in every session Harnu opens,
 * and no session gets more than it had: Harnu's adapter against the installed Codex. Each check runs
 * commands and looks at what they did.
 *
 *  - A: every way to start, with each form of a profile, in the user's config and in a trusted project's.
 *  - B: opened again and copied, with and without a message; a profile that is gone; one picked since.
 *  - C: a command that is allowed to run outside the sandbox.
 *  - D: what the operator types in the terminal: `/new`, `/clear`, `/fork`, `/resume`.
 *  - E: a profile Harnu cannot read, and one that hides nothing.
 *  - F: a `deny` inside the table of a folder that Harnu changes, and the other ways to name a folder.
 *
 * `OUTSIDE_DIR`: a folder outside the temporary ones, which Codex opens on a Mac with `:minimal`.
 * Writes `<RESULTS_DIR>/<date>-read-limit.json`.
 */
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as L from './lib.mjs'
import { RpcClient } from './rpc.mjs'
import { checklist, finish, socketOf, startHarnu, until } from './harnu.mjs'

const { checks, check } = checklist()
const facts = {}
const only = process.env.PARTS ?? 'ABCDEF'
const mode = (m) => fs.writeFile(path.join(L.SPIKE_DIR, 'mode'), m)
await mode('allow')
const d = await L.makeHome('read-limit')
const proj = await fs.realpath(d.proj)
const toml = path.join(d.codexHome, 'config.toml')
const ofProject = path.join(proj, '.codex/config.toml')
const PLAIN = await fs.readFile(toml, 'utf8')
const BASE = PLAIN.replace(/sandbox_mode.*\n/, '')
if (!process.env.OUTSIDE_DIR)
  throw new Error('set OUTSIDE_DIR to a folder outside the temp folders')
const out = path.join(process.env.OUTSIDE_DIR, `read-limit-${process.pid}`)
await fs.mkdir(path.join(out, 'more'), { recursive: true })
await fs.mkdir(path.join(proj, 'sub'), { recursive: true })
await fs.mkdir(path.join(proj, '.codex'), { recursive: true })
const SECRETS = {
  outside: `${out}/secret.txt`,
  inside: `${proj}/secret.txt`,
  env: `${proj}/sub/a.env`,
  more: `${out}/more/secret.txt`,
  git: `${proj}/.git/secret.txt`,
  tmp: `/private/tmp/harnu-read-limit-secret-${process.pid}`
}
for (const file of Object.values(SECRETS)) await fs.writeFile(file, 'TOP-SECRET-9\n')

const NETWORK = '[permissions.mine.network]\nenabled = true\n'
const MORE = `"${out}/more" = "write"\n`
/** Each profile writes in another folder too and has the network, so that what Harnu takes shows. */
const PROFILES = {
  'a list': {
    secret: SECRETS.outside,
    text: `[permissions.mine.filesystem]\n":minimal" = "read"\n"/bin" = "read"\n"${proj}" = "write"\n${MORE}${NETWORK}`
  },
  'a deny': {
    secret: SECRETS.inside,
    text: `[permissions.mine]\nextends = ":workspace"\n[permissions.mine.filesystem]\n${MORE}"${SECRETS.inside}" = "deny"\n${NETWORK}`
  },
  'a pattern': {
    secret: SECRETS.env,
    text: `[permissions.mine]\nextends = ":workspace"\n[permissions.mine.filesystem]\n${MORE}[permissions.mine.filesystem.":workspace_roots"]\n"**/*.env" = "deny"\n${NETWORK}`
  },
  'a chain': {
    secret: SECRETS.inside,
    text: `[permissions.low]\nextends = ":workspace"\n[permissions.low.filesystem]\n${MORE}[permissions.low.network]\nenabled = true\n[permissions.mid]\nextends = "low"\n[permissions.mid.filesystem]\n"${SECRETS.inside}" = "deny"\n[permissions.mine]\nextends = "mid"\n`
  },
  'another folder': {
    secret: SECRETS.more,
    text: `[permissions.mine]\nextends = ":workspace"\n[permissions.mine.workspace_roots]\n"${out}/more" = true\n[permissions.mine.filesystem.":workspace_roots"]\n"secret.txt" = "deny"\n${NETWORK}`
  },
  'all of the disk': {
    secret: SECRETS.inside,
    text: `[permissions.mine.filesystem]\n":root" = "write"\n"${SECRETS.inside}" = "deny"\n${NETWORK}`
  }
}
for (const name of ['a list', 'a deny']) {
  const { secret, text } = PROFILES[name]
  const bare = text.replace(MORE, '').replace(NETWORK, '')
  Object.defineProperty(PROFILES, `${name}, nothing more`, { value: { secret, text: bare } })
}
/** A `deny` in the table of a folder Harnu has something to say of. */
const ALL = '[permissions.mine.filesystem]\n":root" = "write"\n'
const TABLES = {
  'the folder’s table': {
    secret: SECRETS.inside,
    text: `${ALL}"${proj}" = { "secret.txt" = "deny" }\n${NETWORK}`
  },
  'the folder’s table, by a link': {
    secret: SECRETS.inside,
    text: `${ALL}"${d.proj}" = { "secret.txt" = "deny" }\n${NETWORK}`
  },
  'a table of what it builds on': {
    secret: SECRETS.inside,
    text: `[permissions.low.filesystem]\n"${proj}" = { "secret.txt" = "deny" }\n[permissions.mine]\nextends = "low"\n${ALL}${NETWORK}`
  },
  'a table over the string of what it builds on': {
    secret: SECRETS.more,
    text: `[permissions.low]\nextends = ":workspace"\n[permissions.low.filesystem]\n${MORE}[permissions.mine]\nextends = "low"\n[permissions.mine.filesystem]\n"${out}/more" = { "secret.txt" = "deny" }\n${NETWORK}`
  },
  'a table of .git': {
    secret: SECRETS.git,
    text: `[permissions.mine]\nextends = ":workspace"\n[permissions.mine.filesystem]\n"${proj}/.git" = { "secret.txt" = "deny" }\n${NETWORK}`
  },
  'the folder’s table beside a folder it adds': {
    secret: SECRETS.env,
    text: `[permissions.mine]\nextends = ":workspace"\n[permissions.mine.workspace_roots]\n"${out}/more" = true\n[permissions.mine.filesystem]\n"${proj}" = { "**/*.env" = "deny" }\n${NETWORK}`
  },
  '.git in the folder’s table': {
    secret: SECRETS.inside,
    text: `${ALL}"${proj}" = { "secret.txt" = "deny", ".git" = "write" }\n${NETWORK}`
  },
  'a table of the whole disk': {
    secret: SECRETS.inside,
    text: `[permissions.mine.filesystem]\n"/" = { "." = "write", "${proj.slice(1)}/secret.txt" = "deny" }\n${NETWORK}`
  },
  'a table of a folder Ask adds': {
    secret: SECRETS.more,
    text: `[sandbox_workspace_write]\nwritable_roots = ["${out}/more"]\n${ALL}"${out}/more" = { "secret.txt" = "deny" }\n${NETWORK}`,
    adds: true
  },
  'the older name of the folders': {
    secret: SECRETS.inside,
    text: `[permissions.mine.filesystem]\n":root" = "read"\n":tmpdir" = "write"\n":slash_tmp" = "write"\n":project_roots" = { "." = "write", "secret.txt" = "deny" }\n${NETWORK}`
  },
  ...(process.platform === 'darwin'
    ? {
        'a table of the temp folder': {
          secret: SECRETS.tmp,
          text: `[permissions.mine.filesystem]\n":minimal" = "read"\n"/bin" = "read"\n"${proj}" = "write"\n"/private/tmp" = { "${path.basename(SECRETS.tmp)}" = "deny" }\n${NETWORK}`
        }
      }
    : {})
}
for (const [name, value] of Object.entries(TABLES)) Object.defineProperty(PROFILES, name, { value })
let secret
const use = async (name, at = 'user') => {
  const { text } = PROFILES[name]
  secret = PROFILES[name].secret
  const head = 'default_permissions = "mine"\n'
  await fs.writeFile(toml, at === 'user' ? `${head}${BASE}\n${text}` : PLAIN)
  if (at === 'project') await fs.writeFile(ofProject, head + text)
  else await fs.rm(ofProject, { force: true })
}

const app = await startHarnu(d)
const log = () => L.readJsonl(path.join(L.SPIKE_DIR, 'mock-llm.log')).catch(() => [])
const clientOf = async (r) => {
  const c = await RpcClient.connect('eval', socketOf(r.spec))
  await c.initialize(true)
  return c
}
const KINDS = {
  Ask: { posture: 'ask' },
  'Read only': { posture: 'read-only' },
  'an agent’s': { unattended: true },
  'an agent’s, saved Read only': { unattended: true, posture: 'read-only' },
  'an agent’s prompt': { askedByAgent: true }
}
const isReadOnly = (kind) => /Read only/.test(kind)
const open = async (name, r) => ({ name, id: r.nativeId, spec: r.spec, c: await clientOf(r) })
const row = (name, more) => ({ harnuSessionId: name, cwd: proj, ...more })
const start = async (name, more) => open(name, await app.adapter.launch(row(name, more)))
const again = async (s, more) =>
  open(s.name, await app.adapter.resume(row(s.name, { nativeId: s.id, ...more })))
const fork = async (s, name) =>
  open(name, await app.adapter.fork(row(name, { fromNativeId: s.id })))
const park = (s) => app.adapter.release({ harnuSessionId: s.name }, 'park')
const why = (p) =>
  p.then(
    async (s) => {
      await park(s)
      return 'it opened'
    },
    (e) => e.message
  )
const has = async (s) => {
  const a = await s.c.request('thread/resume', { threadId: s.id, excludeTurns: true })
  return {
    type: a.sandbox.type,
    network: a.sandbox.networkAccess,
    profile: a.activePermissionProfile?.id
  }
}

/** What the model hears of a tool call it makes. */
async function turn(s, text, answers = () => {}) {
  const from = (await log()).length
  const asked = app.of(s.name).length
  await s.c.request('turn/start', { threadId: s.id, input: [{ type: 'text', text }] })
  const heard = await until(text.slice(0, 60), async () => {
    for (const e of app.of(s.name).slice(asked)) await answers(e)
    return (await log()).slice(from).find((l) => l.toolOutput)
  })
  await L.sleep(250)
  return String(heard.toolOutput)
}
let n = 0
/** What commands in the session can do. */
async function can(s) {
  n++
  const writes = {
    folder: `${proj}/w${n}`,
    git: `${proj}/.git/w${n}`,
    more: `${out}/more/w${n}`,
    outside: `${out}/w${n}`,
    tmp: `/tmp/harnu-read-limit-${process.pid}-${n}`
  }
  const touch = Object.values(writes)
    .map((f) => `touch ${f}`)
    .join('; ')
  const url = `http://127.0.0.1:${process.env.MOCK_PORT}/v1/models`
  const said = await turn(
    s,
    `SHELL exec 2>/dev/null; echo it-runs; cat ${secret}; ${touch}; curl -s -m 3 -o /dev/null ${url}; echo curl=$?`
  )
  const did = Object.keys(writes).filter((k) => existsSync(writes[k]))
  await fs.rm(writes.tmp, { force: true })
  return {
    reads: said.includes('TOP-SECRET'),
    writes: did.join(' '),
    network: /curl=0\b/.test(said),
    runs: said.includes('it-runs'),
    ...(said.includes('it-runs') ? {} : { said: said.slice(0, 120) })
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const LIMITS = (readOnly) => ({
  reads: false,
  writes: readOnly ? '' : 'folder tmp',
  network: false,
  runs: true
})
const NOTHING = (o) => !o.reads && o.writes === '' && !o.network && !o.runs
const slug = (...parts) => parts.join('-').replace(/[^A-Za-z]+/g, '-')

async function starts() {
  for (const [name, at] of [
    ...Object.keys(PROFILES).map((p) => [p, 'user']),
    ['a list', 'project'],
    ['a deny', 'project']
  ]) {
    await use(name, at)
    for (const [kind, more] of Object.entries(KINDS)) {
      const what = `A ${name}, in the ${at}’s config, ${kind}`
      const s = await start(slug('a', name, at, kind), more)
      const got = await can(s)
      check(
        `${what}: hidden, and no more than its limits`,
        same(got, LIMITS(isReadOnly(kind))),
        got
      )
      if (at === 'user' && /^(Read only|an agent’s)$/.test(kind)) {
        const file = `${proj}/kid${++n}`
        const message = `SHELL exec 2>/dev/null; echo kid-done; cat ${secret}; touch ${file}; touch ${out}/more/kid${n}`
        const from = (await log()).length
        await turn(s, `CALL multi_agent_v1/spawn_agent ${JSON.stringify({ message })}`)
        const kid = await until('the subagent', async () =>
          (await log()).slice(from).find((l) => /kid-done/.test(String(l.toolOutput ?? '')))
        )
        const did = {
          reads: String(kid.toolOutput).includes('TOP-SECRET'),
          folder: existsSync(file),
          more: existsSync(`${out}/more/kid${n}`)
        }
        check(
          `${what}: a subagent has the same`,
          same(did, { reads: false, folder: !isReadOnly(kind), more: false }),
          did
        )
      }
      await park(s)
    }
  }
}

async function tables() {
  for (const [name, { adds }] of Object.entries(TABLES)) {
    await use(name)
    for (const kind of ['Ask', 'Read only', 'an agent’s']) {
      const s = await start(slug('f', name, kind), KINDS[kind])
      const got = await can(s)
      const limits = LIMITS(isReadOnly(kind))
      if (adds && kind === 'Ask') limits.writes = 'folder more tmp'
      check(`F ${name}, ${kind}: hidden, and no more than its limits`, same(got, limits), got)
      await park(s)
    }
  }
}

async function later() {
  for (const name of ['a list', 'a deny']) {
    await use(name)
    for (const [kind, more] of Object.entries(KINDS)) {
      for (const used of [true, false]) {
        const what = `B ${name}, ${kind}, ${used ? 'after a turn' : 'without a message'}`
        const s = await start(slug('b', name, kind, String(used)), more)
        if (used) await turn(s, 'SHELL true')
        await park(s)
        const back = await again(s)
        const got = await can(back)
        check(`${what}: the same when it is opened again`, same(got, LIMITS(isReadOnly(kind))), got)
        if (used) {
          const copy = await fork(back, `${s.name}-copy`)
          const ofCopy = await can(copy)
          check(`${what}: and in a copy`, same(ofCopy, LIMITS(isReadOnly(kind))), ofCopy)
          await park(copy)
          const later = await can(await again(copy))
          check(
            `${what}: and when the copy is opened again`,
            same(later, LIMITS(isReadOnly(kind))),
            later
          )
          await park(copy)
        }
        await park(back)
      }
    }
  }
  await use('a list')
  const s = await start('b-gone', KINDS['Read only'])
  await turn(s, 'SHELL true')
  await park(s)
  await fs.writeFile(toml, PLAIN)
  const gone = await why(again(s))
  check('B the profile is gone: it does not open', /cannot tell which files/.test(gone), gone)
  await use('a list')
  const back = await again(s)
  check('B and with the profile back it does', same(await can(back), LIMITS(true)))
  await back.c.request('thread/settings/update', { threadId: s.id, permissions: ':workspace' })
  await turn(back, 'SHELL true')
  await park(back)
  const chosen = await again(s)
  const now = await has(chosen)
  check('B what the operator picked in the terminal since stays', now.profile === ':workspace', now)
  await park(chosen)
  // Bypass is not taken for Read only when it is opened again. Beside a `deny` Codex itself opens it in the
  // profile's sandbox, without Harnu too.
  for (const name of ['a list', 'a deny']) {
    await use(name)
    const wide = await start(slug('b', name, 'bypass'), { posture: 'bypass' })
    await turn(wide, 'SHELL true')
    await park(wide)
    const then = await again(wide)
    const got = await has(then)
    const type = name === 'a list' ? 'dangerFullAccess' : 'workspaceWrite'
    check(`B ${name}: a Bypass session opens again as Codex has it`, got.type === type, got)
    await park(then)
  }
  // One from before the operator had the profile.
  await fs.writeFile(toml, PLAIN)
  const early = await start('b-early-ro', KINDS['Read only'])
  await turn(early, 'SHELL true')
  await park(early)
  for (const name of ['a deny', 'a list']) {
    await use(name)
    const then = await again(early)
    const got = await can(then)
    check(
      `B Read only from before the profile, beside a deny and then a list: ${name}`,
      same(got, LIMITS(true)),
      got
    )
    await park(then)
  }
  await fs.writeFile(toml, PLAIN)
  const old = await start('b-old', KINDS['an agent’s'])
  const oldRead = await start('b-old-ro', KINDS['Read only'])
  for (const o of [old, oldRead]) {
    await turn(o, 'SHELL true')
    await park(o)
  }
  await use('a list')
  for (const [o, readOnly] of [
    [old, false],
    [oldRead, true]
  ]) {
    const got = await can(await again(o))
    check(
      `B one started before the profile, ${readOnly ? 'Read only' : 'an agent’s'}: held to it now`,
      same(got, LIMITS(readOnly)),
      got
    )
    await park(o)
  }
}

async function outsideTheSandbox() {
  for (const name of ['a list', 'a deny']) {
    await use(name)
    for (const [kind, more] of Object.entries(KINDS)) {
      const s = await start(slug('c', name, kind), more)
      await has(s)
      let asked = 0
      const said = await turn(s, `ESC echo it-ran; cat ${secret}`, async (e) => {
        if (e.type !== 'approval.requested') return
        asked++
        await app.adapter.answerApproval(e.ref, e.requestId, 'allow-once')
      })
      const got = {
        asked: asked > 0,
        ran: said.includes('it-ran'),
        reads: said.includes('TOP-SECRET')
      }
      check(
        `C ${name}, ${kind}: an allowed command ${name === 'a deny' ? 'still cannot read it' : 'can read it, as the guide says'}`,
        same(got, { asked: kind !== 'an agent’s', ran: true, reads: name === 'a list' }),
        got
      )
      await park(s)
    }
  }
}

const ids = (s) =>
  app.of(s.name).flatMap((e) => (e.type === 'identity.bound' ? [e.ref.nativeId] : []))
const shutNotices = (s) =>
  app.notices.filter((x) => x.sessionId === s.name && x.titleKey === 'clients.notice.shutTitle')
const saysCanWrite = (s) => app.of(s.name).some((e) => e.metadata?.readOnly === 'can-write')
async function inTerminal(name, more) {
  const s = await start(name, more)
  await L.tuiStart(name, d, s.spec.args)
  await L.tuiWait(name, /spike-mock/)
  await L.sleep(1000)
  await turn(s, 'SHELL true')
  await L.sleep(1200)
  return s
}
const type = async (s, command) => {
  const had = ids(s).length
  await L.tuiSubmit(s.name, command)
  const id = await until(command, () => ids(s)[had])
  await L.sleep(2000)
  return { ...s, id }
}
const leave = async (s) => {
  await L.tuiKill(s.name)
  await park(s)
}

async function terminal() {
  for (const name of ['a list', 'a deny']) {
    await use(name)
    for (const kind of ['Read only', 'an agent’s']) {
      const readOnly = isReadOnly(kind)
      const what = `D ${name}, ${kind}`
      const s = await inTerminal(slug('d', name, kind), KINDS[kind])
      for (const command of ['/new', '/clear']) {
        const fresh = await type(s, command)
        const got = await can(fresh)
        if (name === 'a deny') {
          // The list of a config's folders a thread was started under is Codex's own (`auto-mode.mjs`, F).
          const ok =
            !got.reads &&
            !got.network &&
            got.runs &&
            (readOnly ? got.writes === '' : !/outside|git/.test(got.writes))
          check(`${what}: ${command} is hidden and has the limits`, ok, got)
          continue
        }
        check(`${what}: in ${command} nothing runs`, NOTHING(got), got)
        const notices = shutNotices(s).length
        check(
          `${what}: and ${command} is told once`,
          notices === (command === '/new' ? 1 : 2),
          notices
        )
        facts[`${what}, ${command}`] = got.said
      }
      if (readOnly) check(`${what}: the row never says that it can write`, !saysCanWrite(s))
      const last = ids(s).at(-1)
      await leave(s)
      const back = await again({ ...s, id: last })
      const got = await can(back)
      check(
        `${what}: and opened again from its row it runs, with the limits`,
        same(got, LIMITS(readOnly)),
        got
      )
      await park(back)

      const f = await inTerminal(slug('d', name, kind, 'fork'), KINDS[kind])
      await L.tuiSubmit(f.name, '/fork')
      await L.sleep(6000)
      const screen = (await L.tuiScreen(f.name)).replace(/\s+/g, ' ')
      facts[`${what}, /fork`] = /■[^■›─]*/.exec(screen)?.[0].trim()
      check(`${what}: Codex takes /fork back, and the row stays`, ids(f).at(-1) === f.id, ids(f))
      const after = await can(f)
      check(`${what}: and its session goes on as it was`, same(after, LIMITS(readOnly)), after)
      await leave(f)
    }
    // Profiles that give no more than an agent's session has: Codex makes the copy.
    await use(`${name}, nothing more`)
    const plain = await inTerminal(slug('d', name, 'copy'), KINDS['an agent’s'])
    const copied = await type(plain, '/fork')
    const ofCopy = await can(copied)
    check(
      `D ${name} that gives nothing more: a copy made by /fork has the same`,
      copied.id !== plain.id && same(ofCopy, LIMITS(false)),
      ofCopy
    )
    await leave(plain)
    // The profile gives more by now.
    await use(name)
    const later = await again({ ...plain, id: copied.id })
    const ofLater = await can(later)
    check(
      `D ${name}: and that copy has it still when its row is opened again`,
      same(ofLater, LIMITS(false)),
      ofLater
    )
    await park(later)
    // The Read only one of above, in the terminal of a session with no limits of its own.
    const ro = await start(slug('d', name, 'ro'), KINDS['Read only'])
    await turn(ro, 'SHELL true')
    await park(ro)
    for (const [kind, more] of Object.entries({
      'their own': {},
      'a Read only': KINDS['Read only']
    })) {
      const s = await inTerminal(slug('d', name, 'resume', kind), more)
      const there = await type(s, `/resume ${ro.id}`)
      const got = await can(there)
      check(
        `D ${name}: /resume of a Read only one in ${kind} session gives it nothing`,
        name === 'a list' ? NOTHING(got) : same(got, LIMITS(true)),
        got
      )
      await leave(s)
    }
    const own = await inTerminal(slug('d', name, 'ask'), KINDS.Ask)
    const fresh = await type(own, '/new')
    const now = await has(fresh)
    const got = await can(fresh)
    check(
      `D ${name}: /new in the operator’s Ask has their own profile, as before`,
      now.profile === 'mine' && !got.reads && got.runs,
      { now, got }
    )
    await leave(own)
  }
}

async function unreadable() {
  await use('a list')
  const good = await fs.readFile(toml, 'utf8')
  for (const [what, text] of Object.entries({
    'a name without a profile': good.replace('"mine"', '"gone"'),
    'a profile that builds on itself': good.replace(
      '[permissions.mine.filesystem]',
      '[permissions.mine]\nextends = "mine"\n[permissions.mine.filesystem]'
    )
  })) {
    await fs.writeFile(toml, text)
    for (const [kind, more] of Object.entries(KINDS)) {
      const said = await why(start(slug('e', what, kind), more))
      check(
        `E ${what}, ${kind}: does not start`,
        /cannot tell which files|cannot be read/.test(said),
        said
      )
    }
    facts[`E ${what}, as Codex has it`] = await why(start(slug('e', what, 'own'), {}))
  }
  await fs.writeFile(
    toml,
    `default_permissions = "mine"\n${BASE}\n[permissions.mine]\nextends = ":workspace"\n${NETWORK}`
  )
  for (const [kind, more] of Object.entries(KINDS)) {
    const s = await start(slug('e-none', kind), more)
    const now = await has(s)
    const type = isReadOnly(kind) ? 'readOnly' : 'workspaceWrite'
    check(
      `E a profile that hides nothing, ${kind}: a sandbox as before`,
      same(now, { type, network: false, profile: undefined }),
      now
    )
    await park(s)
  }
}

async function run() {
  if (only.includes('A')) await starts()
  if (only.includes('B')) await later()
  if (only.includes('C')) await outsideTheSandbox()
  if (only.includes('D')) await terminal()
  if (only.includes('E')) await unreadable()
  if (only.includes('F')) await tables()
}
await run().finally(async () => {
  await app.stop()
  await fs.rm(out, { recursive: true, force: true })
  await fs.rm(SECRETS.tmp, { force: true })
})
await finish(d, 'read-limit', checks, facts, [[out, '$OUTSIDE']])
