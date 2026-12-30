// The one-time "Harnu keeps a memory of each project" toast (memory first use S-2, AC-4). The claim is a file
// under `~/.harnu/`, not renderer storage: two instances run from different userData folders
// (`--user-data-dir`) and share only the home folder. It is taken before the toast shows, so a crash with the
// toast still up never brings it back.

import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

/** True for exactly one caller per installation: the one that may show the toast. */
export async function claimMemoryAnnouncement(home: string = os.homedir()): Promise<boolean> {
  const dir = path.join(home, '.harnu')
  await fs.mkdir(dir, { recursive: true })
  try {
    await fs.writeFile(path.join(dir, 'memory-announced'), '', { flag: 'wx' })
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw e
  }
}
