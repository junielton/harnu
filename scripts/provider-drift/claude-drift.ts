/**
 * Claude Code's drift watcher, the script half (T545 C7, spec §5.11 layer 3). Run with vite-node:
 *
 *   # Record the surface of an installed CLI (refreshes the contract's snapshot):
 *   npx vite-node scripts/provider-drift/claude-drift.ts -- capture \
 *     --bin "$(command -v claude)" --sdk <agent-sdk package dir> \
 *     --out src/main/providers/claude/contract/surface.json
 *
 *   # Compare an installed CLI with the snapshot (what the scheduled workflow runs):
 *   npx vite-node scripts/provider-drift/claude-drift.ts -- check \
 *     --bin <claude> --sdk <agent-sdk package dir> --out-dir <dir> [--run-url <url>]
 *
 * `check` writes `<out-dir>/surface.json` (the latest surface), `diff.json`, `summary.md` and
 * `issues.json` (what to file: zero, one or two issues), and exits 0 whatever it finds: drift is
 * a report, never a failed run. It exits non-zero only when it cannot read the CLI at all.
 *
 * The CLI runs with an empty temporary HOME and the auto-updater off, so it reads no account,
 * no settings and no credentials, and the surface matches what a logged-out machine sees. No
 * secret is read or needed.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CLAUDE_SURFACE_SUBCOMMANDS } from '../../src/main/providers/claude/contract/contract'
import { driftIssues, driftSummary } from '../../src/main/providers/claude/contract/drift-report'
import {
  buildSurface,
  diffSurface,
  parseHookEvents,
  type ClaudeSurface
} from '../../src/main/providers/claude/contract/surface'
import { parseClaudeVersion } from '../../src/main/claude-cli-version'

const SNAPSHOT = resolve(__dirname, '../../src/main/providers/claude/contract/surface.json')

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

function runClaude(bin: string, args: string[], home: string): string {
  return execFileSync(bin, args, {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      HOME: home,
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      // A fixed width, so commander wraps the same way on every machine.
      COLUMNS: '80'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

export function readHookEvents(sdkDir: string | undefined): {
  events: string[] | null
  source: string | null
} {
  if (!sdkDir) return { events: null, source: null }
  // A later SDK may move or rename its files. The hook list is then "not compared" (as with no
  // SDK at all), so the CLI's own drift is still reported instead of the whole run failing.
  let label = sdkDir
  try {
    const pkg = JSON.parse(readFileSync(join(sdkDir, 'package.json'), 'utf8')) as {
      name?: string
      version?: string
      claudeCodeVersion?: string
    }
    label = `${pkg.name}@${pkg.version}`
    const events = parseHookEvents(readFileSync(join(sdkDir, 'sdk.d.ts'), 'utf8'))
    return {
      events,
      source: `${label} (claudeCodeVersion ${pkg.claudeCodeVersion ?? 'unknown'})`
    }
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err)
    console.warn(`Could not read the Agent SDK's hook list: ${why}`)
    return { events: null, source: `${label} (hook list unreadable: ${why})` }
  }
}

function readSurface(bin: string, sdkDir: string | undefined): ClaudeSurface {
  const home = mkdtempSync(join(tmpdir(), 'harnu-drift-home-'))
  try {
    const version = parseClaudeVersion(runClaude(bin, ['--version'], home))
    if (!version) throw new Error('`claude --version` printed no version')
    const v = `${version.major}.${version.minor}.${version.patch}${version.prerelease ? `-${version.prerelease}` : ''}`
    const subcommandHelp: Record<string, string> = {}
    for (const sub of CLAUDE_SURFACE_SUBCOMMANDS) {
      subcommandHelp[sub] = runClaude(bin, [sub, '--help'], home)
    }
    const hooks = readHookEvents(sdkDir)
    const surface = buildSurface({
      version: v,
      topHelp: runClaude(bin, ['--help'], home),
      subcommandHelp,
      hookEvents: hooks.events,
      hookEventsSource: hooks.source
    })
    if (surface.options.length === 0) throw new Error('`claude --help` listed no options')
    return surface
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

function main(argv: string[]): void {
  const mode = argv.find((a) => a === 'capture' || a === 'check')
  const bin = arg(argv, '--bin')
  if (!mode || !bin) {
    console.error('usage: claude-drift.ts capture|check --bin <claude> [--sdk <dir>] ...')
    process.exit(2)
  }
  const surface = readSurface(bin, arg(argv, '--sdk'))

  if (mode === 'capture') {
    writeFileSync(arg(argv, '--out') ?? SNAPSHOT, json(surface))
    console.log(`Recorded the surface of Claude Code ${surface.version}.`)
    return
  }

  const outDir = arg(argv, '--out-dir')
  if (!outDir) {
    console.error('check needs --out-dir')
    process.exit(2)
  }
  mkdirSync(outDir, { recursive: true })
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as ClaudeSurface
  const diff = diffSurface(snapshot, surface)
  const issues = diffIssuesFor(diff, arg(argv, '--run-url'))
  writeFileSync(join(outDir, 'surface.json'), json(surface))
  writeFileSync(join(outDir, 'diff.json'), json(diff))
  writeFileSync(join(outDir, 'summary.md'), driftSummary(diff, surface.hookEventsSource))
  writeFileSync(join(outDir, 'issues.json'), json(issues))
  console.log(
    `Claude Code ${surface.version}: ${diff.removedDeclared.length} declared item(s) gone, ` +
      `${issues.length} issue(s) to file.`
  )
}

function diffIssuesFor(diff: ReturnType<typeof diffSurface>, runUrl?: string) {
  // The snapshot's own version has nothing to report against itself.
  return diff.from === diff.to && diff.removedDeclared.length === 0 ? [] : driftIssues(diff, runUrl)
}

// Imported by its test, where it must not run.
if (!process.env.VITEST) main(process.argv.slice(2))
