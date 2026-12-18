import { describe, it, expect } from 'vitest'
import {
  MAC_SIGNING_SECRETS,
  missingMacSecrets,
  malformedMacSecrets,
  describeSecretProblems,
  verifyMacApp
} from '../scripts/release/mac-signing-core.mjs'

/**
 * T88 — the macOS release job signs, notarizes and staples. Two pure pieces guard it:
 *  1. the secret check (a release must never silently fall back to an ad-hoc build);
 *  2. the post-notarization check of each app (a bad app must never reach the upload).
 * Neither does I/O: the CLI and the electron-builder hook feed them real env and real tools.
 */

type RunResult = { status: number; stdout: string; stderr: string }

const FIVE = {
  MAC_CSC_LINK: 'bm90LWEtcmVhbC1jZXJ0',
  MAC_CSC_KEY_PASSWORD: 'hunter2-not-real',
  APPLE_API_KEY_P8: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n',
  APPLE_API_KEY_ID: 'ABC123DEFG',
  APPLE_API_ISSUER: '00000000-0000-0000-0000-000000000000'
}

describe('MAC_SIGNING_SECRETS', () => {
  it('lists exactly the five secrets of the design decision', () => {
    expect([...MAC_SIGNING_SECRETS]).toEqual([
      'MAC_CSC_LINK',
      'MAC_CSC_KEY_PASSWORD',
      'APPLE_API_KEY_P8',
      'APPLE_API_KEY_ID',
      'APPLE_API_ISSUER'
    ])
  })
})

describe('missingMacSecrets', () => {
  it('reports nothing when all five are set', () => {
    expect(missingMacSecrets(FIVE)).toEqual([])
  })

  it('reports every missing name, in the documented order', () => {
    expect(missingMacSecrets({ APPLE_API_KEY_ID: 'x' })).toEqual([
      'MAC_CSC_LINK',
      'MAC_CSC_KEY_PASSWORD',
      'APPLE_API_KEY_P8',
      'APPLE_API_ISSUER'
    ])
  })

  it('treats an empty or whitespace-only value as missing (an unset GitHub secret expands to "")', () => {
    expect(missingMacSecrets({ ...FIVE, MAC_CSC_LINK: '', APPLE_API_ISSUER: '   \n' })).toEqual([
      'MAC_CSC_LINK',
      'APPLE_API_ISSUER'
    ])
  })
})

describe('malformedMacSecrets', () => {
  it('accepts a .p8 body', () => {
    expect(malformedMacSecrets(FIVE)).toEqual([])
  })

  it('flags an APPLE_API_KEY_P8 that is not a private key (for example a file path)', () => {
    expect(malformedMacSecrets({ ...FIVE, APPLE_API_KEY_P8: '/Users/someone/AuthKey.p8' })).toEqual(
      [expect.objectContaining({ name: 'APPLE_API_KEY_P8' })]
    )
  })

  it('does not double-report a secret that is missing', () => {
    expect(malformedMacSecrets({ ...FIVE, APPLE_API_KEY_P8: '' })).toEqual([])
  })
})

describe('describeSecretProblems', () => {
  it('names every missing secret and never prints a value', () => {
    const env = { ...FIVE, MAC_CSC_LINK: '', APPLE_API_KEY_P8: 'not-a-key-SECRETBODY' }
    const text = describeSecretProblems(missingMacSecrets(env), malformedMacSecrets(env))
    expect(text).toContain('MAC_CSC_LINK')
    expect(text).toContain('APPLE_API_KEY_P8')
    expect(text).toContain('docs/dev/macos-release-signing.md')
    expect(text).not.toContain('SECRETBODY')
    expect(text).not.toContain(FIVE.MAC_CSC_KEY_PASSWORD)
  })

  it('says nothing when there is no problem', () => {
    expect(describeSecretProblems([], [])).toBe('')
  })
})

// ---------------------------------------------------------------------------------------------
// verifyMacApp: four checks, each with the real tool's output shape.
// ---------------------------------------------------------------------------------------------

const APP = '/tmp/out/mac-arm64/Harnu.app'

const CODESIGN_OK = [
  'Executable=/tmp/out/mac-arm64/Harnu.app/Contents/MacOS/Harnu',
  'Identifier=dev.harnu.app',
  'Format=app bundle with Mach-O thin (arm64)',
  'CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1 location=embedded',
  'Signature size=9000',
  'Authority=Developer ID Application: Example Person (ABCDE12345)',
  'Authority=Developer ID Certification Authority',
  'Authority=Apple Root CA',
  'Timestamp=Dec 17, 2026 at 10:00:00',
  'TeamIdentifier=ABCDE12345'
].join('\n')

const SPCTL_OK = `${APP}: accepted\nsource=Notarized Developer ID\n`

/** A fake `run` keyed on the tool + first argument that makes each of the four checks pass. */
function passingRun(overrides: Record<string, Partial<RunResult>> = {}) {
  const calls: string[][] = []
  const table: Record<string, RunResult> = {
    'codesign --verify': { status: 0, stdout: '', stderr: `${APP}: valid on disk\n` },
    'codesign -dv': { status: 0, stdout: '', stderr: CODESIGN_OK },
    'spctl --assess': { status: 0, stdout: '', stderr: SPCTL_OK },
    'xcrun stapler': { status: 0, stdout: 'The validate action worked!\n', stderr: '' }
  }
  const run = (cmd: string, args: string[]): RunResult => {
    calls.push([cmd, ...args])
    const key = `${cmd} ${args[0]}`
    const base = table[key]
    if (!base) throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    return { ...base, ...(overrides[key] ?? {}) }
  }
  return { run, calls }
}

describe('verifyMacApp', () => {
  it('passes a signed, notarized, stapled Developer ID app', () => {
    const { run } = passingRun()
    expect(verifyMacApp(APP, run)).toEqual({ ok: true, failures: [] })
  })

  it('runs the strict codesign verification, the authority read, spctl and stapler on the app', () => {
    const { run, calls } = passingRun()
    verifyMacApp(APP, run)
    const flat = calls.map((c) => c.join(' '))
    expect(
      flat.some(
        (c) =>
          c.startsWith('codesign --verify') &&
          c.includes('--strict') &&
          c.includes('--deep') &&
          c.endsWith(APP)
      )
    ).toBe(true)
    expect(flat.some((c) => c.startsWith('codesign -dv') && c.endsWith(APP))).toBe(true)
    expect(
      flat.some(
        (c) => c.startsWith('spctl --assess') && c.includes('--type execute') && c.endsWith(APP)
      )
    ).toBe(true)
    expect(flat.some((c) => c.startsWith('xcrun stapler validate') && c.endsWith(APP))).toBe(true)
  })

  it('fails when the strict verification fails', () => {
    const { run } = passingRun({
      'codesign --verify': { status: 1, stderr: `${APP}: a sealed resource is missing or invalid` }
    })
    const v = verifyMacApp(APP, run)
    expect(v.ok).toBe(false)
    expect(v.failures.join('\n')).toMatch(/codesign --verify/)
  })

  it('fails an ad-hoc signed app (no Developer ID authority)', () => {
    const { run } = passingRun({
      'codesign -dv': {
        stderr:
          'Identifier=dev.harnu.app\nCodeDirectory v=20500 flags=0x10002(adhoc,runtime)\nSignature=adhoc\nTeamIdentifier=not set\n'
      }
    })
    const v = verifyMacApp(APP, run)
    expect(v.ok).toBe(false)
    expect(v.failures.join('\n')).toMatch(/Developer ID Application/)
  })

  it('fails a Mac Developer (development) certificate', () => {
    const { run } = passingRun({
      'codesign -dv': {
        stderr:
          'CodeDirectory v=20500 flags=0x10000(runtime)\nAuthority=Mac Developer: Example Person (ABCDE12345)\nAuthority=Apple Worldwide Developer Relations Certification Authority\nAuthority=Apple Root CA\n'
      }
    })
    expect(verifyMacApp(APP, run).ok).toBe(false)
  })

  it('fails when the hardened runtime flag is missing', () => {
    const { run } = passingRun({
      'codesign -dv': { stderr: CODESIGN_OK.replace('flags=0x10000(runtime)', 'flags=0x0(none)') }
    })
    const v = verifyMacApp(APP, run)
    expect(v.ok).toBe(false)
    expect(v.failures.join('\n')).toMatch(/hardened runtime/i)
  })

  it('fails when spctl accepts the app but not as a notarized Developer ID', () => {
    const { run } = passingRun({
      'spctl --assess': { stderr: `${APP}: accepted\nsource=Developer ID\n` }
    })
    const v = verifyMacApp(APP, run)
    expect(v.ok).toBe(false)
    expect(v.failures.join('\n')).toMatch(/Notarized Developer ID/)
  })

  it('fails when spctl rejects the app', () => {
    const { run } = passingRun({
      'spctl --assess': { status: 3, stderr: `${APP}: rejected\nsource=no usable signature\n` }
    })
    expect(verifyMacApp(APP, run).ok).toBe(false)
  })

  it('fails when the ticket is not stapled', () => {
    const { run } = passingRun({
      'xcrun stapler': {
        status: 65,
        stdout: '',
        stderr: `Processing: ${APP}\nCloudKit query failed\n`
      }
    })
    const v = verifyMacApp(APP, run)
    expect(v.ok).toBe(false)
    expect(v.failures.join('\n')).toMatch(/stapler/)
  })

  it('reports every failing check, not just the first', () => {
    const { run } = passingRun({
      'codesign --verify': { status: 1, stderr: 'broken' },
      'xcrun stapler': { status: 65, stderr: 'nope' }
    })
    expect(verifyMacApp(APP, run).failures.length).toBeGreaterThanOrEqual(2)
  })

  it('does not echo the full authority line (the certificate holder name and team id) in a failure', () => {
    const { run } = passingRun({ 'spctl --assess': { status: 3, stderr: 'rejected' } })
    const v = verifyMacApp(APP, run)
    expect(v.failures.join('\n')).not.toContain('Example Person')
    expect(v.failures.join('\n')).not.toContain('ABCDE12345')
  })
})
