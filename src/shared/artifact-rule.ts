/**
 * What counts as an artifact (spec "Artifacts", "What counts"): a thing an agent made for the operator to look at.
 * A canvas, a live panel, a walk and a site always are. A file is one when it sits under a data dir, outside the
 * folders Harnu keeps its own state in. A terminal is not one. Pure: it asks neither git nor the disk.
 */
import { DATA_DIR } from './data-dir'

export type ArtifactTarget =
  { type: 'file'; path: string } | { type: 'canvas' | 'page' | 'walk' | 'site' | 'terminal' }

/** The folders of a data dir that hold Harnu's state, not the operator's deliverables. */
export const HARNU_STATE_DIRS: readonly string[] = [
  'memory',
  'missions',
  'missions-v4',
  'campaigns',
  'goals',
  'goal-archive',
  'walks'
]

/** `path` is absolute and already resolved (no `.` or `..` segments). */
function isArtifactFile(path: string): boolean {
  const parts = path.split(/[\\/]+/)
  return parts.some((part, i) => {
    const next = parts[i + 1]
    return part === DATA_DIR && !!next && !HARNU_STATE_DIRS.includes(next)
  })
}

export function isArtifactTarget(target: ArtifactTarget): boolean {
  if (target.type === 'file') return isArtifactFile(target.path)
  return target.type !== 'terminal'
}

/** What an artifact is, as the index shows it. */
export type ArtifactKind = 'doc' | 'page' | 'canvas' | 'walk' | 'image'

const PAGE_FILE = /\.html?$/i
/** The board suffixes `canvas-core.ts` reads: the current one and the one from before the rename. */
const CANVAS_FILE = /\.(harnu|capy)canvas\.json$/i
/** The image extensions the viewer draws (`markdown-core.ts`). */
const IMAGE_FILE = /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/i

/** The kind of a recorded file, from its extension alone. A walk is not a file. */
export function artifactKindOfFile(path: string): Exclude<ArtifactKind, 'walk'> {
  if (PAGE_FILE.test(path)) return 'page'
  if (CANVAS_FILE.test(path)) return 'canvas'
  return IMAGE_FILE.test(path) ? 'image' : 'doc'
}
