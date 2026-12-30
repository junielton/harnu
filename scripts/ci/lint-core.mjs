import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'

// npm rewrites this file on every install, so equal bytes mean equal packages.
const INSTALLED = 'node_modules/.package-lock.json'

/** @param {string} porcelain output of `git worktree list --porcelain` */
export function parseWorktrees(porcelain) {
  const prefix = 'worktree '
  const lines = porcelain.split(/\r?\n/).filter((line) => line.startsWith(prefix))
  return lines.map((line) => line.slice(prefix.length))
}

/**
 * Copies `file` from the sibling that wrote it last into `root`, unless `root` has its own.
 * ESLint keys its entries by absolute path, so the sibling's root becomes this one's; a cache that
 * names no file of `root` came along with a copied `node_modules` and is as good as none.
 *
 * ESLint does not hash the code of its plugins, so a sibling with other packages is never used.
 *
 * @returns {string | null} the name of the sibling used, or null when none qualifies
 */
export function seedCache(root, worktrees, file) {
  const target = join(root, file)
  if (!existsSync(join(root, INSTALLED))) return null
  if (existsSync(target) && readFileSync(target, 'utf8').includes(pathStart(root))) return null

  const installed = readFileSync(join(root, INSTALLED))
  const siblings = worktrees
    .filter((path) => path !== root)
    .map((path) => ({ path, stat: statSync(join(path, file), { throwIfNoEntry: false }) }))
    .filter(({ stat }) => stat !== undefined)
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
  const source = siblings.find(({ path }) => {
    const lock = join(path, INSTALLED)
    return existsSync(lock) && readFileSync(lock).equals(installed)
  })
  if (!source) return null

  const cache = readFileSync(join(source.path, file), 'utf8')
  const scratch = `${target}.${process.pid}.tmp`
  mkdirSync(dirname(target), { recursive: true })
  try {
    writeFileSync(
      scratch,
      cache.replaceAll(pathStart(source.path), () => pathStart(root))
    )
    renameSync(scratch, target)
  } finally {
    rmSync(scratch, { force: true })
  }
  return basename(source.path)
}

/** How a path under `root` begins inside a JSON file. */
function pathStart(root) {
  return JSON.stringify(root + sep).slice(0, -1)
}
