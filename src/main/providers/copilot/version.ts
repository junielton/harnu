/**
 * Copilot CLI version strings (T545 D1). `copilot --version` prints `GitHub Copilot CLI 1.0.124.`
 * and a second line about updating. Pure: the drift script and the probe both read it.
 */

const VERSION_RE = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/

/** The `x.y.z[-pre]` of a `copilot --version` output, or null when it names none. */
export function parseCopilotVersion(stdout: string): string | null {
  const line = stdout.split(/\r?\n/).find((l) => /copilot/i.test(l) && VERSION_RE.test(l))
  const m = line ? VERSION_RE.exec(line) : null
  return m ? m[0] : null
}

/**
 * Compare two `x.y.z[-pre]` versions: negative, zero or positive. A prerelease sorts before its
 * release; prerelease labels compare as strings. An unparsable version compares as 0.0.0.
 */
export function compareCopilotVersions(a: string, b: string): number {
  const pa = VERSION_RE.exec(a)
  const pb = VERSION_RE.exec(b)
  const nums = (m: RegExpExecArray | null): number[] =>
    m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0]
  const [x, y] = [nums(pa), nums(pb)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  const [ra, rb] = [pa?.[4], pb?.[4]]
  if (ra === rb) return 0
  if (ra === undefined) return 1
  if (rb === undefined) return -1
  return ra < rb ? -1 : 1
}

/** Whether `version` lies inside `range`, both ends included. */
export function withinCopilotRange(version: string, range: { min: string; max: string }): boolean {
  return (
    compareCopilotVersions(version, range.min) >= 0 &&
    compareCopilotVersions(version, range.max) <= 0
  )
}
