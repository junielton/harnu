/**
 * T545 F5: a server runs with the operator's own PATH, as the terminal and the probe do. A Harnu opened
 * from the Dock inherits only the system's, where a `codex` installed with npm finds no `node`.
 */
import { expect, it, vi } from 'vitest'

vi.mock('../src/main/appimage-env', async (original) => ({
  ...(await original<typeof import('../src/main/appimage-env')>()),
  spawnEnvOnce: async () => ({ PATH: '/login/bin:/usr/bin' })
}))

import { realServerPortDeps } from '../src/main/server-port'

it("a server's environment has the login shell's PATH", async () => {
  expect(await realServerPortDeps().baseEnv()).toEqual({ PATH: '/login/bin:/usr/bin' })
})
