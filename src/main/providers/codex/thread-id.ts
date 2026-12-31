/**
 * When Codex made a thread, in ms: its ids are UUIDv7, which begin with that moment. The clock is this
 * computer's, Harnu's own. Undefined for an id that does not say it.
 */
export function madeAt(threadId: string): number | undefined {
  const m = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-/i.exec(threadId)
  return m ? parseInt(m[1] + m[2], 16) : undefined
}
