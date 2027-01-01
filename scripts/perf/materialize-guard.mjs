/**
 * Where a materialized reference fleet may be written (T545 D8, plan Task 4). A live run points
 * Harnu's HOME and COPILOT_HOME at the fleet, so writing it into the operator's real Claude or
 * Copilot folders would mix 10,000 fake sessions into their real ones. Refused: the real home itself,
 * anything under `<home>/.claude`, `<home>/.copilot` or `<home>/.codex` (symlinks resolved), and a directory that
 * already holds files.
 */
import { existsSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

/** `p` with every symlink in its existing part resolved; the missing tail kept as written. */
function realish(p) {
  let head = resolve(p)
  const tail = []
  while (!existsSync(head)) {
    const up = dirname(head)
    if (up === head) break
    tail.unshift(head.slice(up.length).replace(/^[/\\]/, ''))
    head = up
  }
  return resolve(realpathSync(head), ...tail)
}

const inside = (child, parent) => {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Null when `out` may hold a fleet, otherwise why not. */
export function refuseFleetOut(out, realHome) {
  if (!out) return 'Give --out <empty directory>.'
  const target = realish(out)
  const home = realish(realHome)
  if (target === home) return `Refusing ${out}: that is your home directory.`
  for (const name of ['.claude', '.copilot', '.codex']) {
    const real = realish(resolve(home, name))
    if (inside(target, real)) return `Refusing ${out}: it is inside your real ${name} folder.`
  }
  if (existsSync(target) && readdirSync(target).length > 0)
    return `Refusing ${out}: it already holds files. Give an empty or new directory.`
  return null
}
