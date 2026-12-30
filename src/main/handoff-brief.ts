/**
 * The brief an agent-started session is given at its start (memory chapter 6, S-2). The seam of
 * S-1: the route checks the folder switch and the role before it calls this.
 */
export async function agentBrief(_at: { cwd: string; sessionId: string }): Promise<string> {
  return ''
}
