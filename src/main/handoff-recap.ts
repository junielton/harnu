/**
 * The recap given back after a compaction (memory chapter 6, S-6). The seam of S-1: the route checks
 * the folder switch and the role before it calls this.
 */
export async function compactRecap(_at: { cwd: string; sessionId: string }): Promise<string> {
  return ''
}
