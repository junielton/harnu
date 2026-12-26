#!/usr/bin/env node
/**
 * Shows whether Harnu can sign in to Google Calendar's own MCP server with reading only. It is the first
 * step of connectors for bots: if it fails, they stop there. How to run it, step by step:
 * docs/dev/connector-signin-trial.md.
 *
 *   node scripts/dev/connector-signin-trial.mjs
 *
 * For a person with a THROWAWAY Google account. It takes no arguments and saves nothing.
 */
import { execFile } from 'node:child_process'
import {
  askTerminal,
  browserCommand,
  refuseStart,
  runTrial
} from './connector-signin-trial-core.mjs'

const refusal = refuseStart({
  argv: process.argv.slice(2),
  env: process.env,
  tty: Boolean(process.stdin.isTTY && process.stdout.isTTY)
})
if (refusal) {
  console.error(refusal)
  process.exit(1)
}

// Node would print the whole error, and errors can hold what was sent.
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, () => {
    console.error(
      'The trial broke off. End the sign-in by hand at https://myaccount.google.com/linkedapps'
    )
    process.exit(1)
  })
}

// Stopping ends the sign-in first, so it can take a moment.
const stop = new AbortController()
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => stop.abort())

const { ok, block } = await runTrial({
  ask: (question, { hidden }) =>
    askTerminal(question, {
      hidden,
      signal: stop.signal,
      input: process.stdin,
      output: process.stdout
    }),
  openBrowser: (address) =>
    new Promise((resolve, reject) => {
      const [command, args] = browserCommand(process.platform, address)
      execFile(command, args, (error) => (error ? reject(error) : resolve()))
    }),
  say: (line) => console.log(line),
  signal: stop.signal
})
console.log(`\n${block}`)
process.exit(ok ? 0 : 1)
