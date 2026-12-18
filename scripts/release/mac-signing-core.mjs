// Pure logic for the signed macOS release (T88). No I/O: the CLI wrappers
// (check-mac-secrets.mjs, write-apple-api-key.mjs) and the electron-builder hook
// (verify-mac-app-hook.cjs) feed it real env and real tools.
//
// Nothing here ever returns or formats a secret VALUE. A problem names the secret,
// never its content.

/** The five GitHub secrets the macOS job needs, in the order the docs list them. */
export const MAC_SIGNING_SECRETS = Object.freeze([
  'MAC_CSC_LINK', // base64 of the Developer ID Application .p12
  'MAC_CSC_KEY_PASSWORD', // the .p12 password
  'APPLE_API_KEY_P8', // the CONTENT of the App Store Connect (Team) API key .p8
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER'
])

const DOCS = 'docs/dev/macos-release-signing.md'

/** @param {unknown} v */
const isBlank = (v) => typeof v !== 'string' || v.trim() === ''

/**
 * Secrets that are absent or blank. An unset GitHub secret expands to "", so blank
 * counts as missing.
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function missingMacSecrets(env) {
  return MAC_SIGNING_SECRETS.filter((name) => isBlank(env[name]))
}

/**
 * Secrets that are set but cannot be right. Only what is cheap and certain to catch:
 * APPLE_API_KEY_P8 must hold the key's content, not a path to it. A missing secret is
 * reported by missingMacSecrets, never twice.
 * @param {Record<string, string | undefined>} env
 * @returns {{ name: string, reason: string }[]}
 */
export function malformedMacSecrets(env) {
  const problems = []
  const p8 = env.APPLE_API_KEY_P8
  if (!isBlank(p8) && !/-----BEGIN PRIVATE KEY-----/.test(p8)) {
    problems.push({
      name: 'APPLE_API_KEY_P8',
      reason:
        'it must hold the content of the .p8 file (starting with "-----BEGIN PRIVATE KEY-----"), not a path or a key id'
    })
  }
  return problems
}

/**
 * The text a failing check prints. Empty when there is nothing wrong.
 * @param {string[]} missing
 * @param {{ name: string, reason: string }[]} malformed
 */
export function describeSecretProblems(missing, malformed) {
  if (missing.length === 0 && malformed.length === 0) return ''
  const lines = []
  if (missing.length > 0) {
    lines.push(
      `Missing macOS signing secret${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}.`
    )
  }
  for (const m of malformed) lines.push(`${m.name} looks wrong: ${m.reason}.`)
  lines.push(
    'A release is never published ad-hoc signed, so the macOS job stops here.',
    `Set the secret(s) as described in ${DOCS}.`
  )
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------
// Checking a built app. `run(cmd, args)` returns { status, stdout, stderr } and never throws on
// a non-zero exit; the tools write to stderr or stdout depending on version, so both are read.
// ---------------------------------------------------------------------------------------------

/** @typedef {{ status: number, stdout: string, stderr: string }} RunResult */

/**
 * @param {string} appPath  absolute path of the signed `.app`
 * @param {(cmd: string, args: string[]) => RunResult} run
 * @returns {{ ok: boolean, failures: string[] }}
 */
export function verifyMacApp(appPath, run) {
  const failures = []
  const text = (r) => `${r.stdout ?? ''}\n${r.stderr ?? ''}`

  // 1. The seal is intact: every nested binary, resource and the Info.plist binding.
  const verify = run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath])
  if (verify.status !== 0) {
    failures.push(
      `codesign --verify --deep --strict failed (exit ${verify.status}): ${firstLine(text(verify))}`
    )
  }

  // 2. Signed by a Developer ID Application certificate, with the hardened runtime.
  //    The authority line carries the holder's name and team id: never echo it.
  const details = run('codesign', ['-dv', '--verbose=4', appPath])
  const detailsText = text(details)
  if (details.status !== 0) {
    failures.push(`codesign -dv failed (exit ${details.status}): ${firstLine(detailsText)}`)
  } else {
    if (!/^Authority=Developer ID Application:/m.test(detailsText)) {
      failures.push(
        'the app is not signed by a "Developer ID Application" certificate (ad-hoc or another certificate type)'
      )
    }
    if (!/flags=0x[0-9a-f]+\([^)]*\bruntime\b[^)]*\)/i.test(detailsText)) {
      failures.push('the hardened runtime flag is not set on the app signature')
    }
  }

  // 3. Gatekeeper's verdict: notarized, not merely signed.
  const spctl = run('spctl', ['--assess', '--type', 'execute', '--verbose=4', appPath])
  const spctlText = text(spctl)
  if (spctl.status !== 0) {
    failures.push(`spctl --assess rejected the app (exit ${spctl.status}): ${firstLine(spctlText)}`)
  } else if (!/source=Notarized Developer ID/.test(spctlText)) {
    failures.push('spctl accepted the app but its source is not "Notarized Developer ID"')
  }

  // 4. The notarization ticket is stapled, so the app also opens offline.
  const stapler = run('xcrun', ['stapler', 'validate', appPath])
  if (stapler.status !== 0) {
    failures.push(
      `xcrun stapler validate failed (exit ${stapler.status}): ${firstLine(text(stapler))}`
    )
  }

  return { ok: failures.length === 0, failures }
}

/** The first non-empty line, cut short, with absolute paths of the app left out of the way. */
function firstLine(s) {
  const line =
    s
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '') ?? '(no output)'
  return line.length > 200 ? `${line.slice(0, 200)}…` : line
}
