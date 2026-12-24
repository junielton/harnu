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
/** A key the shared list knows, and one of its access key ids. */
const KNOWN = J('gh', 'p_', V, V)
const KEY_ID = J('AK', 'IA', 'Z7QX9K2LMVB8TN6R')
/** What is left of a value after the shared list masked its start. */
const TAIL = 'Tail9q'
/** A second value, for two in one run. */
const W = J('Kq7', 'mLp2Xc9', 'vR4tB8', 'nH6')
const HOST = 'host.example.invalid'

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
  // The shared list masked a part of the value: the rest goes with it.
  [`DB_${PASSWORD}=${V}!#${TAIL}`, TAIL, `DB_${PASSWORD}=`],
  [`${password}="${V} ${TAIL}" next`, TAIL, '" next'],
  [`client_secret=${V}$${TAIL}`, TAIL, 'client_secret='],
  [`api_key=${V}:${TAIL}`, TAIL, 'api_key='],
  [`DB_${PASSWORD}=Ab!${KNOWN}`, 'Ab!', `DB_${PASSWORD}=`],
  [`DB_${PASSWORD}=Ab!${KNOWN}#${TAIL}`, TAIL, `DB_${PASSWORD}=`],
  [`curl -u bob:${KNOWN}!${TAIL} https://${HOST}`, TAIL, 'bob:'],
  [`curl -u "bob:${KNOWN} ${TAIL}" https://${HOST}`, TAIL, `https://${HOST}`],
  [`curl -u ${KEY_ID}:${V} https://${HOST}`, V, `https://${HOST}`],
  [`curl -u bob_${KNOWN}:${V} https://${HOST}`, V, `https://${HOST}`],
  [`Authorization: Basic ${KNOWN}!${TAIL}`, TAIL, 'Authorization: Basic'],
  [`mysql -p${KNOWN}!${TAIL} app`, TAIL, ' app'],
  [`login --token ${KNOWN}!${TAIL}`, TAIL, 'login --token '],
  [`the ${password} is ${KNOWN}!${TAIL}`, TAIL, `the ${password} is`],
  [`redis://u:${KNOWN}_${TAIL}@${HOST}`, TAIL, `@${HOST}`],
  [`redis://u:${KNOWN}/${TAIL}@${HOST}`, TAIL, `@${HOST}`],
  [`redis://u:${KNOWN}@${TAIL}@${HOST}`, TAIL, `@${HOST}`],
  [`https://${KNOWN}_${TAIL}@${HOST}/r.git`, TAIL, `@${HOST}/r.git`],
  [`https://Head9q_${KNOWN}@${HOST}/r.git`, 'Head9q', `@${HOST}/r.git`],
  // A URL password that holds a `#` or a `?`.
  [`postgres://bob:Head9q#${TAIL}@${HOST}/db`, TAIL, `@${HOST}/db`],
  [`postgres://bob:ab?${V}@${HOST}/db`, V, `@${HOST}/db`],
  [`postgres://bob:#${V}@${HOST}/db`, V, `@${HOST}/db`],
  // Two URLs in one run: each is read, and the first keeps its host.
  [`https://${V}@one.${HOST},https://${W}@two.${HOST}`, W, `@two.${HOST}`],
  [
    `mirrors=https://${V}@one.${HOST}/r.git;https://${W}@two.${HOST}/r.git`,
    W,
    `@one.${HOST}/r.git`
  ],
  [`redis://:${V}@one.${HOST},redis://:${W}@two.${HOST}`, W, `@one.${HOST}`],
  [`redis://:${V}@one.${HOST},redis://:${W}@two.${HOST}`, V, `@two.${HOST}`],
  [`postgres://u:${V}/x@one.${HOST},postgres://u:${W}/y@two.${HOST}`, V, `@one.${HOST}`],
  [`https://${V}@one.${HOST},postgres://u:ab#${W}@two.${HOST}`, W, `@two.${HOST}`],
  // With no `,` or `;` between them, after one lone token comes the next.
  [`https://${V}@one.${HOST}/?next=https://${W}@two.${HOST}`, W, `@two.${HOST}`],
  // A comma and a scheme inside a password do not cut it.
  [`postgres://bob:${V},x://y/z@${HOST}`, V, `@${HOST}`],
  // A URL password with no user, and two more commands that take one.
  [`redis://:${V}@${HOST}:6379`, V, `@${HOST}:6379`],
  [`redis://:ab/${V}@${HOST}`, V, `@${HOST}`],
  [`redis://:12/${V}@${HOST}`, V, `@${HOST}`],
  [`sshpass -p ${V} ssh deploy@${HOST}`, V, `ssh deploy@${HOST}`],
  [`sshpass -p${V} ssh deploy@${HOST}`, V, 'sshpass -p'],
  [`sshpass -p '${V} x' scp a b`, V, ' scp a b'],
  [`sshpass -p ${V} ssh -p 2222 ${HOST}`, V, `ssh -p 2222 ${HOST}`],
  [`sshpass -p ${V} a; sshpass -p 9${V} b`, V, ' b'],
  [`redis-cli -a ${V} ping`, V, ' ping'],
  [`redis-cli -h ${HOST} -a"${V}" ping`, V, ' ping'],
  [`redis-cli -a${V}`, V, 'redis-cli -a'],
  // A token broken by one line break or one space.
  [J('gh', 'p_', V.slice(0, 14), '\n', V, V.slice(0, 4)), V, ''],
  [J('gh', 'p_', V.slice(0, 14), ' ', V, ' please'), V, ' please'],
  [
    J('sk-', 'ant-', 'api03-', V, V.slice(0, 6), '\n', V, V.slice(0, 6)),
    V,
    '[redacted:anthropic-key]'
  ],
  // A colon or an equals sign after "is", and a quoted passphrase there.
  [`the ${password} is: ${V}`, V, `the ${password} is:`],
  [`the ${password} is : ${V}`, V, `the ${password} is :`],
  [`the ${password} is = ${V}`, V, `the ${password} is =`],
  [`a senha é: ${V}`, V, 'a senha é:'],
  [`the ${password} is "two words ${V}" ok`, V, '" ok'],
  [`the ${password} is 'my ${V} x' ok`, V, "' ok"],
  [`the ${password} is "two words ${V}" ok`, 'two words', '" ok'],
  // Bold marks around the name are not the value.
  [`**${password}:** ${V}`, V, `**${password}:**`],
  [`**${password}**: ${V}`, V, `**${password}**:`],
  [`**Authorization:** Bearer ${V}`, V, 'Bearer'],
  // A name in brackets.
  [`config['${password}'] = '${V}'`, V, `config['${password}'] = '`],
  [`env["API_TOKEN"]="${V}"`, V, 'env["API_TOKEN"]="'],
  [`headers['Authorization'] = 'Token ${V}'`, V, "headers['Authorization'] = 'Token"],
  // Other users `curl -u` takes.
  [`curl -u $API_USER:${V} https://${HOST}`, V, '$API_USER:'],
  [`curl -u "\${USER}:${V}" https://${HOST}`, V, '"${USER}:'],
  [`curl -u ana+ci@example.invalid:${V} https://${HOST}`, V, 'ana+ci@example.invalid:'],
  [`curl -sSu ana%40x:${V} https://${HOST}`, V, 'ana%40x:'],
  [`curl -u :${V} https://${HOST}`, V, `https://${HOST}`],
  [`curl -u ":${V}" https://${HOST}`, V, `https://${HOST}`],
  [`curl -u "ana smith:${V}" https://${HOST}`, V, '"ana smith:'],
  // A command continued on the next line.
  [`mysql -h db \\\n  -p${V} app`, V, ' app'],
  [`redis-cli -h ${HOST} \\\r\n  -a ${V} ping`, V, ' ping'],
  // A phrase inside the quotes of another.
  [`the ${password} is "the ${password} is ${V}" ok`, V, '" ok']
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
  'ssh --author ana1 --verbose 12',
  `${password}=[redacted:credential]`,
  `curl -u bob:[redacted:anthropic-key] https://${HOST}`,
  `https://[redacted]@${HOST}/r.git`,
  `redis://u:[redacted:url-password]@${HOST}`,
  `ssh -p 2222 deploy@${HOST}`,
  `redis-cli -h ${HOST} -p 6379 ping`,
  'sshpass -f pw.txt scp a b',
  `sshpass -f pw.txt ssh -p 2222 ${HOST}`,
  `sshpass -e ssh -p 2222 deploy@${HOST}`,
  `postgres://u:[redacted:url-password]@${HOST}:5432/x?by=ana@b`,
  'open http://:3000/health',
  `http://${HOST}:3000/users/@me`,
  `http://${HOST}:443?email=ana@b.com`,
  'http://localhost:3000/#/@me',
  `http://${HOST}:8080#at=a@b`,
  `http://${HOST}:8080?at=a@b`,
  `https://one.${HOST},https://two.${HOST}/@me`,
  `the ${password} is: wrong again`,
  `the ${password} is "too short" says the form`,
  `**${password}** reset is broken`,
  'docker run -u $(id -u):$(id -g) image',
  'docker run -u "$(id -u):$(id -g)" image',
  'docker run -u ${UID}:${GID} image',
  'git push -u origin feature:main',
  'drop the quote after --user" in src/app.ts:42',
  'date -u "+%H:%M"',
  "date -u '+%Y-%m-%dT%H:%M:%SZ'",
  `items['token'] is read twice`
]

/** `unit` repeated to `size`. */
function fill(unit: string): (size: number) => string {
  return (size) => unit.repeat(Math.ceil(size / unit.length))
}
/**
 * `start`, `unit` to `size`, then one character that ends the run: a pattern anchored at the end
 * fails there, and tries again from every character of the run.
 */
function after(start: string, unit: string): (size: number) => string {
  return (size) => start + fill(unit)(size) + 'y'
}
/** The better of two runs, so one pause of the machine is not read as growth. */
function fastest(text: string): number {
  let best = Infinity
  for (let run = 0; run < 2; run++) {
    const started = performance.now()
    maskPrompt(text)
    best = Math.min(best, performance.now() - started)
  }
  return best
}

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

  it('does not take a name and its colon for a command, so a second pass finds nothing', () => {
    const once = mask('sshpass: -p a ssh -p 2222')
    expect(once).toContain('ssh -p 2222')
    expect(mask(once)).toBe(once)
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

  // Twice the text, at most about three times the time: a quadratic pattern takes four. The small
  // pair goes first, so a slow one fails in seconds and not after minutes at 1 MiB.
  const worst: [rule: string, near: ((size: number) => string)[]][] = [
    ['a token cut in two', [fill('ghp_abc1ef '), fill('sk-'), after('sk-ant-abc1ef ', 'a')]],
    [
      'the rest of a masked token',
      [fill('[redacted:github-token] '), after('[redacted:jwt] ', 'a')]
    ],
    [
      'authorization',
      [after('authorization:', ' '), fill('authorization: a '), after('authorization: a ', 'a.')]
    ],
    [
      'a URL',
      [
        fill('x://a:1/@'),
        after('x://', 'a'),
        fill('://'),
        fill('a://:'),
        after('a://u:', '['),
        fill('x://abcdefgh@h,'),
        fill('a://:p@h;'),
        fill('a://u:p#@h,'),
        fill('a://u:p,'),
        fill(',x://'),
        after('a://u:p#@h', ',x')
      ]
    ],
    ['curl -u', [after('-u', ' '), fill(' -u a'), after('curl -u a:', '"'), after('-u ', 'a')]],
    [
      'a command that takes a password',
      [
        fill('mysql -px '),
        fill('sshpass '),
        fill('redis-cli -a '),
        after('sshpass -p', ' '),
        fill('mysql -px \\\n'),
        fill('redis-cli \\\n'),
        after('mysql -p"', '\\\n')
      ]
    ],
    [
      'a name and its value',
      [fill(`${password}="`), fill(`${password}=`), after('token', ' '), fill("token='\\' ")]
    ],
    [
      'a flag and its value',
      [
        after('--token x', '.'),
        after(`--${password} x`, '['),
        after('--token x', '"'),
        after('--token ', '('),
        fill('--token ')
      ]
    ],
    [
      'the password is',
      [
        after(`${password} is `, '.'),
        after(`${password} is `, '['),
        after(`${password} is x`, ')'),
        after(`${password} is`, ' '),
        fill(`${password} is `),
        fill(`${password} is "`),
        after(`${password} is`, ' :'),
        after(`${password} is "`, 'a ')
      ]
    ]
  ]

  it.each(worst)(
    'grows with the text, not with its square: %s',
    (_rule, near) => {
      for (const [i, make] of near.entries()) {
        for (const size of [16 << 10, 512 << 10]) {
          const once = fastest(make(size))
          expect(fastest(make(2 * size)), `near-match ${i} at ${size}`).toBeLessThan(
            3 * Math.max(once, 20)
          )
        }
      }
    },
    120_000
  )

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
