import { execFileSync } from 'node:child_process'
import { constants, promises as fs } from 'node:fs'

/** Make `at` a named pipe, where nobody writes: a plain open of one waits for ever. */
export async function makePipe(at: string): Promise<void> {
  await fs.rm(at, { recursive: true, force: true })
  execFileSync('mkfifo', [at])
}

/** What `look` gives, or `'hangs'` when it does not end. Opening `pipes` for writing then lets it go. */
export async function endsWith<T>(
  look: Promise<T>,
  pipes: readonly string[]
): Promise<T | 'hangs'> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<'hangs'>((r) => (timer = setTimeout(() => r('hangs'), 2000)))
  try {
    return await Promise.race([look, late])
  } finally {
    clearTimeout(timer)
    for (const p of pipes) {
      const file = await fs.open(p, constants.O_WRONLY | constants.O_NONBLOCK).catch(() => null)
      await file?.close()
    }
    await look.catch(() => null)
  }
}
