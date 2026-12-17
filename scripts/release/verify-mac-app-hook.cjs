'use strict'
/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads this hook as CommonJS */
// electron-builder `afterSign` hook for the signed macOS release (T88).
//
// Order, proven from app-builder-lib 26.18.1 (out/platformPackager.js, out/macPackager.js):
//   doPack -> doSignAfterPack -> signApp -> MacPackager.sign
//     -> doSign (codesign)  -> notarizeIfProvided (notarize + staple, @electron/notarize)
//   -> emitAfterSign  <== this hook
//   -> packageInDistributableFormat (the dmg) -> publish
// So the hook sees a signed, notarized, stapled .app and runs before its installer exists
// and before anything is uploaded. Throwing here aborts the build for that app. It runs
// once per architecture. (It does NOT run when no signing happened.)
const { execFileSync } = require('node:child_process')
const path = require('node:path')

/** Runs a tool without a shell. Never throws on a non-zero exit. */
function realRun(cmd, args) {
  try {
    const stdout = execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { status: 0, stdout, stderr: '' }
  } catch (e) {
    return {
      status: typeof e.status === 'number' ? e.status : 1,
      stdout: String(e.stdout ?? ''),
      stderr: String(e.stderr ?? e.message ?? '')
    }
  }
}

function createHook(run) {
  return async function verifyMacAppHook(context) {
    if (context.electronPlatformName !== 'darwin') return
    const { verifyMacApp } = await import('./mac-signing-core.mjs')
    const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
    const result = verifyMacApp(app, run)
    if (!result.ok) {
      throw new Error(
        `The signed app failed its release checks, so nothing is uploaded:\n - ${result.failures.join('\n - ')}`
      )
    }
    console.log(`  • release checks passed for ${path.basename(app)} (${context.arch})`)
  }
}

module.exports = createHook(realRun)
module.exports.createHook = createHook
