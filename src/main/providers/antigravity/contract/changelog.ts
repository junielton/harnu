/**
 * T545 E6: the release notes that may change Harnu's contract. `agy changelog` prints `x.y.z:` at
 * column 0 with `· ` bullets under it, newest first; a surface diff cannot see the behaviour changes
 * those describe, so the drift report quotes the ones that name what Harnu relies on.
 */
import { compareAntigravityVersions } from '../version'

export interface ChangelogSection {
  version: string
  lines: string[]
}

/**
 * The bullets of every version strictly newer than `from` that contain one of `terms`, in any case.
 * A version with none is left out. Anything that is not in that shape yields nothing.
 */
export function changelogSince(
  changelog: string,
  from: string,
  terms: readonly string[]
): ChangelogSection[] {
  const wanted = terms.map((t) => t.toLowerCase())
  const out: ChangelogSection[] = []
  let section: ChangelogSection | null = null
  for (const line of changelog.split('\n')) {
    const header = /^(\d+\.\d+\.\d+):\s*$/.exec(line)
    if (header) {
      section =
        compareAntigravityVersions(header[1], from) > 0 ? { version: header[1], lines: [] } : null
      if (section) out.push(section)
      continue
    }
    if (!section || !line.startsWith('· ')) continue
    const bullet = line.slice(2).trim()
    if (wanted.some((t) => bullet.toLowerCase().includes(t))) section.lines.push(bullet)
  }
  return out.filter((s) => s.lines.length > 0)
}
