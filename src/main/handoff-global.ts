/**
 * What the global install may give a session Harnu did not launch (memory chapter 6, S-4). The seam
 * of S-1: the route checks the folder switch, then asks here.
 */

/** Which of the two hooks is about to answer. */
export type StartKind = 'boot' | 'recap'

/** May the global hook answer this start at all? */
export async function globalStartAllowed(_at: {
  cwd: string
  sessionId: string
}): Promise<boolean> {
  return false
}

/** Take the one claim of this start, so two Harnu instances do not both answer it. */
export async function claimStart(
  _sessionId: string,
  _source: string,
  _kind: StartKind
): Promise<boolean> {
  return false
}
