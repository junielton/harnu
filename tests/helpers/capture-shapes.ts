/**
 * The shapes `maskCapture` must hide and the lines it must leave (memory capture gaps S-1). Every
 * value is made up and put together here at run time, so no committed file holds a literal that a
 * secret scanner would flag.
 */
import { body, j, SECRET_FIXTURES, secretValueOf } from './secret-fixtures'

/** Letters and digits, no prefix any vendor uses. */
const V = j('Zq9', 'xLm2', 'Ra7', 'vT4', 'bN8', 'kW3')
/** Nine characters. */
const NINE = j('Kq7', 'mLp2', 'Xc')
/** A password with symbols and no space. */
const SYMBOLS = j('Tr0', 'ub!#', 'x$7%', 'mQ^z')
const PASSWORD = j('PASS', 'WORD')
const password = PASSWORD.toLowerCase()
const SECRET = j('SEC', 'RET')
const secret = SECRET.toLowerCase()
const HOST = 'api.example.invalid'

/** [name, text, the value no part of which may stay] */
export type Shape = [name: string, text: string, secret: string]

const env = (name: string, value = V): Shape => [name, `${name}=${value}`, value]

const telegram = j('12345', '6789', ':AA', body(33, 'Hk3xQ_w'))
const sendgrid = j('SG', '.', body(22, 'aB3dE'), '.', body(43, 'cD4fG'))
const huggingface = j('hf', '_', body(34, 'aBcDe'))
const slackHook = body(24, 'Xy7zW')
const discordHook = body(68, 'Qw3_eR')
const azure = j(body(86, 'Ab3/+'), '==')
const basic = j(body(24, 'ZGVwbG95'), '==')
const npmrc = j(body(8, 'a1f9'), '-', body(4, 'b2e8'), '-', body(12, 'c3d7'))
const signature = j(body(20, 'Sg7kQ'), '%2F', body(20, 'Pm4tB'), '%3D')

export const SHAPES: Shape[] = [
  env('APP_KEY'),
  env('DEPLOY_KEY'),
  env(`export AWS_${SECRET}_ACCESS_KEY`),
  env('GITHUB_TOKEN'),
  env(`WEBHOOK_${SECRET}`),
  env(`DB_${PASSWORD}`),
  [`DB_${PASSWORD}, 9 characters`, `DB_${PASSWORD}=${NINE}`, NINE],
  env(`${SECRET}_KEY_BASE`),
  [`${SECRET}_KEY_BASE, 9 characters`, `${SECRET}_KEY_BASE=${NINE}`, NINE],
  ['a YAML env map', `env:\n  DEPLOY_KEY: ${V}\n  PORT: 3000`, V],
  ['a quoted env value', `DEPLOY_KEY="${V}"`, V],
  [`YAML ${password} with symbols`, `${password}: ${SYMBOLS}`, SYMBOLS],
  [`JSON ${password} with symbols`, `{"${password}": "${SYMBOLS}", "user": "ana"}`, SYMBOLS],
  [`YAML client ${secret} with symbols`, `client_${secret}: ${SYMBOLS}`, SYMBOLS],
  [`JSON client ${secret} with symbols`, `{"clientSecret":"${SYMBOLS}"}`, SYMBOLS],
  ['Authorization Basic', `Authorization: Basic ${basic}`, basic],
  ['Authorization token', `-H "Authorization: token ${V}"`, V],
  ['x-api-key header', `x-api-key: ${V}`, V],
  ['x-api-key in curl', `curl -H "X-API-Key: ${V}" https://${HOST}`, V],
  ['Cookie header', `Cookie: session=${V}; theme=dark`, V],
  ['Cookie in curl', `curl -H 'Cookie: sid=${V}' https://${HOST}`, V],
  ['Cookie, second pair', `Cookie: theme=dark; connect.sid=${V}`, V],
  ['Telegram token', `the bot is ${telegram} today`, telegram.slice(10)],
  ['Telegram API URL', `https://api.telegram.org/bot${telegram}/sendMessage`, telegram.slice(10)],
  ['SendGrid key', `use ${sendgrid} for mail`, sendgrid.slice(3)],
  ['Hugging Face key', `login with ${huggingface}`, huggingface.slice(3)],
  [
    'Slack webhook',
    j('https://hooks.slack', '.com/services/T00000000/B00000000/', slackHook),
    slackHook
  ],
  [
    'Discord webhook',
    j('https://discord', '.com/api/webhooks/123456789012345678/', discordHook),
    discordHook
  ],
  [
    'Azure AccountKey',
    j(
      'DefaultEndpointsProtocol=https;AccountName=demo;Account',
      `Key=${azure};EndpointSuffix=core.windows.net`
    ),
    azure
  ],
  ['.npmrc _authToken', `//registry.example.invalid/:_auth${'Token'}=${npmrc}`, npmrc],
  ['Docker auth entry', `{"auths":{"registry.example.invalid":{"au${'th'}":"${basic}"}}}`, basic],
  ['netrc password', `machine ${HOST} login bob ${password} ${V}`, V],
  ['netrc, a line each', `machine ${HOST}\n  login bob\n  ${password} ${SYMBOLS}`, SYMBOLS],
  [`--${password} space`, `login --${password} ${V}`, V],
  [`--${password} equals`, `login --${password}=${V}`, V],
  ['mysql -p', `mysql -uroot -p${V} app`, V],
  ['curl -u', `curl -u admin:${V} https://${HOST}`, V],
  ['token as URL user', `git clone https://${V}@${HOST}/org/repo.git`, V],
  ['api_key query', `https://${HOST}/v1?api_key=${V}&page=2`, V],
  ['sig query', `https://${HOST}/blob?sv=2022&sig=${signature}&se=2027`, signature],
  ...SECRET_FIXTURES.map(([kind, text]): Shape => [
    `vendor ${kind}`,
    text,
    secretValueOf(kind, text)
  ])
]

export const LEFT_LINES: string[] = [
  'inputTokens: 5000',
  'total tokens: 42,118',
  'token: the unit a model reads',
  'token: refresh flow',
  'auth: add the login screen',
  'auth: retry on 401',
  'pass: 12 of 12',
  'Tests pass: all green',
  `${password}: string`,
  `${secret}: z.string()`,
  'apiKey = process.env.API_KEY',
  'API_KEY=${API_KEY}',
  'TOKEN_LIMIT=200000',
  'max_tokens=4096',
  `${PASSWORD}_MIN_LENGTH=12`,
  `${secret}Name: production-db-credentials`,
  `${SECRET}_NAME=my-app-${secret}`,
  'TOKEN_FILE=/var/run/token',
  'const token = await getToken()',
  'auth=true',
  'useAuth: false',
  'token_type: bearer',
  'primary_key: id',
  'sort_key=created_at',
  'PUBLIC_KEY=ssh-ed25519',
  'KEY_CODE=13'
]
