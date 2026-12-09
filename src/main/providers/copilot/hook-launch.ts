/**
 * What a Copilot launch needs for Harnu's hooks (T545 D1): the plugin directory to pass as
 * `--plugin-dir`, written fresh under Harnu's user data, and the bridge's endpoint file for
 * `HARNU_COPILOT_ENDPOINT`. Null when the bridge is not listening, or the plugin cannot be
 * written: the session then starts with no Harnu hook, as a plain `copilot` would, and asks in its
 * own UI.
 */
import { app } from 'electron'
import { join } from 'node:path'
import { currentHookEndpoint } from '../../hook-endpoint-file'
import { writeCopilotPlugin } from './hook-plugin'

export interface CopilotHookLaunchFiles {
  pluginDir: string
  endpointFile: string
}

export async function copilotHookLaunch(
  log: (line: string) => void = (line) => console.warn(line)
): Promise<CopilotHookLaunchFiles | null> {
  const endpointFile = currentHookEndpoint()
  if (!endpointFile) {
    log('[copilot] the hook bridge is not listening: launching with no Harnu hook')
    return null
  }
  const pluginDir = join(app.getPath('userData'), 'copilot', 'harnu-plugin')
  try {
    await writeCopilotPlugin(pluginDir)
  } catch (err) {
    log(
      `[copilot] the Harnu plugin could not be written: launching with no Harnu hook (${String(err)})`
    )
    return null
  }
  return { pluginDir, endpointFile }
}
