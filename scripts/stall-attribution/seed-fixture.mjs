#!/usr/bin/env node
/**
 * Seeds an isolated Harnu instance for the T893 stall measurements.
 *
 * Builds, under --root, a fake HOME and a userData dir, so the instance never reads or writes the
 * operator's `~/.claude`, `~/.config/harnu` or running app:
 *
 *   <root>/home/work/repo-<i>            git repos, one commit each
 *   <root>/home/work/repo-<i>-wt-<j>     `git worktree` checkouts, --worktrees per repo
 *   <root>/home/.claude/projects/<slug>/<uuid>.jsonl   one transcript per worktree, --sessions each
 *   <root>/userdata/projects.json        the repos pinned as folders
 *   <root>/launch.env                    the HOME and --user-data-dir to launch with
 *
 * Usage (run it under nice, one shot):
 *   nice -n 19 node scripts/stall-attribution/seed-fixture.mjs --root /tmp/t893-fixture \
 *     --repos 3 --worktrees 30 --sessions 2
 *
 * Launching the instance: see capture-profiles.mjs for the CDP side and docs/dev/live-verify-second-instance.md
 * for the KWin virtual display. The launch must set HOME=<root>/home, or the transcripts are not seen.
 */

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync, appendFileSync, existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback
}

const root = resolve(arg('root', ''))
const repos = Number(arg('repos', 3))
const worktrees = Number(arg('worktrees', 30))
const sessions = Number(arg('sessions', 2))
if (!arg('root', '')) {
  console.error('--root is required (an empty directory this script may create)')
  process.exit(2)
}
if (existsSync(root) && !process.argv.includes('--force')) {
  console.error(`${root} exists; pass --force to rebuild it`)
  process.exit(2)
}
rmSync(root, { recursive: true, force: true })

const home = join(root, 'home')
const work = join(home, 'work')
const userdata = join(root, 'userdata')
const projectsRoot = join(home, '.claude', 'projects')
mkdirSync(work, { recursive: true })
mkdirSync(userdata, { recursive: true })
mkdirSync(projectsRoot, { recursive: true })

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'ignore' })

/** Claude's project slug: the absolute path with every `/` and `.` turned into `-`. */
const slugOf = (absPath) => absPath.replace(/[/.]/g, '-')

const addedAt = new Date().toISOString()
const projects = []
for (let i = 1; i <= repos; i++) {
  const repo = join(work, `repo-${i}`)
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(
    repo,
    '-c',
    'user.name=fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init'
  )
  projects.push({ path: repo, alias: `repo-${i}`, addedAt, sessions: [] })

  const checkouts = [repo]
  for (let j = 1; j <= worktrees; j++) {
    const wt = join(work, `repo-${i}-wt-${j}`)
    git(repo, 'worktree', 'add', '-q', '-b', `fixture/r${i}-w${j}`, wt)
    checkouts.push(wt)
  }

  for (const cwd of checkouts) {
    const dir = join(projectsRoot, slugOf(cwd))
    mkdirSync(dir, { recursive: true })
    for (let s = 0; s < sessions; s++) {
      const id = randomUUID()
      const file = join(dir, `${id}.jsonl`)
      const ts = new Date(Date.now() - (s + 1) * 3600_000).toISOString()
      writeFileSync(
        file,
        JSON.stringify({
          type: 'user',
          sessionId: id,
          cwd,
          timestamp: ts,
          message: { role: 'user', content: `fixture session ${s} in ${cwd}` }
        }) + '\n'
      )
      appendFileSync(
        file,
        JSON.stringify({
          type: 'assistant',
          sessionId: id,
          cwd,
          timestamp: ts,
          message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }
        }) + '\n'
      )
    }
  }
}

writeFileSync(
  join(userdata, 'projects.json'),
  JSON.stringify({ version: 1, projects, hiddenPaths: [] }, null, 2)
)
writeFileSync(
  join(root, 'launch.env'),
  `HOME=${home}\nUSER_DATA_DIR=${userdata}\nFOLDERS=${repos + repos * worktrees}\nSESSIONS=${repos * (worktrees + 1) * sessions}\n`
)
console.log(
  JSON.stringify({
    root,
    repos,
    checkoutsPerRepo: worktrees + 1,
    transcripts: repos * (worktrees + 1) * sessions,
    launch: { HOME: home, userData: userdata }
  })
)
