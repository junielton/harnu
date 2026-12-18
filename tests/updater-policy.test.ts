import { describe, it, expect } from 'vitest'
import {
  appBundlePath,
  compareVersions,
  isReadOnlyLocation,
  judgeUpdateAttempt,
  macFailureToShow,
  parseMacSignature,
  releaseUrlFor,
  shouldAdviseMoveToApplications,
  shouldSurfaceUpdaterError,
  usesManualUpdateFlow
} from '../src/main/updater-policy'

/**
 * The auto-updater emits an `error` event for benign background-check
 * failures — a first-run 404 (repo private / no release published yet) or a
 * plain offline check. Those are not actionable and must not alarm the user
 * with a red "Update failed" toast. We surface an error ONLY once an update
 * was actually found available (a download/install failure the user awaits).
 */
describe('shouldSurfaceUpdaterError', () => {
  it('suppresses a check-phase failure (no update was ever found available)', () => {
    expect(shouldSurfaceUpdaterError(false)).toBe(false)
  })

  it('surfaces a failure that occurs after an update was found available', () => {
    expect(shouldSurfaceUpdaterError(true)).toBe(true)
  })
})

/**
 * T89 (docs/specs/2026-12-17-mac-auto-update): Windows is always manual (unsigned). macOS is
 * automatic only for a Developer ID signed app on a writable volume; anything else, including a
 * probe that has not answered, is manual. Linux keeps the silent AppImage flow.
 */
describe('usesManualUpdateFlow', () => {
  const signed = { developerIdSigned: true, readOnly: false }

  it('macOS is automatic only with a Developer ID signature and a writable volume (AC-4)', () => {
    expect(usesManualUpdateFlow('darwin', signed)).toBe(false)
    expect(usesManualUpdateFlow('darwin', { developerIdSigned: false, readOnly: false })).toBe(true)
    expect(usesManualUpdateFlow('darwin', { developerIdSigned: true, readOnly: true })).toBe(true)
    expect(usesManualUpdateFlow('darwin', { developerIdSigned: false, readOnly: true })).toBe(true)
  })

  it('macOS without a probe result is manual', () => {
    expect(usesManualUpdateFlow('darwin')).toBe(true)
  })

  it('Windows is always manual, even with a context (AC-6)', () => {
    expect(usesManualUpdateFlow('win32')).toBe(true)
    expect(usesManualUpdateFlow('win32', signed)).toBe(true)
  })

  it('Linux keeps the silent flow (AC-6)', () => {
    expect(usesManualUpdateFlow('linux')).toBe(false)
  })
})

describe('shouldAdviseMoveToApplications (AC-18)', () => {
  it('only a signed Mac app whose one problem is a read-only location', () => {
    expect(
      shouldAdviseMoveToApplications('darwin', { developerIdSigned: true, readOnly: true })
    ).toBe(true)
    expect(
      shouldAdviseMoveToApplications('darwin', { developerIdSigned: false, readOnly: true })
    ).toBe(false)
    expect(
      shouldAdviseMoveToApplications('darwin', { developerIdSigned: true, readOnly: false })
    ).toBe(false)
    expect(shouldAdviseMoveToApplications('darwin')).toBe(false)
    expect(
      shouldAdviseMoveToApplications('win32', { developerIdSigned: true, readOnly: true })
    ).toBe(false)
  })
})

/** Output shapes captured from `codesign -dv --verbose=2` on a Mac (identities replaced). */
const DEVELOPER_ID = `Executable=/Applications/Harnu.app/Contents/MacOS/Harnu
Identifier=dev.harnu.app
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=27+7 location=embedded
Signature size=9000
Authority=Developer ID Application: Example Maintainer (ABCDE12345)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=17 Dec 2026 at 10:00:00
Info.plist entries=30
TeamIdentifier=ABCDE12345
Runtime Version=15.0.0
Sealed Resources version=2 rules=13 files=200
Internal requirements count=1 size=180
`
const AD_HOC = `Executable=/Applications/Harnu.app/Contents/MacOS/Harnu
Identifier=dev.harnu.app
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=1234 flags=0x10002(adhoc,runtime) hashes=27+7 location=embedded
Signature=adhoc
Info.plist entries=30
TeamIdentifier=not set
Sealed Resources version=2 rules=13 files=200
Internal requirements count=0 size=12
`

describe('parseMacSignature (AC-4)', () => {
  it('accepts a Developer ID signature with a team', () => {
    expect(parseMacSignature(DEVELOPER_ID)).toBe(true)
  })

  it('rejects an ad-hoc signature', () => {
    expect(parseMacSignature(AD_HOC)).toBe(false)
  })

  it('rejects unsigned, empty and garbled output', () => {
    expect(parseMacSignature('/Applications/Harnu.app: code object is not signed at all')).toBe(
      false
    )
    expect(parseMacSignature('')).toBe(false)
    expect(parseMacSignature('\u0000\u0001garbage')).toBe(false)
  })

  it('rejects a Developer ID authority whose team is not set', () => {
    expect(
      parseMacSignature(DEVELOPER_ID.replace('TeamIdentifier=ABCDE12345', 'TeamIdentifier=not set'))
    ).toBe(false)
    expect(parseMacSignature(DEVELOPER_ID.replace(/^TeamIdentifier=.*$/m, ''))).toBe(false)
  })

  it('rejects another certificate type (an Apple Development one)', () => {
    expect(
      parseMacSignature(DEVELOPER_ID.replace('Developer ID Application:', 'Apple Development:'))
    ).toBe(false)
  })
})

describe('isReadOnlyLocation (AC-5)', () => {
  it('EROFS is read-only', () => {
    expect(isReadOnlyLocation('/Volumes/Harnu 1.0/Harnu.app', 'EROFS')).toBe(true)
  })

  it('an /AppTranslocation/ path is read-only whatever the access check said', () => {
    expect(
      isReadOnlyLocation('/private/var/folders/x/AppTranslocation/ABC/d/Harnu.app', null)
    ).toBe(true)
  })

  it('EACCES and EPERM are not: Squirrel.Mac asks for an administrator there', () => {
    expect(isReadOnlyLocation('/Applications/Harnu.app', 'EACCES')).toBe(false)
    expect(isReadOnlyLocation('/Applications/Harnu.app', 'EPERM')).toBe(false)
  })

  it('a writable folder is not', () => {
    expect(isReadOnlyLocation('/Applications/Harnu.app', null)).toBe(false)
  })
})

describe('appBundlePath', () => {
  it('finds the .app that holds the executable', () => {
    expect(appBundlePath('/Applications/Harnu.app/Contents/MacOS/Harnu')).toBe(
      '/Applications/Harnu.app'
    )
    expect(appBundlePath('/Volumes/Harnu 1.0/Harnu.app/Contents/MacOS/Harnu')).toBe(
      '/Volumes/Harnu 1.0/Harnu.app'
    )
  })

  it('is null outside a bundle', () => {
    expect(appBundlePath('/usr/local/bin/harnu')).toBeNull()
  })
})

describe('macFailureToShow (AC-9, AC-10)', () => {
  it('shows a failure after the same check found an update', () => {
    expect(macFailureToShow({ foundVersion: '0.3.91', shownVersions: [] })).toBe('0.3.91')
  })

  it('shows nothing when the check found no update', () => {
    expect(macFailureToShow({ foundVersion: null, shownVersions: [] })).toBeNull()
  })

  it('shows each version once per run', () => {
    expect(macFailureToShow({ foundVersion: '0.3.91', shownVersions: ['0.3.91'] })).toBeNull()
    expect(macFailureToShow({ foundVersion: '0.3.92', shownVersions: ['0.3.91'] })).toBe('0.3.92')
  })
})

describe('compareVersions', () => {
  it('orders major.minor.patch numerically', () => {
    expect(compareVersions('0.3.9', '0.3.10')).toBe(-1)
    expect(compareVersions('0.4.0', '0.3.99')).toBe(1)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
  })

  it('is null for something that is not a version', () => {
    expect(compareVersions('nope', '1.0.0')).toBeNull()
  })
})

describe('judgeUpdateAttempt (AC-11)', () => {
  it('still older than the target: failed, naming the target', () => {
    expect(judgeUpdateAttempt('0.3.90', { version: '0.3.91' })).toEqual({
      outcome: 'failed',
      version: '0.3.91'
    })
  })

  it('on the target or newer: succeeded', () => {
    expect(judgeUpdateAttempt('0.3.91', { version: '0.3.91' })).toEqual({ outcome: 'succeeded' })
    expect(judgeUpdateAttempt('0.3.92', { version: '0.3.91' })).toEqual({ outcome: 'succeeded' })
  })

  it('no file or junk: none', () => {
    expect(judgeUpdateAttempt('0.3.90', null)).toEqual({ outcome: 'none' })
    expect(judgeUpdateAttempt('0.3.90', 'x')).toEqual({ outcome: 'none' })
    expect(judgeUpdateAttempt('0.3.90', { version: 3 })).toEqual({ outcome: 'none' })
    expect(judgeUpdateAttempt('0.3.90', { version: 'latest' })).toEqual({ outcome: 'none' })
  })
})

describe('releaseUrlFor', () => {
  it('builds the version-tagged GitHub release page URL', () => {
    expect(releaseUrlFor('0.3.29')).toBe('https://github.com/junielton/harnu/releases/tag/v0.3.29')
  })
})
