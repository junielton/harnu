/**
 * Antigravity CLI version strings (T545 E2). `agy --version` prints the bare version (`1.5.30`,
 * probed 2026-12-12). Pure: the drift script and the probe both read it.
 */

const VERSION_RE = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/

/** The `x.y.z[-pre]` of an `agy --version` output, or null when it names none. */
export function parseAntigravityVersion(stdout: string): string | null {
  const m = VERSION_RE.exec(stdout)
  return m ? m[0] : null
}

/**
 * Compare two `x.y.z[-pre]` versions: negative, zero or positive. A prerelease sorts before its
 * release; prerelease labels compare as strings. An unparsable version compares as 0.0.0.
 */
export function compareAntigravityVersions(a: string, b: string): number {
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
export function withinAntigravityRange(
  version: string,
  range: { min: string; max: string }
): boolean {
  return (
    compareAntigravityVersions(version, range.min) >= 0 &&
    compareAntigravityVersions(version, range.max) <= 0
  )
}
