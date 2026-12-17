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
const { spawnSync } = require('node:child_process')
const path = require('node:path')

/**
 * Runs a tool without a shell and returns BOTH streams, whatever the exit code.
 * codesign -dv and spctl print their details to stderr even when they succeed, so a runner
 * that returns only stdout on success (execFileSync) makes every good app look unsigned.
 * A command that cannot be started, or is killed by a signal, is a failure (status never
 * null and never 0).
 */
function realRun(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const stdout = r.stdout == null ? '' : String(r.stdout)
  const stderr = r.stderr == null ? '' : String(r.stderr)
  if (r.error) {
    return { status: 127, stdout, stderr: `${stderr}\n${r.error.message}`.trim() }
  }
  if (r.status === null) {
    return { status: 128, stdout, stderr: `${stderr}\nterminated by signal ${r.signal}`.trim() }
  }
  return { status: r.status, stdout, stderr }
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
    // context.arch is electron-builder's numeric Arch enum (1 = x64, 3 = arm64); log its name.
    // Required here, not at the top: the hook only ever runs inside electron-builder.
    const { Arch } = require('electron-builder')
    const arch = Arch[context.arch] ?? context.arch
    console.log(`  • release checks passed for ${path.basename(app)} (${arch})`)
  }
}

module.exports = createHook(realRun)
module.exports.createHook = createHook
module.exports.realRun = realRun
