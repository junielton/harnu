import { promises as fs, constants as fsConstants } from 'node:fs'
import * as path from 'node:path'
import {
  appBundlePath,
  isReadOnlyLocation,
  parseMacSignature,
  type MacUpdateContext
} from './updater-policy'
import { runFile } from './spawn-runner'

/** `codesign -dv` took about 10 ms on a real Mac; anything near this is a hung tool. */
const CODESIGN_TIMEOUT_MS = 5000

/** What the manual flow assumes when the probe cannot tell. */
const UNKNOWN: MacUpdateContext = { developerIdSigned: false, readOnly: false }

/**
 * Read the running app's own signature and location, so the updater knows whether Squirrel.Mac
 * can install a newer build (docs/specs/2026-12-17-mac-auto-update, Decisions 1 and 2).
 *
 * Squirrel.Mac accepts an update only if it satisfies the running app's designated requirement.
 * An ad-hoc build's requirement is its own hash, so nothing newer ever satisfies it; a Developer
 * ID build's is its identifier plus its team. Reading the signature (not a build-time flag) also
 * covers an app somebody signed again after the build.
 *
 * Never throws and never rejects: a timeout, a missing `codesign` or unreadable output all mean
 * "not signed", which keeps the manual flow.
 */
export async function detectMacUpdateContext(exePath: string): Promise<MacUpdateContext> {
  try {
    const bundle = appBundlePath(exePath)
    if (!bundle) return UNKNOWN
    const [developerIdSigned, accessCode] = await Promise.all([
      readSignature(bundle),
      accessErrorCode(path.dirname(bundle))
    ])
    return { developerIdSigned, readOnly: isReadOnlyLocation(bundle, accessCode) }
  } catch (err) {
    console.warn('[updater] could not read the app signature:', String(err))
    return UNKNOWN
  }
}

async function readSignature(bundle: string): Promise<boolean> {
  try {
    // codesign -dv prints its details to stderr; it exits non-zero for an unsigned app, and a
    // timeout rejects too: both mean "not signed".
    const { stdout, stderr } = await runFile('/usr/bin/codesign', ['-dv', '--verbose=2', bundle], {
      timeout: CODESIGN_TIMEOUT_MS
    })
    return parseMacSignature(`${stdout}\n${stderr}`)
  } catch {
    return false
  }
}

/** `null` when the folder is writable, else the error code (`EROFS`, `EACCES`, ...). */
async function accessErrorCode(dir: string): Promise<string | null> {
  try {
    await fs.access(dir, fsConstants.W_OK)
    return null
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code
    return typeof code === 'string' ? code : 'UNKNOWN'
  }
}
