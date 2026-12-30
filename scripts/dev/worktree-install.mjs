#!/usr/bin/env node
/**
 * `npm ci` for a fresh worktree, minus the wait when the same install was already done.
 *
 * After a real `npm ci` in a worktree this keeps a pristine copy-on-write clone of
 * `node_modules` under `<git common dir>/harnu-node-modules/<key>/`. The next worktree with
 * the same key clones that copy back instead of installing. A clone shares disk blocks but not
 * writes, so nothing one worktree does to its files reaches the copy or another worktree
 * (never a symlink or a hardlink, which would).
 *
 * The copy, not somebody's checkout, is the source on purpose: a checkout can be stale, edited
 * or in the middle of an install, and nobody works in the copy.
 *
 * Every doubt ends in a plain `npm ci`: no entry, a filesystem that cannot clone, a tree that
 * does not match the lockfile, a node-pty that does not open a pty. Used by WORKTREE.md.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const STORE_DIR = 'harnu-node-modules'
const KEEP_ENTRIES = 3
const DAY_MS = 24 * 60 * 60 * 1000
const KEEP_MS = 14 * DAY_MS
/** Prefix of the half-made clone inside a worktree (gitignored). */
const PARTIAL_PREFIX = 'node_modules.clone-'

/** What, besides the lockfile, can change what `npm ci` writes. */
const MANIFEST_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'bundleDependencies',
  'overrides',
  'workspaces',
  'engines'
]
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepublish']

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

function readIfPresent(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

/** The identity of an install: same key, same `node_modules`. */
export function installKey(cwd, runtime = process) {
  const pkg = readJson(path.join(cwd, 'package.json'))
  const parts = [
    runtime.platform,
    runtime.arch,
    runtime.version,
    runtime.versions.modules,
    fs.readFileSync(path.join(cwd, 'package-lock.json'), 'utf8'),
    MANIFEST_FIELDS.map((f) => pkg[f] ?? null),
    INSTALL_SCRIPTS.map((s) => pkg.scripts?.[s] ?? null),
    // `electron-builder install-app-deps` (the postinstall) reads this one.
    readIfPresent(path.join(cwd, 'electron-builder.yml')),
    readIfPresent(path.join(cwd, '.npmrc'))
  ]
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
}

/**
 * Why `nodeModules` is not the complete install of `cwd`'s lockfile, or `null` when it is.
 * npm writes `.package-lock.json` last, so an install in progress has none.
 */
export function treeProblem(nodeModules, cwd, runtime = process) {
  try {
    const wanted = readJson(path.join(cwd, 'package-lock.json')).packages
    const installed = readJson(path.join(nodeModules, '.package-lock.json')).packages
    for (const [key, entry] of Object.entries(wanted)) {
      if (key === '') continue
      if (!installed[key]) {
        // Optional packages of other platforms are the only ones npm may leave out.
        if (entry.optional) continue
        return `${key} is not installed`
      }
      // npm 10 does not copy `libc` to the installed lockfile. It only selects the platform.
      const want = { ...entry, libc: undefined }
      const got = { ...installed[key], libc: undefined }
      if (!isDeepStrictEqual(want, got)) return `${key} differs from the lockfile`
    }
    for (const [key, entry] of Object.entries(installed)) {
      if (!wanted[key]) return `${key} is not in the lockfile`
      if (entry.link) continue
      const dir = path.join(nodeModules, path.relative('node_modules', key))
      const { version } = readJson(path.join(dir, 'package.json'))
      if (entry.version && version !== entry.version) return `${key} is at ${version}`
    }
    // Written by @electron/rebuild after node-pty is built, never before.
    const abi = fs.readFileSync(path.join(nodeModules, 'electron/abi_version'), 'utf8').trim()
    const meta = path.join(nodeModules, 'node-pty/build/Release/.forge-meta')
    const built = fs.readFileSync(meta, 'utf8').trim()
    const expected = `${runtime.platform}--${runtime.arch}--${abi}`
    if (built !== expected) return `node-pty was built for ${built}, not ${expected}`
    return null
  } catch (err) {
    return err.message
  }
}

/** Opens a real pty with the tree's own node-pty (it is N-API, so plain Node can load it). */
function ptyWorks(nodeModules) {
  const code = `
    const pty = require(${JSON.stringify(path.resolve(nodeModules, 'node-pty'))})
    let out = ''
    const p = pty.spawn('/bin/sh', ['-c', 'echo pty-ok'], {})
    p.onData((d) => (out += d))
    p.onExit(() => setTimeout(() => process.exit(out.includes('pty-ok') ? 0 : 1), 20))`
  return (
    spawnSync(process.execPath, ['-e', code], { stdio: 'ignore', timeout: 10_000 }).status === 0
  )
}

/** Copy-on-write clone of a directory. Throws where the filesystem cannot do one. */
function cloneTree(from, to) {
  if (process.platform === 'darwin') {
    // One clonefile(2) call for the whole tree. `cp -c -R` makes one per file, which is about
    // as slow as `npm ci`. Node has no directory clone, and osascript is on every Mac.
    const jxa = `ObjC.bindFunction('clonefile', ['int', ['char *', 'char *', 'unsigned int']])
      function run(a) { if ($.clonefile(a[0], a[1], 0) !== 0) throw new Error('clonefile failed') }`
    execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa, from, to], { stdio: 'pipe' })
  } else if (process.platform === 'linux') {
    // `always`, not `auto`: a full copy would double the disk use for little gain.
    execFileSync('cp', ['-a', '--reflink=always', from, to], { stdio: 'pipe' })
  } else {
    throw new Error(`no copy-on-write clone on ${process.platform}`)
  }
}

function npm(args, cwd) {
  const shell = process.platform === 'win32'
  const res = spawnSync('npm', args, { cwd, stdio: 'inherit', shell })
  if (res.error) throw res.error
  return res.status ?? 1
}

const realDeps = {
  clone: cloneTree,
  ptyWorks,
  npmCi: (cwd) => npm(['ci'], cwd),
  // `npm ci` runs this too. It is what gives the worktree its own `.husky/_`: without that
  // folder git finds no hooks and skips them silently.
  prepare: (cwd) => npm(['run', '--silent', '--if-present', 'prepare'], cwd),
  log: (msg) => console.log(`[worktree-install] ${msg}`)
}

const rm = (p) => fs.rmSync(p, { recursive: true, force: true })

function verify(nodeModules, cwd, deps) {
  const problem = treeProblem(nodeModules, cwd)
  if (problem) throw new Error(problem)
  if (!deps.ptyWorks(nodeModules)) throw new Error('node-pty does not open a pty')
}

/** Puts the stored tree in place, or throws leaving no `node_modules` behind. */
function restore(cwd, entry, deps) {
  const source = path.join(entry, 'node_modules')
  const target = path.join(cwd, 'node_modules')
  const partial = path.join(cwd, `${PARTIAL_PREFIX}${randomUUID()}`)
  try {
    const before = fs.statSync(source).ino
    deps.clone(source, partial)
    // Pruning renames an entry away before deleting it, so an entry still in its place was
    // whole for as long as the clone took.
    if (fs.statSync(source).ino !== before) throw new Error('the stored copy was replaced')
    verify(partial, cwd, deps)
    fs.renameSync(partial, target)
  } catch (err) {
    rm(partial)
    throw err
  }
  if (deps.prepare(cwd) !== 0) {
    rm(target)
    throw new Error('the prepare script failed')
  }
  const now = new Date()
  fs.utimesSync(entry, now, now) // last use, for prune()
}

/** Keeps a clone of the tree `npm ci` just made. The rename makes it visible all at once. */
function save(cwd, store, key, deps) {
  const nodeModules = path.join(cwd, 'node_modules')
  verify(nodeModules, cwd, deps)
  const tmp = path.join(store, `tmp-${randomUUID()}`)
  fs.mkdirSync(tmp, { recursive: true })
  try {
    deps.clone(nodeModules, path.join(tmp, 'node_modules'))
    fs.renameSync(tmp, path.join(store, key))
  } finally {
    rm(tmp)
  }
}

/** Deletes an entry. The rename comes first: see the check after the clone in restore(). */
function discard(store, name) {
  const trash = path.join(store, `trash-${randomUUID()}`)
  fs.renameSync(path.join(store, name), trash)
  rm(trash)
}

/** Drops copies nobody used lately, and what a killed run left. Touches only its own names. */
export function prune(store, currentKey, now = Date.now()) {
  const all = fs.readdirSync(store).map((name) => {
    return { name, age: now - fs.statSync(path.join(store, name)).mtimeMs }
  })
  const leftovers = all.filter((e) => /^(tmp|trash)-/.test(e.name) && e.age > DAY_MS)
  const old = all
    .filter((e) => /^[0-9a-f]{32}$/.test(e.name) && e.name !== currentKey)
    .sort((a, b) => a.age - b.age)
    .filter((e, i) => i >= KEEP_ENTRIES - 1 || e.age > KEEP_MS)
  for (const { name } of old) discard(store, name)
  for (const { name } of leftovers) rm(path.join(store, name))
}

/** Installs `cwd`'s dependencies. Returns the exit code; how it got there is in `via`. */
export function install({ cwd, commonDir, deps: overrides = {} }) {
  const deps = { ...realDeps, ...overrides }
  let store = null
  let key = null
  let refused = null // inode of a stored copy that did not pass
  try {
    for (const name of fs.readdirSync(cwd)) {
      if (name.startsWith(PARTIAL_PREFIX)) rm(path.join(cwd, name))
    }
    key = installKey(cwd)
    store = path.join(commonDir, STORE_DIR)
    const entry = path.join(store, key)
    if (fs.existsSync(path.join(cwd, 'node_modules'))) {
      deps.log('node_modules is already here, running npm ci')
    } else if (!fs.existsSync(entry)) {
      deps.log('no stored copy for this lockfile, running npm ci')
    } else {
      refused = fs.statSync(entry).ino
      restore(cwd, entry, deps)
      deps.log('cloned node_modules from an identical install')
      return { code: 0, via: 'clone' }
    }
  } catch (err) {
    deps.log(`cannot clone (${err.message}), running npm ci`)
  }

  const code = deps.npmCi(cwd)
  if (code !== 0 || !store || !key) return { code, via: 'npm' }

  // The install is good from here on: keeping a copy of it may fail, the setup may not.
  try {
    if (installKey(cwd) !== key) throw new Error('the lockfile changed during the install')
    const entry = path.join(store, key)
    // The refused copy goes. A different one means another run beat this one to it: keep that.
    if (fs.existsSync(entry) && fs.statSync(entry).ino === refused) discard(store, key)
    if (!fs.existsSync(entry)) save(cwd, store, key, deps)
    prune(store, key)
  } catch (err) {
    deps.log(`no copy kept for the next worktree (${err.message})`)
  }
  return { code, via: 'npm' }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cwd = process.cwd()
  let commonDir = ''
  try {
    const args = ['rev-parse', '--path-format=absolute', '--git-common-dir']
    commonDir = execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  } catch {
    // Not a git checkout: nowhere to keep a copy.
  }
  process.exitCode = commonDir ? install({ cwd, commonDir }).code : realDeps.npmCi(cwd)
}
