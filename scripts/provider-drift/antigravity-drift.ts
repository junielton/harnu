/**
 * Antigravity CLI's drift watcher, the script half (T545 E2, spec §5.11 layer 3, plan D-9). Run
 * with vite-node:
 *
 *   # Record the surface of an installed CLI (refreshes the contract's snapshot):
 *   npx vite-node scripts/provider-drift/antigravity-drift.ts -- capture \
 *     --bin "$HOME/.local/bin/agy" --out src/main/providers/antigravity/contract/surface.json \
 *     [--settings-schema <downloaded settings.json schema>]
 *
 *   # Compare an installed CLI with the snapshot (what the scheduled workflow runs):
 *   npx vite-node scripts/provider-drift/antigravity-drift.ts -- check \
 *     --bin <agy> --out-dir <dir> [--run-url <url>] \
 *     [--installer-url <url> --installer-script <downloaded install.sh>] \
 *     [--settings-schema <downloaded settings.json schema>]
 *
 * `check` writes `<out-dir>/surface.json`, `diff.json`, `summary.md`, `issues.json`,
 * `install.json` (the installer's URL and SHA256, the binary's SHA256 and the version) and
 * `changelog.txt` (`agy changelog`, raw: the behaviour changes a surface diff cannot see).
 * `summary.md` also quotes the notes newer than the snapshot that name what the contract relies on.
 * It exits
 * 0 whatever drift it finds; it exits non-zero only when it cannot read the CLI at all.
 *
 * `agy` replaces its own binary in place in the background (E0, P-13), so the script runs a COPY in
 * a scratch folder: an update can only change the copy. It runs with an empty environment apart
 * from a scratch HOME (and XDG folders) and PATH, stdin closed and a 20 s limit, so it reads no
 * account and never touches the real `~/.gemini`. Help, version and changelog run signed out (E0,
 * P-1). No secret is read or needed. `agy`'s help names no hook list, so hook events are never
 * compared.
 *
 * Its help lists no settings keys either: they are the top-level properties of the vendor's schema
 * (T545 E7, plan E7-3), which the workflow downloads. A schema that was not downloaded or cannot be
 * read leaves `configKeys` null and adds one line to `summary.md`; it never fails the run.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { changelogSince } from '../../src/main/providers/antigravity/contract/changelog'
import {
  ANTIGRAVITY_DECLARED_FLAGS,
  ANTIGRAVITY_SURFACE_SUBCOMMANDS
} from '../../src/main/providers/antigravity/contract/contract'
import { antigravityDrift } from '../../src/main/providers/antigravity/contract/drift-report'
import {
  buildAntigravitySurface,
  diffAntigravitySurface,
  type AntigravitySurface
} from '../../src/main/providers/antigravity/contract/surface'
import { parseAntigravitySettingsSchema } from '../../src/main/providers/antigravity/contract/settings-schema'
import { parseAntigravityVersion } from '../../src/main/providers/antigravity/version'

const SNAPSHOT = resolve(__dirname, '../../src/main/providers/antigravity/contract/surface.json')

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

/** A scratch home and a copy of `bin` inside it. `dispose` removes both. */
function sandbox(bin: string): { home: string; agy: string; dispose: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'harnu-drift-agy-'))
  const dir = join(home, 'bin')
  mkdirSync(dir)
  const agy = join(dir, basename(bin))
  copyFileSync(bin, agy)
  chmodSync(agy, 0o755)
  return { home, agy, dispose: () => rmSync(home, { recursive: true, force: true }) }
}

/**
 * stdout and stderr together: `agy` is a Go CLI, and Go's flag package prints `--help` on stderr
 * (run 49031353824 read an empty stdout and found no options). A non-zero exit still throws.
 */
function runAgy(agy: string, args: string[], home: string): string {
  const r = spawnSync(agy, args, {
    encoding: 'utf8',
    timeout: 20_000,
    env: {
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_CACHE_HOME: join(home, '.cache'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_STATE_HOME: join(home, '.local', 'state'),
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      COLUMNS: '80'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  if (r.error) throw r.error
  if (r.status !== 0) {
    const why = r.signal ? `signal ${r.signal}` : `exit ${r.status}`
    throw new Error(`\`agy ${args.join(' ')}\` failed (${why}): ${r.stderr.trim().slice(0, 500)}`)
  }
  return r.stdout + r.stderr
}

/** The downloaded schema's text, or why its keys cannot be read. Never throws. */
function readSchema(path: string | undefined): { text?: string; unread: string | null } {
  let text: string
  try {
    if (!path) throw new Error('no schema')
    text = readFileSync(path, 'utf8')
  } catch {
    return { unread: 'not downloaded' }
  }
  if (parseAntigravitySettingsSchema(text)) return { text, unread: null }
  try {
    JSON.parse(text)
  } catch {
    return { text, unread: 'not JSON' }
  }
  return { text, unread: 'no properties' }
}

/** The surface and the changelog of `bin`. Throws when the CLI cannot be read. */
export function readAntigravity(
  bin: string,
  settingsSchema?: string
): { surface: AntigravitySurface; changelog: string } {
  const box = sandbox(bin)
  try {
    const version = parseAntigravityVersion(runAgy(box.agy, ['--version'], box.home))
    if (!version) throw new Error('`agy --version` printed no version')
    const subcommandHelp: Record<string, string> = {}
    for (const sub of ANTIGRAVITY_SURFACE_SUBCOMMANDS) {
      subcommandHelp[sub] = runAgy(box.agy, [sub, '--help'], box.home)
    }
    const surface = buildAntigravitySurface({
      version,
      topHelp: runAgy(box.agy, ['--help'], box.home),
      subcommandHelp,
      settingsSchema
    })
    if (surface.options.length === 0) throw new Error('`agy --help` listed no options')
    for (const sub of ANTIGRAVITY_SURFACE_SUBCOMMANDS) {
      // A page that parses to nothing is a changed layout or a wrong invocation, not a release that
      // dropped every subcommand: say so instead of filing a break.
      if ((surface.commands[sub] ?? []).length === 0) {
        throw new Error(`\`agy ${sub} --help\` listed no subcommands`)
      }
    }
    let changelog = ''
    try {
      changelog = runAgy(box.agy, ['changelog'], box.home)
    } catch (e) {
      changelog = `agy changelog failed: ${e instanceof Error ? e.message : String(e)}\n`
    }
    return { surface, changelog }
  } finally {
    box.dispose()
  }
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export interface InstallRecord {
  version: string
  binarySha256: string
  installerUrl: string | null
  installerSha256: string | null
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

/** A release note naming one of these may change what Harnu's contract relies on (T545 E6). */
const CONTRACT_TERMS = [
  'hook',
  'permission',
  'settings.json',
  '--settings',
  'decision',
  ...ANTIGRAVITY_DECLARED_FLAGS.map((f) => f.flag)
]
const NOTE_CAP = 400

/** The summary's release-notes section, or '' when no newer note names a contract term. */
function releaseNotes(changelog: string, from: string): string {
  const since = changelogSince(changelog, from, CONTRACT_TERMS)
  if (since.length === 0) return ''
  const cut = (l: string): string => (l.length > NOTE_CAP ? `${l.slice(0, NOTE_CAP - 1)}…` : l)
  const sections = since.map(
    (s) => `### ${s.version}\n\n${s.lines.map((l) => `- ${cut(l)}`).join('\n')}\n`
  )
  return `\n## Release notes since ${from} that may change Harnu's contract\n\n${sections.join('\n')}`
}

/** `check`: compare `bin` with the snapshot and write the report into `outDir`. */
export function runCheck(opts: {
  bin: string
  outDir: string
  runUrl?: string
  installerUrl?: string
  installerScript?: string
  settingsSchema?: string
  snapshotPath?: string
}): { diff: ReturnType<typeof diffAntigravitySurface>; issues: unknown[] } {
  const schema = readSchema(opts.settingsSchema)
  const { surface, changelog } = readAntigravity(opts.bin, schema.text)
  mkdirSync(opts.outDir, { recursive: true })
  const snapshot = JSON.parse(
    readFileSync(opts.snapshotPath ?? SNAPSHOT, 'utf8')
  ) as AntigravitySurface
  const diff = diffAntigravitySurface(snapshot, surface)
  const issues =
    diff.from === diff.to && diff.removedDeclared.length === 0
      ? []
      : antigravityDrift.driftIssues(diff, opts.runUrl)
  const install: InstallRecord = {
    version: surface.version,
    binarySha256: sha256(opts.bin),
    installerUrl: opts.installerUrl ?? null,
    installerSha256: opts.installerScript ? sha256(opts.installerScript) : null
  }
  writeFileSync(join(opts.outDir, 'surface.json'), json(surface))
  writeFileSync(join(opts.outDir, 'diff.json'), json(diff))
  writeFileSync(join(opts.outDir, 'install.json'), json(install))
  writeFileSync(join(opts.outDir, 'changelog.txt'), changelog)
  const unread = schema.unread
    ? `\nThe settings schema could not be read (${schema.unread}), so config keys were not compared.\n`
    : ''
  writeFileSync(
    join(opts.outDir, 'summary.md'),
    antigravityDrift.driftSummary(diff, null) + unread + releaseNotes(changelog, snapshot.version)
  )
  writeFileSync(join(opts.outDir, 'issues.json'), json(issues))
  return { diff, issues }
}

function main(argv: string[]): void {
  const mode = argv.find((a) => a === 'capture' || a === 'check')
  const bin = arg(argv, '--bin')
  if (!mode || !bin) {
    console.error('usage: antigravity-drift.ts capture|check --bin <agy> ...')
    process.exit(2)
  }

  if (mode === 'capture') {
    const schema = readSchema(arg(argv, '--settings-schema'))
    if (schema.unread) console.log(`Settings schema ${schema.unread}: no config keys recorded.`)
    const { surface } = readAntigravity(bin, schema.text)
    writeFileSync(arg(argv, '--out') ?? SNAPSHOT, json(surface))
    console.log(`Recorded the surface of Antigravity CLI ${surface.version}.`)
    return
  }

  const outDir = arg(argv, '--out-dir')
  if (!outDir) {
    console.error('check needs --out-dir')
    process.exit(2)
  }
  const { diff, issues } = runCheck({
    bin,
    outDir,
    runUrl: arg(argv, '--run-url'),
    installerUrl: arg(argv, '--installer-url'),
    installerScript: arg(argv, '--installer-script'),
    settingsSchema: arg(argv, '--settings-schema')
  })
  console.log(
    `Antigravity CLI ${diff.to}: ${diff.removedDeclared.length} declared item(s) gone, ` +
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
