/**
 * Codex CLI's drift watcher, the script half (T545 F4, spec §5.11 layer 3). Run with vite-node:
 *
 *   npx vite-node scripts/provider-drift/codex-drift.ts -- check \
 *     --bin <codex> --out-dir <dir> [--run-url <url>]
 *
 * `check` reads `--version`, the help pages and the app-server's own protocol schema
 * (`app-server generate-json-schema`), and writes `<out-dir>/surface.json`, `diff.json`,
 * `summary.md` and `issues.json`. It exits 0 whatever drift it finds; it exits non-zero only when
 * it cannot read the CLI at all.
 *
 * Codex writes under its home even for `--version`, so every process gets `HOME` and `CODEX_HOME`
 * inside `--out-dir` and nothing else but `PATH`: it reads no account and never touches the real
 * `~/.codex`. No secret is read or needed.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { CODEX_SURFACE_SUBCOMMANDS } from '../../src/main/providers/codex/contract/contract'
import { codexDrift } from '../../src/main/providers/codex/contract/drift-report'
import {
  buildCodexSurface,
  diffCodexSurface,
  type CodexSurface
} from '../../src/main/providers/codex/contract/surface'
import { parseCodexVersion } from '../../src/main/providers/codex/version'

const SNAPSHOT = resolve(__dirname, '../../src/main/providers/codex/contract/surface.json')

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

/** The surface of `bin`, read with both homes under `outDir`. Throws when the CLI cannot be read. */
export function readCodex(bin: string, outDir: string): CodexSurface {
  const home = join(outDir, 'home')
  const codexHome = join(outDir, 'codex-home')
  const schemaDir = join(outDir, 'schema')
  for (const dir of [home, codexHome, schemaDir]) mkdirSync(dir, { recursive: true })

  const run = (args: string[]): string => {
    const r = spawnSync(bin, args, {
      encoding: 'utf8',
      cwd: home,
      timeout: 60_000,
      env: {
        HOME: home,
        CODEX_HOME: codexHome,
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        COLUMNS: '80'
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    if (r.error) throw r.error
    if (r.status !== 0) {
      const why = r.signal ? `signal ${r.signal}` : `exit ${r.status}`
      throw new Error(
        `\`codex ${args.join(' ')}\` failed (${why}): ${r.stderr.trim().slice(0, 500)}`
      )
    }
    return r.stdout
  }
  const schema = (file: string): unknown =>
    JSON.parse(readFileSync(join(schemaDir, file), 'utf8')) as unknown

  const version = parseCodexVersion(run(['--version']))
  if (!version) throw new Error('`codex --version` printed no version')
  const topHelp = run(['--help'])
  const subcommandHelp: Record<string, string> = {}
  for (const sub of CODEX_SURFACE_SUBCOMMANDS) subcommandHelp[sub] = run([sub, '--help'])
  run(['app-server', 'generate-json-schema', '--out', schemaDir])
  const surface = buildCodexSurface({
    version,
    topHelp,
    subcommandHelp,
    schema: {
      clientRequests: schema('ClientRequest.json'),
      serverRequests: schema('ServerRequest.json'),
      notifications: schema('ServerNotification.json')
    }
  })
  // A page that parses to nothing is a changed layout, not a release that dropped everything: say
  // so instead of filing a break.
  if (surface.options.length === 0) throw new Error('`codex --help` listed no options')
  for (const sub of ['', 'app-server']) {
    if ((surface.commands[sub] ?? []).length === 0) {
      throw new Error(`\`codex ${sub ? `${sub} ` : ''}--help\` listed no subcommands`)
    }
  }
  return surface
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

/** `check`: compare `bin` with the snapshot and write the report into `outDir`. */
export function runCheck(opts: {
  bin: string
  outDir: string
  runUrl?: string
  snapshotPath?: string
}): { diff: ReturnType<typeof diffCodexSurface>; issues: unknown[] } {
  const outDir = resolve(opts.outDir)
  const surface = readCodex(resolve(opts.bin), outDir)
  const snapshot = JSON.parse(readFileSync(opts.snapshotPath ?? SNAPSHOT, 'utf8')) as CodexSurface
  const diff = diffCodexSurface(snapshot, surface)
  const issues =
    diff.from === diff.to && diff.removedDeclared.length === 0
      ? []
      : codexDrift.driftIssues(diff, opts.runUrl)
  writeFileSync(join(outDir, 'surface.json'), json(surface))
  writeFileSync(join(outDir, 'diff.json'), json(diff))
  writeFileSync(join(outDir, 'summary.md'), codexDrift.driftSummary(diff, null))
  writeFileSync(join(outDir, 'issues.json'), json(issues))
  return { diff, issues }
}

function main(argv: string[]): void {
  const bin = arg(argv, '--bin')
  const outDir = arg(argv, '--out-dir')
  if (!argv.includes('check') || !bin || !outDir) {
    console.error('usage: codex-drift.ts check --bin <codex> --out-dir <dir> [--run-url <url>]')
    process.exit(2)
  }
  const { diff, issues } = runCheck({ bin, outDir, runUrl: arg(argv, '--run-url') })
  console.log(
    `Codex CLI ${diff.to}: ${diff.removedDeclared.length} declared item(s) gone, ` +
      `${issues.length} issue(s) to file.`
  )
}

// Imported by a test, where it must not run.
if (!process.env.VITEST) {
  try {
    main(process.argv.slice(2))
  } catch (e: unknown) {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  }
}
