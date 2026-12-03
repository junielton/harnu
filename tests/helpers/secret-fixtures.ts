/**
 * Credential-shaped fixtures for the memory secret tests (S-1b). Every value is assembled here at
 * run time from pieces, so no committed file holds a literal that a secret scanner or push
 * protection would flag. None of them is a real credential.
 */

/** Joins pieces into one string. */
export const j = (...parts: string[]): string => parts.join('')

/** `n` characters of a repeating, credential-alphabet filler. */
export const body = (n: number, unit = 'aB3dE5gH7k'): string =>
  unit.repeat(Math.ceil(n / unit.length)).slice(0, n)

/** One positive fixture per kind: [kind, secret]. */
export const SECRET_FIXTURES: [string, string][] = [
  ['anthropic-key', j('sk', '-ant-', 'api03-', body(40, 'Ab3_dE5-gH'))],
  ['openai-project-key', j('sk', '-proj-', body(48, 'Ab3_dE5-gH'))],
  ['openai-key', j('sk', '-', body(48))],
  ['github-fine-grained-token', j('github', '_pat_', body(22, '11ABCDEFGH'), '_', body(59))],
  ['github-token', j('gh', 'p_', body(36))],
  ['gitlab-token', j('gl', 'pat-', body(20, 'aB3dE5gH7-'))],
  ['npm-token', j('np', 'm_', body(36))],
  ['pypi-token', j('py', 'pi-', 'AgEIcHlwaS5vcmc', body(60, 'Ab3_dE5-gH'))],
  ['stripe-key', j('sk', '_live_', body(24))],
  ['stripe-key', j('rk', '_test_', body(24))],
  ['aws-access-key-id', j('AK', 'IA', 'IOSFODNN7', 'EXAMPLE')],
  ['slack-token', j('xo', 'xb-', '1234567890-', body(16))],
  ['google-api-key', j('AI', 'za', body(35, 'Sy3dE5gH7_'))],
  ['jwt', j('ey', 'J', body(20), '.', 'ey', 'J', body(20), '.', body(24))],
  ['bearer-token', j('Bearer ', body(32), '9')],
  ['url-password', j('postgres://', 'admin', ':', 'pa55', 'word', '@db.example.internal:5432/app')],
  ['credential-assignment', j('pass', 'word', ': ', 'hunter2000', 'longenough')],
  [
    'private-key-block',
    j(
      '-----BEGIN ',
      'RSA PRIVATE',
      ' KEY-----\n',
      body(64),
      '\n',
      body(40),
      '\n-----END ',
      'RSA PRIVATE',
      ' KEY-----'
    )
  ]
]

/** The part of a fixture that must vanish (for the kinds that keep a prefix, the value alone). */
export function secretValueOf(kind: string, secret: string): string {
  if (kind === 'bearer-token') return secret.slice('Bearer '.length)
  if (kind === 'url-password') return 'pa55word'
  if (kind === 'credential-assignment') return 'hunter2000longenough'
  return secret
}

/** A GitHub-token-shaped fixture of `n` body characters (a simple, single-line secret). */
export const ghToken = (n = 36): string => j('gh', 'p_', body(n))
