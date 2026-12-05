/**
 * T545 B2: one slug function for the main process and the renderer.
 *
 * Characterization test. Before the refactor there were four copies of the slug rule
 * (`encodePathToSlug` in the renderer, `slugOfCwd` in the companion, `pathToSlug` in the fleet
 * reader, `slugOfPath` in the GC transcripts module, which first strips trailing separators).
 * This table pins what each caller got, so the move to one shared function changes no output.
 */
import { describe, expect, it } from 'vitest'
import { encodePathToSlug } from '../src/shared/claude-slug'
import { encodePathToSlug as rendererEncode } from '../src/renderer/src/lib/folder-slug'
import { slugOfPath as gcSlugOfPath } from '../src/main/gc/gc-transcripts'

/** [input, slug every plain caller gets, slug the GC caller gets (trailing separators stripped)] */
const TABLE: Array<[string, string, string]> = [
  ['', '', ''],
  ['/', '-', ''],
  ['/home/u/proj', '-home-u-proj', '-home-u-proj'],
  // trailing separators: kept by the plain rule, stripped (all of them) by the GC caller
  ['/home/u/proj/', '-home-u-proj-', '-home-u-proj'],
  ['/home/u/proj//', '-home-u-proj--', '-home-u-proj'],
  ['/home/u/proj\\', '-home-u-proj-', '-home-u-proj'],
  ['/home/u/proj/\\/', '-home-u-proj---', '-home-u-proj'],
  // Windows paths
  ['C:\\Users\\me\\proj', 'C--Users-me-proj', 'C--Users-me-proj'],
  ['C:\\Users\\me\\proj\\', 'C--Users-me-proj-', 'C--Users-me-proj'],
  ['C:\\', 'C--', 'C-'],
  // dots, dot dirs, underscores, spaces, @
  ['/home/u/.claude/skills', '-home-u--claude-skills', '-home-u--claude-skills'],
  ['/home/u/example.com.br/www', '-home-u-example-com-br-www', '-home-u-example-com-br-www'],
  ['/home/u/my_repo.v2', '-home-u-my-repo-v2', '-home-u-my-repo-v2'],
  ['/home/u/dir with space/x', '-home-u-dir-with-space-x', '-home-u-dir-with-space-x'],
  ['/home/u/user@example.com/x', '-home-u-user-example-com-x', '-home-u-user-example-com-x'],
  // an already-dashed path, and case kept
  ['/home/u/card-PROJ-231', '-home-u-card-PROJ-231', '-home-u-card-PROJ-231'],
  ['-home-u-proj', '-home-u-proj', '-home-u-proj'],
  // unicode: one dash per JavaScript string code unit (no `u` flag), so an astral character gives two
  ['/home/u/café', '-home-u-caf-', '-home-u-caf-'],
  ['/home/u/日本', '-home-u---', '-home-u---'],
  ['/home/u/😀x', '-home-u---x', '-home-u---x']
]

describe('encodePathToSlug (src/shared/claude-slug)', () => {
  it.each(TABLE)('%j → %j', (input, plain) => {
    expect(encodePathToSlug(input)).toBe(plain)
  })

  it('is the function the renderer imports', () => {
    expect(rendererEncode).toBe(encodePathToSlug)
  })
})

describe('slugOfPath (gc-transcripts): the shared rule after stripping trailing separators', () => {
  it.each(TABLE)('%j → GC %j', (input, _plain, gc) => {
    expect(gcSlugOfPath(input)).toBe(gc)
  })
})
