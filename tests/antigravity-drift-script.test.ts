/**
 * T545 E2 (plan D-9): the Antigravity drift script, run against a fake `agy` (a shell script that
 * serves the committed 1.6.2 help pages). It runs a copy of the binary under a scratch HOME, writes
 * the report with the installer's and the binary's SHA256, saves the changelog, finds no drift
 * against its own snapshot, and refuses to report when a help page parses to nothing.
 * POSIX only: the fake is a shell script.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { runCheck } from '../scripts/provider-drift/antigravity-drift'

const FIXTURES = join(__dirname, 'fixtures/antigravity/1.6.2')
const posixOnly = process.platform === 'win32' ? describe.skip : describe

let dirs: string[] = []
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

function tmp(): string {
  const d = mkdtempSync(join(realTmpdir(), 'agy-drift-test-'))
  dirs.push(d)
  return d
}

/** A fake agy that serves the fixtures and logs where it ran from and its HOME. */
function fakeAgy(
  dir: string,
  opts: { pluginHelp?: string; helpToStderr?: boolean; changelog?: string } = {}
): { bin: string; log: string } {
  const log = join(dir, 'calls.log')
  // Go's flag package prints usage on stderr: run 49031353824 read an empty `--help` from stdout.
  const err = opts.helpToStderr ? ' >&2' : ''
  const plugin = opts.pluginHelp ?? `cat '${FIXTURES}/help-plugin.txt'${err}`
  const changelog = opts.changelog
    ? `cat '${opts.changelog}'`
    : "echo '## 1.5.30'; echo 'A PreToolUse hook that exits 0 with {} now defaults to allow.'"
  const bin = join(dir, 'agy')
  writeFileSync(
    bin,
    `#!/bin/sh
echo "$0|$HOME|$*" >> '${log}'
case "$1" in
  --version) cat '${FIXTURES}/version.txt' ;;
  --help) cat '${FIXTURES}/help.txt'${err} ;;
  plugin) ${plugin} ;;
  mcp) cat '${FIXTURES}/help-mcp.txt'${err} ;;
  conversations) cat '${FIXTURES}/help-conversations.txt'${err} ;;
  changelog) ${changelog} ;;
  *) exit 2 ;;
esac
`
  )
  chmodSync(bin, 0o755)
  return { bin, log }
}

posixOnly('the Antigravity drift script', () => {
  it('finds no drift against its own snapshot and writes the full report', () => {
    const dir = tmp()
    const { bin } = fakeAgy(dir)
    const installer = join(dir, 'install.sh')
    writeFileSync(installer, '#!/bin/sh\necho install\n')
    const out = join(dir, 'out')
    const { diff, issues } = runCheck({
      bin,
      outDir: out,
      installerUrl: 'https://antigravity.google/cli/install.sh',
      installerScript: installer
    })
    expect(diff.removedDeclared).toEqual([])
    expect(issues).toEqual([])

    const install = JSON.parse(readFileSync(join(out, 'install.json'), 'utf8'))
    const hash = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex')
    expect(install).toEqual({
      version: '1.6.2',
      binarySha256: hash(bin),
      installerUrl: 'https://antigravity.google/cli/install.sh',
      installerSha256: hash(installer)
    })
    expect(readFileSync(join(out, 'changelog.txt'), 'utf8')).toContain('## 1.5.30')
    for (const f of ['surface.json', 'diff.json', 'summary.md', 'issues.json']) {
      expect(readFileSync(join(out, f), 'utf8').length, f).toBeGreaterThan(0)
    }
  })

  it('runs a copy of the binary under a scratch HOME, never the real one', () => {
    const dir = tmp()
    const { bin, log } = fakeAgy(dir)
    runCheck({ bin, outDir: join(dir, 'out') })
    const calls = readFileSync(log, 'utf8').trim().split('\n')
    expect(calls.length).toBeGreaterThan(0)
    for (const line of calls) {
      const [self, home] = line.split('|')
      expect(self).not.toBe(bin)
      expect(self.startsWith(home)).toBe(true)
      expect(home).not.toBe(process.env.HOME)
    }
    expect(calls.map((l) => l.split('|')[2])).toEqual(
      expect.arrayContaining(['--version', '--help', 'plugin --help', 'changelog'])
    )
  })

  it('records no installer when none was given', () => {
    const dir = tmp()
    const { bin } = fakeAgy(dir)
    runCheck({ bin, outDir: join(dir, 'out') })
    const install = JSON.parse(readFileSync(join(dir, 'out', 'install.json'), 'utf8'))
    expect(install).toMatchObject({ installerUrl: null, installerSha256: null })
  })

  it('reads help printed on stderr, as a Go CLI prints its usage', () => {
    const dir = tmp()
    const { bin } = fakeAgy(dir, { helpToStderr: true })
    const { diff, issues } = runCheck({ bin, outDir: join(dir, 'out') })
    expect(diff.removedDeclared).toEqual([])
    expect(issues).toEqual([])
  })

  it('quotes the release notes since the snapshot that may change the contract (T545 E6)', () => {
    const dir = tmp()
    const { bin } = fakeAgy(dir, {
      changelog: join(__dirname, 'fixtures/antigravity/changelog-1.6.1-excerpt.txt')
    })
    const out = join(dir, 'out')
    // The excerpt ends at 1.6.1, so the notes are quoted against a snapshot taken on 1.5.30.
    const older = join(dir, 'surface-1.5.30.json')
    const committed = join(__dirname, '../src/main/providers/antigravity/contract/surface.json')
    writeFileSync(
      older,
      JSON.stringify({ ...JSON.parse(readFileSync(committed, 'utf8')), version: '1.5.30' })
    )
    runCheck({ bin, outDir: out, snapshotPath: older })
    const summary = readFileSync(join(out, 'summary.md'), 'utf8')
    expect(summary).toContain("## Release notes since 1.5.30 that may change Harnu's contract")
    expect(summary).toContain('### 1.6.1')
    expect(summary).toContain('- Added support for loading Agent Plugins 1.1.0 plugins')
    expect(summary).not.toContain('### 1.5.30')
    const bullets = summary.slice(summary.indexOf('## Release notes since')).split('\n')
    const long = bullets.filter((l) => l.startsWith('- ') && l.length > 402)
    expect(long).toEqual([])
    expect(bullets.some((l) => l.endsWith('…'))).toBe(true)
  })

  it('appends nothing when no release note is newer than the snapshot', () => {
    const dir = tmp()
    const { bin } = fakeAgy(dir)
    runCheck({ bin, outDir: join(dir, 'out') })
    expect(readFileSync(join(dir, 'out', 'summary.md'), 'utf8')).not.toContain('Release notes')
  })

  it('fails loudly when a subcommand page parses to nothing', () => {
    const dir = tmp()
    const { bin } = fakeAgy(dir, { pluginHelp: "echo 'nothing here'" })
    expect(() => runCheck({ bin, outDir: join(dir, 'out') })).toThrow(
      /agy plugin --help` listed no subcommands/
    )
  })

  describe('the settings schema (T545 E7)', () => {
    const SCHEMA = join(__dirname, 'fixtures/antigravity/settings-schema-v1.json')

    function run(settingsSchema?: string): { summary: string; keys: unknown; issues: unknown[] } {
      const dir = tmp()
      const { bin } = fakeAgy(dir)
      const out = join(dir, 'out')
      const { issues } = runCheck({ bin, outDir: out, settingsSchema })
      return {
        summary: readFileSync(join(out, 'summary.md'), 'utf8'),
        keys: JSON.parse(readFileSync(join(out, 'surface.json'), 'utf8')).configKeys,
        issues
      }
    }

    it('records its keys and finds no drift', () => {
      const { summary, keys, issues } = run(SCHEMA)
      expect(keys).toHaveLength(42)
      expect(issues).toEqual([])
      expect(summary).not.toContain('could not be read')
    })

    it.each([
      ['<html>', 'not JSON'],
      ['{}', 'no properties']
    ])('says why %j was not compared, without failing', (body, reason) => {
      const file = join(tmp(), 'schema.json')
      writeFileSync(file, body)
      const { summary, keys, issues } = run(file)
      expect(keys).toBeNull()
      expect(issues).toEqual([])
      expect(summary).toContain(
        `The settings schema could not be read (${reason}), so config keys were not compared.`
      )
    })

    it.each([undefined, '/nowhere/schema.json'])('says %s was not downloaded', (path) => {
      expect(run(path).summary).toContain('could not be read (not downloaded)')
    })
  })
})
