/**
 * The trial's command as a person starts it, but against the stand-in, for the tests in a real terminal.
 * The command itself has no way to name a stand-in: this file is that way, and only tests start it.
 */
import { main } from '../../scripts/dev/connector-signin-trial-terminal.mjs'

const origin = process.env.STANDIN
await main({
  standIn: { origin, waitMs: 20_000, timeoutMs: 5_000 },
  openBrowser: (address) => fetch(`${origin}/open?address=${encodeURIComponent(address)}`)
})
