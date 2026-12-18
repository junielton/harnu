// Writes the App Store Connect API key (the .p8) to a file for electron-builder, and
// removes it again (T88). electron-builder reads APPLE_API_KEY as a PATH, never as
// content.
//
//   node write-apple-api-key.mjs            write $RUNNER_TEMP/apple-api-key.p8 from $APPLE_API_KEY_P8
//   node write-apple-api-key.mjs --remove   delete it (idempotent)
//
// The file is owner-only (0600) and lives under RUNNER_TEMP, never in the checkout, so
// it cannot be committed or swept into an uploaded artifact. The content is read from
// the environment, so it is never in a command argument. Nothing secret is printed.
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const runnerTemp = process.env.RUNNER_TEMP
if (!runnerTemp) {
  console.error(
    '::error::RUNNER_TEMP is not set; refusing to write the key outside the runner temp folder.'
  )
  process.exit(1)
}
const file = join(runnerTemp, 'apple-api-key.p8')

if (process.argv.includes('--remove')) {
  rmSync(file, { force: true })
  console.log('Removed the App Store Connect API key file (if there was one).')
  process.exit(0)
}

const content = process.env.APPLE_API_KEY_P8
if (typeof content !== 'string' || content.trim() === '') {
  console.error('::error::APPLE_API_KEY_P8 is empty; there is no key to write.')
  process.exit(1)
}
// `mode` only applies when the file is created; chmod covers an existing, wider file.
writeFileSync(file, content, { mode: 0o600 })
chmodSync(file, 0o600)
console.log('Wrote the App Store Connect API key to the runner temp folder (owner-only).')
