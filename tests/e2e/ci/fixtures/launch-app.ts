import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { buildElectronEnv } from './launch-env'

/**
 * The ONE place an e2e spec launches the built app (BUG-199). The child runs headless on a
 * throwaway `userData` with `HOME` pointed at it, and never sees the Wayland variables, so it
 * cannot open a window on the operator's desktop (see `launch-env.ts`).
 *
 * `env` is merged over `process.env`; the Wayland variables are stripped from the result.
 * NO `--remote-debugging-port`: on a built app that would flip `is.dev` and send the renderer to
 * the dev URL (docs/dev/live-verify-second-instance.md).
 */
export function launchApp(opts: {
  userData: string
  env?: Record<string, string | undefined>
  /** Extra arguments after the fixed ones (e.g. a Cocoa `-Key value` pair for this process only). */
  args?: string[]
  /** The main script, when the child is not the built app (`plain-browser.ts`). */
  main?: string
}): Promise<ElectronApplication> {
  return electron.launch({
    args: [
      opts.main ?? 'out/main/index.js',
      `--user-data-dir=${opts.userData}`,
      '--no-sandbox',
      '--disable-gpu',
      ...(opts.args ?? [])
    ],
    env: buildElectronEnv(process.env, { HOME: opts.userData, ...opts.env })
  })
}
