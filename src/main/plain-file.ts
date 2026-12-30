/**
 * Reading a file that a program may swap for something else at any moment, as a bot can in its project.
 *
 * A plain read of a named pipe waits until somebody writes to it. It holds one of the few threads that all file
 * calls of the app share, and a synchronous one holds the app itself. A look before the read does not help: the
 * swap can come in between. So the file is opened without waiting, and what was opened is judged.
 */
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  promises as fs,
  readFileSync,
  type Stats
} from 'node:fs'
import type { FileHandle } from 'node:fs/promises'

/** To open for reading without waiting for whoever writes to a pipe. */
export const READ = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)
/** Never follow a link in the last place of the path. */
export const NOT_A_LINK = constants.O_NOFOLLOW ?? 0

/** Open a plain file to read, or as `flags` say, whatever it is swapped for meanwhile. Null when it is no plain file. */
export async function openPlain(at: string, flags = 0): Promise<FileHandle | null> {
  const file = await fs.open(at, READ | flags)
  const plain = await file.stat().then(
    (s: Stats) => s.isFile(),
    () => false
  )
  if (plain) return file
  await file.close()
  return null
}

const notPlain = (at: string): Error => new Error(`not a plain file: ${at}`)

/** The text of a plain file. Throws for anything else, and what the system says. */
export async function readPlain(at: string, flags = 0): Promise<string> {
  const file = await openPlain(at, flags)
  if (!file) throw notPlain(at)
  try {
    return await file.readFile('utf8')
  } finally {
    await file.close()
  }
}

/** {@link readPlain}, for a caller that cannot wait. */
export function readPlainSync(at: string): string {
  const file = openSync(at, READ)
  try {
    if (!fstatSync(file).isFile()) throw notPlain(at)
    return readFileSync(file, 'utf8')
  } finally {
    closeSync(file)
  }
}
