/**
 * Copilot CLI's drift watcher, the script half (T545 D1, spec §5.11 layer 3). Run with vite-node:
 *
 *   # Record the surface of an installed CLI (refreshes the contract's snapshot):
 *   npx vite-node scripts/provider-drift/copilot-drift.ts -- capture \
 *     --bin "$(command -v copilot)" --out src/main/providers/copilot/contract/surface.json
 *
 *   # Compare an installed CLI with the snapshot (what the scheduled workflow runs):
 *   npx vite-node scripts/provider-drift/copilot-drift.ts -- check \
 *     --bin <copilot> --out-dir <dir> [--run-url <url>]
 *
 * `check` writes `<out-dir>/surface.json`, `diff.json`, `summary.md` and `issues.json`, and exits 0
 * whatever it finds: drift is a report, never a failed run. It exits non-zero only when it cannot
 * read the CLI at all.
 *
 * The CLI runs with an empty temporary HOME and COPILOT_HOME and the auto-updater off, so it reads
 * no account, no settings and no credentials (the user's `~/.copilot` is never touched), and the
 * surface matches what a logged-out machine sees. No secret is read or needed. Copilot's help names
 * no hook list, so hook events are never compared.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { COPILOT_SURFACE_SUBCOMMANDS } from '../../src/main/providers/copilot/contract/contract'
import { copilotDrift } from '../../src/main/providers/copilot/contract/drift-report'
import {
  buildCopilotSurface,
  diffCopilotSurface,
  type CopilotSurface
} from '../../src/main/providers/copilot/contract/surface'
import { parseCopilotVersion } from '../../src/main/providers/copilot/version'

const SNAPSHOT = resolve(__dirname, '../../src/main/providers/copilot/contract/surface.json')

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

function runCopilot(bin: string, args: string[], home: string): string {
  return execFileSync(bin, args, {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      HOME: home,
      COPILOT_HOME: join(home, '.copilot'),
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      COPILOT_AUTO_UPDATE: 'false',
      // A fixed width, so the help wraps the same way on every machine.
      COLUMNS: '80'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function readSurface(bin: string): CopilotSurface {
  const home = mkdtempSync(join(tmpdir(), 'harnu-drift-home-'))
  try {
    const version = parseCopilotVersion(runCopilot(bin, ['--version'], home))
    if (!version) throw new Error('`copilot --version` printed no version')
    const subcommandHelp: Record<string, string> = {}
    for (const sub of COPILOT_SURFACE_SUBCOMMANDS) {
      subcommandHelp[sub] = runCopilot(bin, [sub, '--help'], home)
    }
    const surface = buildCopilotSurface({
      version,
      topHelp: runCopilot(bin, ['--help'], home),
      subcommandHelp
    })
    if (surface.options.length === 0) throw new Error('`copilot --help` listed no options')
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
    console.error('usage: copilot-drift.ts capture|check --bin <copilot> ...')
    process.exit(2)
  }
  const surface = readSurface(bin)

  if (mode === 'capture') {
    writeFileSync(arg(argv, '--out') ?? SNAPSHOT, json(surface))
    console.log(`Recorded the surface of Copilot CLI ${surface.version}.`)
    return
  }

  const outDir = arg(argv, '--out-dir')
  if (!outDir) {
    console.error('check needs --out-dir')
    process.exit(2)
  }
  mkdirSync(outDir, { recursive: true })
  const snapshot = JSON.parse(readFileSync(SNAPSHOT, 'utf8')) as CopilotSurface
  const diff = diffCopilotSurface(snapshot, surface)
  const issues =
    diff.from === diff.to && diff.removedDeclared.length === 0
      ? []
      : copilotDrift.driftIssues(diff, arg(argv, '--run-url'))
  writeFileSync(join(outDir, 'surface.json'), json(surface))
  writeFileSync(join(outDir, 'diff.json'), json(diff))
  writeFileSync(join(outDir, 'summary.md'), copilotDrift.driftSummary(diff, null))
  writeFileSync(join(outDir, 'issues.json'), json(issues))
  console.log(
    `Copilot CLI ${surface.version}: ${diff.removedDeclared.length} declared item(s) gone, ` +
      `${issues.length} issue(s) to file.`
  )
}

// Imported by a test, where it must not run.
if (!process.env.VITEST) main(process.argv.slice(2))
