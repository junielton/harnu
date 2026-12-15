/**
 * The workers `<userData>/automations.json` holds, in the shape the Scheduler runs them (Automations
 * P3). Read off disk each time, so an assertion on it is an assertion about what was persisted.
 * The caller mocks `electron`.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { toWorker } from '../../src/main/automations/migrate'
import type { StoredAutomation } from '../../src/main/automations/store'
import type { Worker } from '../../src/main/scheduler-core'

export async function readStoredWorkers(userDataDir: string): Promise<Worker[]> {
  const file = JSON.parse(await fs.readFile(join(userDataDir, 'automations.json'), 'utf8')) as {
    automations: StoredAutomation[]
  }
  return file.automations.flatMap((a) => toWorker(a) ?? [])
}
