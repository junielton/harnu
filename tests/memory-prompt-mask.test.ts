/**
 * The second mask of the prompt index: shapes a person types that the shared secret list does not
 * know. Every value here is made up and put together at run time.
 */
import { describe, expect, it } from 'vitest'
import { maskPrompt } from '../src/main/mcp/prompt-mask-core'
import { quotePrompt } from '../src/main/mcp/prompt-index-core'
import { sanitizeQuoted } from '../src/main/mcp/secret-patterns'

const J = (...parts: string[]): string => parts.join('')
/** A value no pattern of the shared list knows: letters and digits, nothing else. */
const V = J('Zq9', 'xLm2', 'Ra7', 'vT4', 'bN8', 'kW3')
const PASSWORD = J('PASS', 'WORD')
const password = PASSWORD.toLowerCase()
const mask = (text: string): string => maskPrompt(sanitizeQuoted(text))

/** [what is typed, what must not stay, what must] */
const MASKED: [string, string, string][] = [
  [J('AWS_SEC', 'RET_ACCESS_KEY=', V), V, J('AWS_SEC', 'RET_ACCESS_KEY=')],
  [J('SEC', 'RET_KEY=', V), V, J('SEC', 'RET_KEY=')],
  [J('APP_KEY=base64:', V, '='), V, 'APP_KEY='],
  [`DB_${PASSWORD}=Tr0ub!#${V}`, V, `DB_${PASSWORD}=`],
  [`DB_${PASSWORD}=Zq9x`, 'Zq9x', `DB_${PASSWORD}=`],
  [`DB_PASS=${V}`, V, 'DB_PASS='],
  [`MYSQL_PWD=${V} mysqldump app`, V, 'mysqldump app'],
  [`PGPASSWORD=${V} psql`, V, 'psql'],
  [`export API_TOKEN=${V}`, V, 'export API_TOKEN='],
  [`AUTH_TOKEN = '${V} with spaces' then run`, 'with spaces', "' then run"],
  [`SSH_PASSPHRASE: "${V} two words"`, 'two words', 'SSH_PASSPHRASE: "'],
  [`{"${password}": "${V}", "user": "ana"}`, V, '"user": "ana"'],
  [`{\\"${password}\\": \\"${V}\\"}`, V, password],
  [`['${password}' => '${V}']`, V, password],
  [`clientSecret: ${V}`, V, 'clientSecret:'],
  [`apiKey:=${V}`, V, 'apiKey:'],
  [`my API key: ${V}`, V, 'my API key:'],
  [`the private key = ${V}`, V, 'private key ='],
  [`access-key=${V}`, V, 'access-key='],
  [`credentials: ${V}`, V, 'credentials:'],
  [`X-Auth: ${V}`, V, 'X-Auth:'],
  [`my token: ${V}`, V, 'my token:'],
  [`senha: ${V}`, V, 'senha:'],
  [`SENHA="${V}"`, V, 'SENHA="'],
  [`run with --${password}=${V} now`, V, ' now'],
  [`-H "X-Token: ${V}" https://x.example.invalid`, V, '" https://x.example.invalid'],
  [`https://x.example.invalid/cb?token=${V}&page=2`, V, '?token=[redacted:credential]&page=2'],
  [`https://x.example.invalid/cb?a=1&client_secret=${V}#top`, V, '#top'],
  [`https://${V}@host.example.invalid/repo.git`, V, '@host.example.invalid/repo.git'],
  [`redis://u:ab/${V}@host.example.invalid:6379/0`, V, '@host.example.invalid:6379/0'],
  [`Authorization: Basic ${V}==`, V, 'Authorization: Basic'],
  [`-H "Authorization: Token ${V}"`, V, 'Authorization: Token'],
  [`Authorization: ${V}`, V, 'Authorization:'],
  [`Authorization: Custom ${V}`, V, 'Authorization: Custom'],
  [`proxy-authorization: bearer short1`, 'short1', 'bearer'],
  [`curl -u admin:${V} https://x.example.invalid`, V, 'admin:'],
  [`curl --user "admin:${V}" https://x.example.invalid`, V, 'admin:'],
  [`curl -su admin:123456 https://x.example.invalid`, '123456', 'admin:'],
  [`mysql -uroot -p${V} app`, V, 'mysql -uroot -p'],
  [`mariadb-dump -h db -p'${V} x' app`, V, ' app'],
  [`the ${password} is ${V}`, V, `the ${password} is`],
  [`a senha é ${V}`, V, 'a senha é'],
  [`the passphrase is correct-horse!battery`, 'horse!battery', 'passphrase is'],
  // A flag, a space, its value.
  [`login --${password} ${V}`, V, `login --${password} `],
  [`deploy --token ${V} --verbose`, V, ' --verbose'],
  [`--api-key '${V}'`, V, "--api-key '"],
  [`--secret "two plain words"`, 'plain words', '--secret "'],
  [`run --pass\t${V}`, V, 'run --pass'],
  [`--auth-token \\"${V}\\"`, V, '--auth-token'],
  [`--${password} '$${V}'`, V, `--${password} '`],
  [`--token "walrus"`, 'walrus', '--token "'],
  [`"login --token ${V}" then`, V, '" then'],
  // A token broken by one line break or one space.
  [J('gh', 'p_', V.slice(0, 14), '\n', V, V.slice(0, 4)), V, ''],
  [J('gh', 'p_', V.slice(0, 14), ' ', V, ' please'), V, ' please'],
  [
    J('sk-', 'ant-', 'api03-', V, V.slice(0, 6), '\n', V, V.slice(0, 6)),
    V,
    '[redacted:anthropic-key]'
  ]
]

/** What a person types that holds no secret: it stays as it is. */
const UNTOUCHED = [
  `I forgot the ${password} again, can you add a reset link`,
  `the ${password} is wrong when I log in`,
  `make the ${password} field accept paste`,
  'a senha é muito curta, aumenta o limite',
  'o token e a senha e o resto ficam como estão',
  'the token expires too soon, please refresh it',
  'author: Ana Lima',
  'passes: 12 and fails: 0',
  'compass: north',
  'keywords: cache, route',
  'PWD=/home/ana/project npm test',
  'OLDPWD=~/other',
  'if (token === null || secret !== value) return',
  'Auth::user()->can($ability)',
  'const next = (auth) => auth.id',
  'feat(auth): add the login page',
  'git push -u origin main',
  'docker run -u 1000:1000 image',
  'date -u +%H:%M',
  'mysql -u root -p app',
  'ssh://git@host.example.invalid/repo.git',
  'http://localhost:3000/users/@me and http://localhost:5173/a/b@2x.png',
  'write to me at ana@example.invalid: the build is red',
  'the sk- prefix and the ghp_ prefix are documented',
  'the glpat- authentication_and_authorization_docs need work',
  'import { readFileSync } from "node:fs"',
  'the --token flag is not documented',
  `--${password} is required for this command`,
  'run it with --token --verbose',
  `login --${password} $DB_PASS_1`,
  `login --${password} "$DB_PASS_1"`,
  'login --token "${API_TOKEN}" now',
  'login --token $(cat ~/.token)',
  'login --token "$(gh auth token)"',
  'login --token `cat file.txt`',
  'login --token %API_TOKEN_2%',
  'docker login --password-stdin < pw.txt',
  'echo --secret | tee out.txt',
  'deploy --token \\\n  --force',
  'finish with --token',
  'the --token\nabc123 is on the next line',
  'ssh --author ana1 --verbose 12'
]

describe('the prompt mask', () => {
  it.each(MASKED)('masks %j', (typed, secret, kept) => {
    const out = mask(typed)
    expect(out).not.toContain(secret)
    expect(out).toContain(kept)
    expect(mask(out)).toBe(out)
  })

  it.each(UNTOUCHED)('leaves %j', (typed) => {
    expect(maskPrompt(typed)).toBe(typed)
  })

  it('leaves the tags of a paste alone, whatever stands before them', () => {
    const typed = `the token: <pasted_content id="a1">\nx\n</pasted_content id="a1">`
    expect(maskPrompt(typed)).toBe(typed)
    const glued = `${password}="<pasted_content id="a1">`
    expect(maskPrompt(glued)).toContain('<pasted_content id="a1">')
  })

  it('takes linear time on 1 MiB of the worst near-matches', () => {
    const near = [
      `${password}=`,
      `${password}="`,
      'token: ',
      'a.',
      'a=',
      '://a:',
      'x://',
      ' -p',
      'mysql -p ',
      ' -u a',
      'authorization: ',
      '://a:1/@',
      'mysql -px ',
      'ghp_abc1ef ',
      `${password} is `,
      'sk-',
      'eyJabcdef.',
      'api key ',
      '--token ',
      '--token "',
      "--secret '",
      '--token a1 '
    ]
    for (const unit of near) {
      const text = unit.repeat(Math.ceil((1 << 20) / unit.length))
      const started = performance.now()
      mask(text)
      expect(performance.now() - started, unit).toBeLessThan(1_500)
    }
  }, 60_000)

  it('runs again on what is answered, whatever the file holds', () => {
    const at = '2026-01-01T00:00:00.000Z'
    const hit = quotePrompt(
      {
        session: { sessionId: 's1' },
        prompt: { at, text: `walrus DB_PASS=${V}` },
        line: 1
      } as Parameters<typeof quotePrompt>[0],
      'walrus'
    )
    expect(hit.text).toBe('walrus DB_PASS=[redacted:credential]')
  })
})
