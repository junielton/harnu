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
import { main } from './connector-signin-trial-terminal.mjs'

await main()
