// Fails the macOS release job early, before anything is built, when a signing secret
// is missing or cannot be right (T88). It never falls back to an ad-hoc build: a
// release must not silently lose its signature.
//
// Reads the five secrets from the environment. Prints their NAMES only, never a value.
import {
  missingMacSecrets,
  malformedMacSecrets,
  describeSecretProblems
} from './mac-signing-core.mjs'

const missing = missingMacSecrets(process.env)
const malformed = malformedMacSecrets(process.env)
const text = describeSecretProblems(missing, malformed)

if (text !== '') {
  // One annotation per line so GitHub shows each problem; %0A would also work.
  for (const line of text.split('\n')) console.error(`::error::${line}`)
  process.exit(1)
}
console.log('All five macOS signing secrets are set.')
