'use strict'
/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads this hook as CommonJS */
// electron-builder `artifactBuildCompleted` hook for the signed macOS release (T89).
//
// The macOS updater installs from the zip, not the dmg, so the app INSIDE the zip is what an
// installed Harnu ends up running. The afterSign check (verify-mac-app-hook.cjs) runs on the app
// before the zip is made; this hook extracts each finished zip and runs the same checks on what
// came out: the seal, the Developer ID signature, Gatekeeper's verdict and the stapled ticket.
//
// Order, from app-builder-lib 26.18.1 (out/packager.js): emitArtifactBuildCompleted awaits this
// hook, THEN emits artifactCreated, which is what schedules the upload. So a throw here keeps a
// bad zip off the release. Every other artifact (the dmg, blockmaps, latest-mac.yml) is ignored.
const { mkdtempSync, readdirSync, rmSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { realRun } = require('./verify-mac-app-hook.cjs')

function createZipHook(run) {
  return async function verifyMacZipHook(event) {
    const file = event && typeof event.file === 'string' ? event.file : ''
    if (!file.endsWith('.zip')) return
    const { verifyMacApp } = await import('./mac-signing-core.mjs')
    const dir = mkdtempSync(path.join(os.tmpdir(), 'harnu-zip-check-'))
    try {
      // ditto is what Squirrel.Mac and Finder use for these zips: it keeps the symlinks,
      // extended attributes and the stapled ticket that `unzip` can lose.
      const x = run('ditto', ['-x', '-k', file, dir])
      if (x.status !== 0) {
        throw new Error(
          `Could not extract ${path.basename(file)} (ditto exit ${x.status}), so nothing is uploaded.`
        )
      }
      const apps = readdirSync(dir).filter((n) => n.endsWith('.app'))
      if (apps.length !== 1) {
        throw new Error(
          `${path.basename(file)} holds ${apps.length} apps instead of one, so nothing is uploaded.`
        )
      }
      const result = verifyMacApp(path.join(dir, apps[0]), run)
      if (!result.ok) {
        throw new Error(
          `The app inside ${path.basename(file)} failed its release checks, so nothing is uploaded:\n - ${result.failures.join('\n - ')}`
        )
      }
      console.log(`  • release checks passed for the app inside ${path.basename(file)}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

module.exports = createZipHook(realRun)
module.exports.createZipHook = createZipHook
