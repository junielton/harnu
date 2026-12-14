#!/usr/bin/env node
/**
 * Records the first 15 s of output of Claude Code, Codex and Antigravity (`agy`) in an empty folder
 * into `tests/fixtures/cli-startup/{claude,codex,agy}.txt` (spec 2026-12-09 typing path, S-1).
 *
 * It needs the three CLIs installed and signed in, so it runs on a developer machine, never in CI,
 * and the files are committed. A signed-in banner prints who is signed in: before writing, the
 * script replaces the home path, the folder, the account's email, names and organization, the host
 * name, the user name and any session id or UUID, and it writes NOTHING if one of them survives or if a line of
 * `.harnu/private-denylist.txt` matches the output. Read the three files before committing them:
 * no list of patterns is complete.
 *
 *   node scripts/dev/bench/record-cli-startup.mjs
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import headless from '@xterm/headless'
import { CLIS, captureStartup, versionOf } from './cli-queries.mjs'

const { Terminal } = headless
const SECONDS = 15
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const OUT = path.join(ROOT, 'tests/fixtures/cli-startup')
const EMAIL = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g
/** A remote-control or conversation id of the signed-in account. */
const SESSION_ID = /(?<=session_)[A-Za-z0-9]{10,}/g
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function git(args) {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

/** The claims of a JWT's payload, without checking it: only the names in it are wanted. */
function jwtClaims(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
  } catch {
    return {}
  }
}

/** Every string under `value`. */
function strings(value) {
  if (typeof value === 'string') return [value]
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings)
  return []
}

/** Names the CLIs can print about the person and the machine. */
function personalNames() {
  const home = os.homedir()
  const account = readJson(path.join(home, '.claude.json'))?.oauthAccount ?? {}
  const codex = jwtClaims(readJson(path.join(home, '.codex/auth.json'))?.tokens?.id_token ?? '')
  const organizations = codex['https://api.openai.com/auth']?.organizations ?? []
  const google = strings(readJson(path.join(home, '.gemini/google_accounts.json')) ?? {})
  const names = [
    account.displayName,
    account.organizationName,
    account.emailAddress,
    codex.name,
    codex.email,
    ...organizations.map((o) => o.title),
    ...google,
    git(['config', 'user.name']),
    git(['config', 'user.email']),
    os.hostname(),
    os.userInfo().username
  ].filter((n) => typeof n === 'string' && n.length >= 3)
  // A banner greets by first name; "Personal" and the like are the product's words, not the person's.
  const words = names
    .flatMap((n) => (n.includes('@') ? [n.split('@')[0]] : n.split(/[\s'’]+/)))
    .filter((w) => w.length >= 4 && !/^(personal|organization|workspace|team|user)$/i.test(w))
  return [...new Set([...names, ...words])].sort((a, b) => b.length - a.length)
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `like` repeated or cut to the length of the text it replaces, so the layout holds. */
const sameLength = (like, length) => like.repeat(Math.ceil(length / like.length)).slice(0, length)

export function scrub(output, { home, folder, names }) {
  let text = output
    .split(folder)
    .join('/tmp/empty-folder')
    .split(path.basename(folder))
    .join('empty-folder')
    .split(home)
    .join('/home/user')
    .replace(EMAIL, 'user@example.com')
    .replace(SESSION_ID, (id) => '0'.repeat(id.length))
    .replace(UUID, (uuid) => uuid.replace(/[0-9a-f]/gi, '0'))
  for (const name of names) {
    text = text.replace(new RegExp(escapeRegExp(name), 'gi'), (m) =>
      sameLength('someone', m.length)
    )
  }
  return text
}

/* eslint-disable no-control-regex */
const withoutEscapes = (raw) =>
  raw.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]/g, '')
/* eslint-enable no-control-regex */

async function drawn(raw) {
  const term = new Terminal({ cols: 120, rows: 40, scrollback: 2000, allowProposedApi: true })
  await new Promise((done) => term.write(raw, done))
  const buffer = term.buffer.active
  return Array.from(
    { length: buffer.length },
    (_, i) => buffer.getLine(i)?.translateToString(true) ?? ''
  ).join('\n')
}

/** The maintainer's private names, in this worktree or in the main checkout. Never printed. */
function denylist() {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const roots = [ROOT, ...(common ? [path.dirname(common)] : [])]
  const lines = []
  for (const root of new Set(roots)) {
    const file = path.join(root, '.harnu/private-denylist.txt')
    if (!existsSync(file)) continue
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const term = line.trim()
        if (term && !term.startsWith('#')) lines.push({ term, where: `${file}:${i + 1}` })
      })
  }
  return lines
}

/** Why `scrubbed` must not be written; empty when nothing personal is left in it. */
async function leftovers(scrubbed, { home, names }) {
  const text = `${withoutEscapes(scrubbed)}\n${await drawn(scrubbed)}`
  const lower = text.toLowerCase()
  const problems = []
  if (lower.includes(home.toLowerCase())) problems.push('the home path')
  for (const email of text.match(EMAIL) ?? []) {
    if (!email.endsWith('@example.com')) problems.push('an email address')
  }
  names.forEach((name, i) => {
    if (lower.includes(name.toLowerCase())) problems.push(`personal name #${i + 1}`)
  })
  for (const { term, where } of denylist()) {
    if (new RegExp(`(?<![\\w])${escapeRegExp(term)}(?![\\w])`, 'i').test(text)) {
      problems.push(`the denylist line ${where}`)
    }
  }
  return problems
}

async function main() {
  const home = os.homedir()
  const names = personalNames()
  const recordings = []
  for (const cli of CLIS) {
    console.log(`recording ${cli} (${versionOf(cli)}) for ${SECONDS} s`)
    const { output, folder, exitedEarly } = await captureStartup(cli, {
      answer: true,
      seconds: SECONDS
    })
    if (exitedEarly) throw new Error(`${cli} exited before ${SECONDS} s; nothing was written`)
    const scrubbed = scrub(output, { home, folder, names })
    const problems = await leftovers(scrubbed, { home, names })
    if (problems.length) {
      throw new Error(`${cli}: still holds ${problems.join(', ')}; nothing was written`)
    }
    recordings.push({ cli, scrubbed })
  }
  mkdirSync(OUT, { recursive: true })
  for (const { cli, scrubbed } of recordings) {
    writeFileSync(path.join(OUT, `${cli}.txt`), scrubbed)
    console.log(`wrote tests/fixtures/cli-startup/${cli}.txt (${scrubbed.length} characters)`)
  }
  console.log('Read the three files before committing them.')
}

await main()
process.exit(0)
