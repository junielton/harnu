/**
 * T545 E7 on E6: the config tab is read-only on an untested Antigravity version. The real adapter,
 * probe, registry and writer run over a temp HOME; only the CLI is faked, so no `agy` runs. `agy`
 * replaces its own binary while Harnu runs (E0, P-13), so the version that counts is the one
 * installed when the tab reads or writes, not the one seen at startup.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync, realpathSync } = require('node:fs') as typeof import('node:fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { join } = require('node:path') as typeof import('node:path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir: osTmp } = require('node:os') as typeof import('node:os')
  // The config file's path comes from HOME (USERPROFILE on Windows) when the adapter module loads.
  const home = mkdtempSync(join(realpathSync(osTmp()), 'harnu-agy-home-'))
  const previousHome = process.env.HOME
  const previousProfile = process.env.USERPROFILE
  process.env.HOME = home
  process.env.USERPROFILE = home
  return { home, previousHome, previousProfile }
})
vi.mock('electron', () => ({
  app: { getPath: (): string => join(realTmpdir(), 'harnu-ud') },
  ipcMain: { handle: (): void => {} }
}))

import { patchClientSettings, readClientSettings } from '../src/main/claude-settings-ipc'
import { loadExperimentalClients } from '../src/main/experimental-clients'
import {
  probeManifest,
  registerFactoryForTests,
  resetAdaptersForTests
} from '../src/main/adapter-registry'
import {
  ANTIGRAVITY_CLIENT_STATICS,
  ANTIGRAVITY_MANIFEST_DEFAULTS,
  createAntigravityAdapter
} from '../src/main/providers/antigravity/adapter'

const HELP = readFileSync(join(__dirname, 'fixtures/antigravity/1.6.1/help.txt'), 'utf8')
const FILE = join(h.home, '.gemini', 'antigravity-cli', 'settings.json')
const BEFORE = '{\n  // keep me\n  "verbosity": "low",\n  "trustedWorkspaces": ["/w"]\n}\n'

let installed = '1.5.30'
// How the CLI can go missing while Harnu runs: no path, no stat, or no answer to `--version`.
const cli = { found: true, statable: true, answers: true }
let remove: (() => void) | null = null

/** Harnu starts with `version` installed: the client is on and has been probed once. */
async function startWith(version: string): Promise<void> {
  installed = version
  mkdirSync(join(h.home, '.gemini', 'antigravity-cli'), { recursive: true })
  writeFileSync(FILE, BEFORE)
  let cache: string | null = null
  remove = registerFactoryForTests('antigravity', {
    experimental: true,
    statics: ANTIGRAVITY_CLIENT_STATICS,
    defaults: ANTIGRAVITY_MANIFEST_DEFAULTS,
    make: () =>
      createAntigravityAdapter({
        prober: {
          resolveCommand: async () => (cli.found ? '/u/.local/bin/agy' : null),
          // A self-update replaces the file at the same path, so only its stamp moves.
          stamp: async (bin) => (cli.statable ? `${bin}|${installed}|${cli.answers}` : null),
          readVersion: async () => (cli.answers ? installed : null),
          runHelp: async () => HELP,
          store: {
            read: async () => cache,
            write: async (t) => {
              cache = t
            }
          }
        },
        log: () => {}
      })
  })
  await loadExperimentalClients(async () => ['antigravity'], {})
  await probeManifest('antigravity')
}

afterEach(() => {
  Object.assign(cli, { found: true, statable: true, answers: true })
  remove?.()
  remove = null
  resetAdaptersForTests()
})

afterAll(() => {
  process.env.HOME = h.previousHome
  if (h.previousProfile === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = h.previousProfile
})

const edit = (): ReturnType<typeof patchClientSettings> =>
  patchClientSettings('antigravity', { set: { verbosity: 'high' } })

describe('the Antigravity config tab and the tested range', () => {
  it('edits one key on the tested version and keeps every other byte', async () => {
    await startWith('1.5.30')
    expect(await readClientSettings('antigravity')).toMatchObject({ path: FILE, readOnly: false })
    expect((await edit()).ok).toBe(true)
    expect(readFileSync(FILE, 'utf8')).toBe(BEFORE.replace('"low"', '"high"'))
  })

  it('refuses the edit when an untested 1.7.0 is installed at startup', async () => {
    await startWith('1.7.0')
    expect((await readClientSettings('antigravity')).readOnly).toBe(true)
    expect((await edit()).ok).toBe(false)
    expect(readFileSync(FILE, 'utf8')).toBe(BEFORE)
  })

  it('refuses the edit when agy updates itself to 1.7.0 while Harnu runs', async () => {
    await startWith('1.5.30')
    installed = '1.7.0'
    expect((await edit()).ok).toBe(false)
    expect(readFileSync(FILE, 'utf8')).toBe(BEFORE)
  })

  it('reads as read-only after that self-update, so the tab shows it', async () => {
    await startWith('1.5.30')
    installed = '1.7.0'
    expect((await readClientSettings('antigravity')).readOnly).toBe(true)
  })
})

describe('the Antigravity config tab and an unknown version', () => {
  async function expectRefused(why: 'not-installed' | 'unreadable'): Promise<void> {
    expect(await readClientSettings('antigravity')).toMatchObject({
      readOnly: true,
      versionUnknown: why
    })
    const r = await edit()
    expect(r.ok).toBe(false)
    expect(r.error).toContain('version')
    expect(readFileSync(FILE, 'utf8')).toBe(BEFORE)
  }

  it('refuses the edit when 1.7.0 was seen and agy is then gone', async () => {
    await startWith('1.7.0')
    cli.found = false
    await expectRefused('not-installed')
  })

  it('refuses the edit when the tested version is uninstalled while Harnu runs', async () => {
    await startWith('1.5.30')
    cli.found = false
    await expectRefused('not-installed')
  })

  it('refuses the edit while the binary cannot be stat-ed, as in the middle of an update', async () => {
    await startWith('1.5.30')
    cli.statable = false
    await expectRefused('not-installed')
  })

  it('refuses the edit when agy stops answering --version', async () => {
    await startWith('1.5.30')
    cli.answers = false
    await expectRefused('unreadable')
  })

  it('refuses the edit when agy was never found', async () => {
    cli.found = false
    await startWith('1.5.30')
    await expectRefused('not-installed')
  })
})
