/**
 * T545 F4: the Codex drift script, run against a fake `codex` (a shell script that serves the
 * committed 0.180.0 help pages and protocol schema). It runs only inside homes under `--out-dir`,
 * finds no drift against its own snapshot, files a break when a declared method leaves the schema,
 * and the scheduled workflow has its job. POSIX only: the fake is a shell script.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'
import { runCheck } from '../scripts/provider-drift/codex-drift'
import type { DriftIssue } from '../src/main/providers/contract/drift-report-core'

const FIXTURES = join(__dirname, 'fixtures/codex/0.180.0')
const posixOnly = process.platform === 'win32' ? describe.skip : describe

let dirs: string[] = []
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

function tmp(): string {
  const d = mkdtempSync(join(realTmpdir(), 'codex-drift-test-'))
  dirs.push(d)
  return d
}

interface Schema {
  oneOf: Array<{ properties: { method: { enum: string[] } } }>
}

/** A fake codex that serves the fixtures (after `edit`) and logs its HOME and CODEX_HOME. */
function fakeCodex(
  dir: string,
  opts: { version?: string; edit?: (schemaDir: string) => void } = {}
): { bin: string; log: string } {
  const log = join(dir, 'calls.log')
  const schema = join(dir, 'schema-src')
  cpSync(join(FIXTURES, 'schema'), schema, { recursive: true })
  opts.edit?.(schema)
  const version = opts.version
    ? `echo 'codex-cli ${opts.version}'`
    : `cat '${FIXTURES}/version.txt'`
  const bin = join(dir, 'codex')
  writeFileSync(
    bin,
    `#!/bin/sh
echo "$HOME|$CODEX_HOME|$*" >> '${log}'
case "$*" in
  --version) ${version} ;;
  --help) cat '${FIXTURES}/help.txt' ;;
  'app-server --help') cat '${FIXTURES}/help-app-server.txt' ;;
  'exec --help') cat '${FIXTURES}/help-exec.txt' ;;
  'resume --help') cat '${FIXTURES}/help-resume.txt' ;;
  'app-server generate-json-schema --out '*) cp -R '${schema}/.' "$4" ;;
  *) exit 2 ;;
esac
`
  )
  chmodSync(bin, 0o755)
  return { bin, log }
}

function editSchema(dir: string, file: string, edit: (schema: Schema) => void): void {
  const path = join(dir, file)
  const schema = JSON.parse(readFileSync(path, 'utf8')) as Schema
  edit(schema)
  writeFileSync(path, JSON.stringify(schema))
}

posixOnly('the Codex drift script', () => {
  it('finds no drift against its own snapshot and writes the report', () => {
    const dir = tmp()
    const out = join(dir, 'out')
    const { diff, issues } = runCheck({ bin: fakeCodex(dir).bin, outDir: out })
    expect(diff.removedDeclared).toEqual([])
    expect(issues).toEqual([])
    for (const f of ['surface.json', 'diff.json', 'summary.md', 'issues.json']) {
      expect(readFileSync(join(out, f), 'utf8').length, f).toBeGreaterThan(0)
    }
  })

  it('files one provider-break naming a declared method the schema dropped', () => {
    const dir = tmp()
    const { bin } = fakeCodex(dir, {
      version: '0.181.0',
      edit: (schema) =>
        editSchema(schema, 'ClientRequest.json', (s) => {
          s.oneOf = s.oneOf.filter((o) => o.properties.method.enum[0] !== 'thread/start')
        })
    })
    const { issues } = runCheck({ bin, outDir: join(dir, 'out') })
    const found = issues as DriftIssue[]
    expect(found.map((i) => i.label)).toEqual(['provider-break'])
    expect(found[0].body).toContain('`thread/start`')
  })

  it('files a new capability for a new notification', () => {
    const dir = tmp()
    const { bin } = fakeCodex(dir, {
      version: '0.181.0',
      edit: (schema) =>
        editSchema(schema, 'ServerNotification.json', (s) => {
          s.oneOf.push({ properties: { method: { enum: ['thread/forked'] } } })
        })
    })
    const { issues } = runCheck({ bin, outDir: join(dir, 'out') })
    const found = issues as DriftIssue[]
    expect(found.map((i) => i.label)).toEqual(['provider-new-capability'])
    expect(found[0].body).toContain('thread/forked')
  })

  it('runs every process with HOME and CODEX_HOME inside the out dir', () => {
    const dir = tmp()
    const { bin, log } = fakeCodex(dir)
    const out = join(dir, 'out')
    runCheck({ bin, outDir: out })
    const calls = readFileSync(log, 'utf8').trim().split('\n')
    expect(calls).toHaveLength(6)
    for (const line of calls) {
      const [home, codexHome] = line.split('|')
      expect(home).toBe(join(out, 'home'))
      expect(codexHome).toBe(join(out, 'codex-home'))
      expect(statSync(codexHome).isDirectory()).toBe(true)
    }
  })

  it('has its job in the scheduled workflow, reported and with no secret', () => {
    const yml = readFileSync(join(__dirname, '../.github/workflows/provider-drift.yml'), 'utf8')
    expect(yml).toMatch(/\n {2}probe-codex:\n/)
    expect(yml).toMatch(/needs: \[[^\]]*\bprobe-codex\b[^\]]*\]/)
    expect(yml).toContain('name: codex-drift')
    expect(yml).toContain('!${{ runner.temp }}/drift/codex-home')
    expect(yml).not.toContain('secrets.')
  })
})
