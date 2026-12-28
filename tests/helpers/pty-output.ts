/**
 * Output that is heavy in bytes and light to parse, for the tests that push megabytes at a PTY.
 *
 * Every mark those tests cross (the screen models' backlog, the output copy's cap) counts UTF-8
 * bytes, while the time xterm takes to parse goes by character, and coverage makes each character
 * about ten times slower: with one-byte text those cases sat close to vitest's 5 s timeout on CI.
 */
export function ptyOutput(bytes: number): string {
  // '€' is three bytes, one character and one cell; 'x' makes up the exact count.
  return '€'.repeat(Math.floor(bytes / 3)) + 'x'.repeat(bytes % 3)
}
