/**
 * Memory U4 S-4, deltas 1b and 2: one list of ordinary words decides which paths and names count,
 * and a refusal says where. Every name is invented; everything shaped like a ticket key is assembled
 * at run time. Real files and real git under a fake home.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  acceptProposal,
  globalRoot,
  listGlobal,
  proposeGlobalPage,
  readGlobalPages,
  rejectProposal,
  type ProposeResult
} from '../src/main/mcp/memory-global-store'
import {
  checkGlobalPrivacy,
  denyTermsFor,
  leadingParts,
  locatePrivacy,
  pathsOf,
  spacedPathsIn,
  stripStamps,
  type PrivacyContext
} from '../src/main/mcp/memory-global-core'
import { renderTypedPage } from '../src/main/mcp/memory-pages-core'
import { mkRealTmpAsync } from './helpers/tmp'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => process.env.HOME!,
    getAppPath: (): string => process.cwd()
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

const NOW = new Date('2026-12-24T10:00:00.000Z')
const key = (letters: string, digits: number): string => `${letters}-${digits}`

const ctx: PrivacyContext = {
  checkout: '/home/dev/code/vandelay/web-api',
  centralFolderName: 'web-api--0a1b2c3d',
  remotes: [],
  denyTerms: [],
  ownPaths: new Set(),
  cardIds: new Set(),
  memoryPages: new Set()
}
const kinds = (text: string): string => checkGlobalPrivacy(text, ctx).join('+')

function refusedEach(kind: string, samples: string[]): void {
  for (const sample of samples) expect(kinds(sample), sample).toContain(kind)
}
function passEach(samples: string[]): void {
  for (const sample of samples) expect(kinds(sample), sample).toBe('')
}

describe('a full path counts when one of its words is a name', () => {
  it('passes places made of ordinary words', () => {
    passEach([
      'Set the log driver in /etc/docker/daemon.json.',
      'Mount the volume on /var/lib/postgresql/data.',
      'Keep an anonymous volume on /app/node_modules.',
      'Electron keeps its data in ~/Library/Application Support on macOS.',
      'Delete C:\\Windows\\Temp before the build.',
      'Read /var/log/nginx/error.log and /usr/src/app/src/index.ts.',
      'Look in ~/projects/app or $HOME/code/web/src.',
      'Set OUT=/tmp/build/out and /home/$USER/.cache here.',
      // A dot folder of the home folder is where a tool keeps its settings.
      'Tools read ~/.config/zorblat/rules.toml and ~/.zorblatrc.'
    ])
  })

  it('refuses a path with a word that is not ordinary', () => {
    refusedEach('absolute-path', [
      'Edit /etc/nginx/sites-enabled/zorblat.conf.',
      'Read /app/clients/bluefin/config.yml.',
      'Set OUT=/tmp/zorblat/out.',
      'D:/bluefin/build holds it.',
      'It is in ~/clients/bluefin or ~/../bluefin.',
      'The share is \\\\fileserver\\bluefin\\build.'
    ])
  })
})

describe('an address is a forge by its host or its shape', () => {
  it('refuses them, public projects included', () => {
    refusedEach('remote-url', [
      `Mirror https://dev.azure.com/bluefin-co/payments/_git/core first.`,
      'See bluefin.visualstudio.com/payments/core.',
      'See https://code.bluefin.example/payments/_git/core.',
      'See gitea.bluefin.example/payments/core.',
      'See https://forgejo.bluefin.example/payments/core.',
      'See gerrit.bluefin.example/c/core.',
      'Call https://api.github.com/repos/bluefin-co/core.',
      'See https://github.com/nodejs/node/issues/1.'
    ])
  })

  it('passes hosts that only look like one, and the manuals', () => {
    passEach([
      'Read https://git-scm.com/docs/git-rebase and https://docs.github.com/en/actions.',
      'Read https://docs.gitlab.com/ee/ci/yaml.',
      'Get https://gitforwindows.org/download/latest.',
      'Get https://gitleaks.example/docs/install.'
    ])
  })
})

describe('entities are read before a page is checked', () => {
  it('decodes the plain signs and the invisible ones', () => {
    refusedEach('remote-url', ['Mirror github&period;com&sol;bluefin&hyphen;co&sol;core.'])
    refusedEach('absolute-path', ['Read &sol;app&sol;clients&sol;bluefin&period;yml.'])
    refusedEach('tracker-key', [`As in ${'ZOR'}&dash;${142}.`])
    refusedEach('absolute-path', ['Read D&colon;&bsol;bluefin&lowbar;co.'])
  })
})

describe('a ticket key in any case', () => {
  it('is refused with three digits, or two in capitals', () => {
    refusedEach('tracker-key', [
      `The branch feat/${key('zor', 1423)}-export broke.`,
      `As in ${key('Zor', 142)}.`,
      `As in ${key('ZOR', 14)}.`,
      // A tracker prefix may be a folder word; a number is not expected after it.
      `As in ${key('APP', 231)} and ${key('web', 1423)}.`
    ])
  })

  it('passes a word a number follows', () => {
    passEach([
      `Free ${key('port', 3000)}, ${key('exit', 137)}, ${key('code', 137)}, ${key('http', 404)}.`,
      `Use ${key('UTF', 16)}, ${key('sha', 256)}, ${key('iso', 8601)}, ${key('AES', 256)}.`,
      `Use text-${key('gray', 500)} and bg-${key('blue', 600)}, ${key('chmod', 600)} too.`,
      `${key('porta', 5432)} e ${key('erro', 500)}.`,
      `${key('zor', 14)} is two digits in lower case.`,
      'A run is 550e8400-e29b-41d4-dead-446655440000.'
    ])
  })

  it('reads two digits in the file name when the title writes the word in capitals', () => {
    const at = (title: string, slug: string): string =>
      locatePrivacy({ title, slug, body: 'Retry.' }, ctx).kinds.join('+')
    const zor = `${key('zor', 14)}-came-back`
    expect(at('ZOR 14 came back', zor)).toBe('tracker-key')
    expect(at('Zor 14 came back', zor)).toBe('')
    expect(at('Node 22 came back', `${key('node', 22)}-came-back`)).toBe('')
    expect(at('HTTP 404 came back', `${key('http', 404)}-came-back`)).toBe('')
    expect(at('PROJ 231 came back', 'proj-231-came-back')).toBe('tracker-key')
    const port = `${key('port', 5432)}-and-exit-${key('code', 137)}`
    expect(at('Port 5432 and exit code 137', port)).toBe('')
  })
})

describe('a key in capitals is excused by the name of a standard only', () => {
  it('refuses the words a number merely follows', () => {
    refusedEach('tracker-key', [
      `As in ${key('PAGE', 231)}.`,
      `As in ${key('SET', 142)}.`,
      `As in ${key('TOP', 1423)}.`,
      `Free ${key('PORT', 3000)}.`,
      `Use ${key('NODE', 22)}.`
    ])
  })

  it('passes the standards, and the same words in lower case', () => {
    passEach([
      `Parse ${key('RFC', 7231)} dates, ${key('ISO', 8601)}, ${key('UTF', 16)} and ${key('SHA', 256)}.`,
      `An ${key('ARM', 64)} build over ${key('BASE', 64)} and ${key('TLS', 13)}.`,
      `Free ${key('page', 231)}, ${key('set', 142)} and ${key('top', 1423)}.`
    ])
    const page = { title: 'Page 231 came back', slug: `${key('page', 231)}-came-back`, body: 'x' }
    expect(locatePrivacy(page, ctx).kinds).toEqual([])
  })
})

describe('an underscore inside a name is read like a hyphen', () => {
  const denied = (text: string): string[] =>
    checkGlobalPrivacy(text, { ...ctx, denyTerms: ['zorblat', 'Jane Quillfeather'] })

  it('refuses the name split by underscores', () => {
    for (const text of [
      'Ask Zor_blat.',
      'Ask _Zor_blat.',
      'Ask __Zor__blat.',
      'The z_o_r_b_l_a_t job.',
      'Ask Quill_feather, Jane Quill_feather.'
    ]) {
      expect(denied(text), text).toContain('denylist')
    }
  })

  it('leaves a name split by dots or spaces, and ordinary identifiers', () => {
    for (const text of [
      'Ask Zor.blat.',
      'Ask Zor bl at.',
      'Set node_modules and max_old_space_size.'
    ]) {
      expect(denied(text), text).toEqual([])
    }
  })
})

describe('a refusal says where', () => {
  it('names the fields, and nothing of what matched', () => {
    const found = locatePrivacy(
      {
        title: 'PROJ 231 came back',
        slug: 'proj-231-came-back',
        body: 'Read /app/clients/bluefin/config.yml.',
        note: `As in ${key('ZOR', 142)}.`
      },
      ctx
    )
    expect(found.where).toEqual(['file name', 'text', 'note'])
    expect(found.kinds).toEqual(['absolute-path', 'tracker-key'])
    expect(JSON.stringify(found)).not.toMatch(/bluefin|ZOR|231/i)
  })
})

describe('the names a repository forbids', () => {
  const terms = (checkout: string, remotes: string[] = [], denylist: string[] = []): string[] =>
    denyTermsFor({ checkout: `/home/dev/${checkout}`, home: '/home/dev', remotes, denylist })

  it('leaves out a name made of ordinary words only', () => {
    for (const name of ['web-api', 'electron-shell', 'postgres-backup', 'react-dashboard']) {
      expect(terms(`code/${name}`, [`git@github.com:vandelay/${name}.git`]), name).toEqual([
        'vandelay'
      ])
    }
    expect(terms('code/acme-monorepo')).toEqual(['acme-monorepo', 'acme'])
    expect(terms('code/web-api', [], ['web-api'])).toEqual(['web-api'])
    expect(terms('code/WebApiServer')).toEqual([])
  })

  it('counts three letters as a whole word, and never one or two', () => {
    expect(terms('bim/my-ai', ['git@host.example:abc/x1.git'])).toEqual(
      expect.arrayContaining(['bim', 'abc'])
    )
    expect(terms('bim/my-ai')).not.toContain('my')
    expect(terms('bim/my-ai')).not.toContain('ai')
    const abc = { ...ctx, denyTerms: ['abc'] }
    expect(checkGlobalPrivacy('Ask ABC first.', abc)).toEqual(['denylist'])
    expect(checkGlobalPrivacy('The abcd and dabc words.', abc)).toEqual([])
  })

  it('takes the parent folder of a local or bundle remote', () => {
    for (const remote of [
      '/home/dev/mirrors/vandelay/ledger.git',
      '../bundles/vandelay/ledger.bundle',
      'file:///srv/mirrors/vandelay/ledger.git'
    ]) {
      expect(terms('code/x', [remote]), remote).toEqual(
        expect.arrayContaining(['vandelay', 'ledger'])
      )
    }
    expect(terms('code/x', ['/home/dev/mirrors/ledger.git'])).not.toContain('mirrors')
  })
})

describe('mail addresses and hosts of an inside network', () => {
  it('refuses them', () => {
    refusedEach('email', [
      'Write to jane@vandelay.io.',
      'Write to jane@vandelay.example.',
      'Ask j.doe+x@mail.vandelay.co.uk.'
    ])
    refusedEach('internal-host', [
      'Query jenkins.vandelay.corp first.',
      'Query jenkins.example-corp.internal first.',
      'The db is db-prod.zorblat.internal:5432.',
      'Open http://grafana.lan/d/1.',
      'Use printer.zorblat.local.',
      'See wiki.zorblat.intranet.'
    ])
  })

  it('passes the ordinary ones', () => {
    passEach([
      'Use user@example.com or bot@example.org, and root@localhost.',
      'Run ssh -T git@github.com first.',
      'Ship icon@2x.png and enable getty@tty1.service.',
      'Install lodash@4.17.21 and actions/checkout@v4.',
      'Reach the host at host.docker.internal.',
      'Put secrets in .env.local, settings.local.json and CLAUDE.local.md.',
      'Keep zorblat.local.json out of git.',
      'Python keeps per-thread state in threading.local.',
      'Binaries in ~/.local/bin, and api.example.local is fake.'
    ])
  })
})

/** The lists are filled by family. Each row is one family, never one word. */
describe('the word lists, family by family', () => {
  const capitals = (...names: [string, number | string][]): string[] =>
    names.map(([letters, n]) => `We follow ${letters}-${n} here.`)

  const FAMILIES: [string, string[]][] = [
    ['time zones', capitals(['GMT', '03'], ['UTC', '03'], ['BRT', '03'], ['CEST', '02'])],
    ['runtimes and kits', capitals(['JDK', 17], ['JRE', 11], ['JEP', 444], ['NDK', 26])],
    ['language rules', capitals(['PSR', 12], ['PEP', 668], ['JSR', 310], ['ES', 2022])],
    ['hardware and formats', capitals(['DDR', 16], ['DIN', 476], ['NBR', 5891], ['COVID', 19])],
    ['cryptography and HTTP', capitals(['HMAC', 256], ['ECDSA', 384], ['HTTP', 404])],
    [
      'places of Linux',
      [
        'Look in /var/log/syslog and /var/log/journal.',
        'Edit /etc/udev/rules.d and /etc/apt/sources.list.d.',
        'Layers are in /var/lib/docker/overlay2.'
      ]
    ],
    [
      'places of macOS and Windows',
      [
        'Plists go in ~/Library/LaunchAgents and /Library/LaunchDaemons.',
        'Clear ~/Library/Developer/Xcode/DerivedData.',
        'Edit C:\\Windows\\System32\\drivers\\etc\\hosts.'
      ]
    ],
    [
      'package managers',
      [
        'Homebrew is in /opt/homebrew/bin and /usr/local/Cellar.',
        'Look in /home/linuxbrew/.linuxbrew/bin, /nix/store and /snap/bin.'
      ]
    ],
    [
      'databases and servers',
      [
        'Data is in /var/lib/elasticsearch and /var/lib/clickhouse.',
        'Edit /etc/rabbitmq and /etc/haproxy/haproxy.cfg.'
      ]
    ],
    [
      'languages, tools and editors',
      [
        'Set it in /usr/lib/jvm/openjdk and /var/lib/jenkins.',
        'Install under /opt/gradle, /opt/terraform or /opt/pycharm.'
      ]
    ]
  ]

  it.each(FAMILIES)('passes %s', (_family, samples) => {
    passEach(samples)
  })

  // A title becomes a file name in lower case with dashes, so the word sits against the year.
  it('passes a preposition or a conjunction before a year, in a file name', () => {
    const words =
      'de desde durante apos antes depois ate em para por com sem sob contra entre quando como ' +
      'porque pois mas nem ja so ' +
      'since until during after before by from in of on for with without within around near past'
    passEach(words.split(' ').map((word) => `the-zone-${word}-2019`))
  })

  it('still reads a company name as a name', () => {
    for (const word of ['vercel', 'cloudflare', 'snowflake', 'datadog', 'sentry', 'oracle']) {
      refusedEach('absolute-path', [`Look in /opt/${word}/bin.`])
    }
  })
})

describe('a standard that is also an everyday word or a tracker prefix', () => {
  const words =
    'BASE CAT ED ARM RJ CP CR EN TC DES ES RS MD STD SOC CSS HTML ARIA ABI POLY CHACHA CEP'.split(
      ' '
    )

  it('excuses no key in capitals', () => {
    refusedEach(
      'tracker-key',
      words.map((word) => `${key(word, 231)} asked for it.`)
    )
    // A time zone is followed by its offset, never by a ticket number.
    refusedEach(
      'tracker-key',
      ['EST', 'IST', 'BST', 'UTC', 'PST'].map((zone) => `${key(zone, 231)} asked for it.`)
    )
  })

  it('passes the pairs that are real uses, and the offsets of a time zone', () => {
    const pairs: [string, number | string][] = [
      ['RJ', 45],
      ['BASE', 64],
      ['ED', 25519],
      ['ARM', 64],
      ['CP', 1252],
      ['RS', 232],
      ['TC', 39],
      ['ES', 2022],
      ['POLY', 1305],
      ['CHACHA', 20],
      ['EST', '05'],
      ['UTC', 12]
    ]
    passEach(pairs.map(([word, n]) => `We follow ${key(word, n)} here.`))
    passEach(['Plug the CAT-6 cable in.'])
  })

  it('still excuses them in lower case', () => {
    // `cr` was never on a list.
    const listed = words.filter((word) => word !== 'CR')
    passEach(listed.map((word) => `see ${key(word.toLowerCase(), 231)} there`))
  })
})

/** A token gives every reading it can be cut into; one that is listed is enough. */
describe('the readings of a token', () => {
  const TOKENS: [string, string, string][] = [
    ['grep -n', 'src/a/b.ts:41:export', 'src/a/b.ts'],
    ['a Ruby backtrace', 'app/m/v.rb:12:in', 'app/m/v.rb'],
    ['module:name', 'src/v/app:create_app', 'src/v/app'],
    ['unit file:Key', 'deploy/v.service:ExecStart', 'deploy/v.service'],
    ['a revision', 'main:src/a/b.ts', 'src/a/b.ts'],
    ['a revision with a line', 'HEAD~1:src/a/b.ts:41', 'src/a/b.ts'],
    ['a test name', 'tests/a/test_b.py::test_c', 'tests/a/test_b.py'],
    ['webpack', 'webpack:///src/a/b.ts:41', 'src/a/b.ts'],
    ['webpack with ./', 'webpack:///./src/a/b.ts:41:7', 'src/a/b.ts'],
    ['webpack with a name', 'webpack://app/src/a/b.ts', 'src/a/b.ts'],
    ['webpack-internal', 'webpack-internal:///./src/a/b.ts?12ab', 'src/a/b.ts'],
    ['file address', 'file://./src/a/b.ts', 'src/a/b.ts'],
    ['editor address', 'vscode://file/src/a/b.ts:12', 'src/a/b.ts'],
    ['dev server', 'http://localhost:5173/src/a/b.ts?t=1', '/src/a/b.ts'],
    ['dev server with a line', 'https://dev.example.com/src/a/b.ts:41:7', '/src/a/b.ts'],
    ['a shell variable', '$ROOT/src/a/b.ts', 'src/a/b.ts'],
    ['a Windows variable', '%APPDATA%/zorblat/b.ts', 'zorblat/b.ts'],
    ['the #/ alias', '#/clients/brightwater', 'clients/brightwater'],
    ['a grep -C line', `src/a/b.${key('ts', 41)}-`, 'src/a/b.ts'],
    ['a file name that holds such a run', 'docs/notes.v-2-final.md', 'docs/notes.v-2-final.md']
  ]

  it.each(TOKENS)('reads %s', (_form, token, path) => {
    expect(pathsOf(token)).toContain(path)
  })

  it('takes a page of a site for no file', () => {
    expect(pathsOf('http://zorblat.example/clients/brightwater')).toEqual([])
    expect(pathsOf('https://zorblat.example/clients/brightwater?file=a.ts#b.ts')).toEqual([])
  })
})

describe('the leading folders of a reading', () => {
  it('are two names or more, longest first, and no deeper than the list', () => {
    expect(leadingParts('src/zorblat/brightwater/$', 3)).toEqual([
      'src/zorblat/brightwater',
      'src/zorblat'
    ])
    expect(leadingParts('brightwater/$', 3)).toEqual(['brightwater/$'])
    expect(leadingParts('/clients/brightwater/x', 3)).toEqual(['/clients/brightwater/x'])
  })
})

describe('a date in a file name', () => {
  const inName = (slug: string): string =>
    locatePrivacy({ title: 'A lesson', slug, body: 'Retry once.' }, ctx).kinds.join('+')

  it('is no ticket key: a word, a year, two digits', () => {
    for (const slug of [`dates-like-${key('zor', 2026)}-01-01`, `since-${key('zor', 1999)}-12`]) {
      expect(inName(slug), slug).toBe('')
    }
  })

  it('is a date in the file name only: a text writes its dates with spaces around them', () => {
    refusedEach('tracker-key', [`see ${key('zor', 2026)}-01 there`])
  })

  it('leaves a key that is not followed by a month', () => {
    for (const slug of [
      `${key('zor', 1423)}-01-export`,
      `${key('zor', 2026)}-export`,
      `${key('zor', 2026)}-1`,
      `${key('zor', 2100)}-01`
    ]) {
      expect(inName(slug), slug).toBe('tracker-key')
    }
  })
})

it('passes the folders a system tool keeps under its own', () => {
  passEach([
    'Certbot renews into /etc/letsencrypt/live, so mount that folder read only.',
    'Hooks are in /etc/letsencrypt/renewal-hooks/deploy and certs in /etc/letsencrypt/archive.'
  ])
})

describe('listed names with a space', () => {
  const listed = (path: string): { parts: string[]; isFile: boolean } => ({
    parts: path.split('/'),
    isFile: true
  })

  it('are found from two names up, unless the words are ordinary', () => {
    const files = [listed('docs/brightwater notes/plan.md'), listed('docs/test data/index.md')]
    const found = spacedPathsIn(files, 'see brightwater notes/plan and docs/test data/index.md')
    expect(found).toEqual(['brightwater notes/plan'])
  })

  it('takes a long page and 10,000 such files in one pass', () => {
    const files = Array.from({ length: 10_000 }, (_, i) =>
      listed(`docs/my notes ${i % 100}/weekly plan/page ${i}.md`)
    )
    const line = 'write it in my notes 3/weekly plan and page 3 , then close it. '
    const said = line.repeat(3300).slice(0, 200_000)
    const start = performance.now()
    expect(spacedPathsIn(files, said)).toContain('my notes 3/weekly plan')
    // Loose on purpose: a looser machine must not fail it, one pass per file must.
    expect(performance.now() - start).toBeLessThan(1500)
  })
})

// ---- On disk --------------------------------------------------------------------

interface Repo {
  checkout: string
  memoryDir: string
}

let home: string
let count = 0

function git(cwd: string, ...args: string[]): void {
  execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.name=p', '-c', 'user.email=p@example.invalid', ...args],
    {
      stdio: 'ignore'
    }
  )
}

async function put(file: string, content = 'x\n'): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
}

async function makeRepo(rel: string, files: string[] = [], init = true): Promise<Repo> {
  const checkout = path.join(home, rel)
  await fs.mkdir(checkout, { recursive: true })
  for (const file of files) await put(path.join(checkout, file))
  if (init) {
    git(checkout, 'init', '-q')
    git(checkout, 'add', '-A')
    git(checkout, 'commit', '-qm', 'init', '--allow-empty')
  }
  return { checkout, memoryDir: path.join(checkout, '.harnu', 'memory') }
}

async function typed(
  repo: Repo,
  body: string,
  // `no` is a word a number follows, so a three-digit counter is no ticket key.
  title = `Lesson no ${++count}`,
  extra: { taint?: 'tool-output' } = {}
): Promise<string> {
  const name = `gotcha-${++count}`
  await put(
    path.join(repo.memoryDir, 'pages', `${name}.md`),
    renderTypedPage(
      {
        id: 'e-0a1b2c3d',
        kind: 'gotcha',
        title,
        valid_from: '2026-12-01',
        author: 'agent',
        evidence: ['[[sessions/2026-12-01-abcd1234]]'],
        ...extra
      },
      `${body}\n`
    )
  )
  return `pages/${name}`
}

const freshRoot = (): string => globalRoot(path.join(home, 'roots', String(++count)))

const propose = async (
  root: string,
  repo: Repo,
  body: string,
  over: { folder?: string; title?: string; taint?: 'tool-output' } = {}
): Promise<ProposeResult> =>
  proposeGlobalPage(root, {
    ...repo,
    ...(over.folder ? { folder: over.folder } : {}),
    page: await typed(repo, body, over.title, over.taint ? { taint: over.taint } : {}),
    proposedBy: 'agent',
    now: NOW,
    home
  })

const tried = async (repo: Repo, body: string, folder?: string): Promise<string> => {
  const res = await propose(freshRoot(), repo, body, { folder })
  return res.ok ? 'ok' : (res.kinds?.join('+') ?? res.error)
}

const accept = (root: string, id: string): ReturnType<typeof acceptProposal> =>
  acceptProposal(root, id, { now: NOW, home })

async function proposed(root: string, repo: Repo, body = 'Retry the call once.'): Promise<string> {
  const res = await propose(root, repo, body)
  if (!res.ok) throw new Error(`not proposed: ${res.error} ${res.detail}`)
  return res.proposalId
}

beforeAll(async () => {
  home = await mkRealTmpAsync('harnu-rules-')
})
afterAll(async () => {
  await fs.rm(home, { recursive: true, force: true })
})

/** Every listed path, wrapped in twelve ways. */
describe('a listed path inside other text', () => {
  const FILES = [
    'src/customers/vintervale/pricing.ts',
    'spec/models/vintervale_spec.rb',
    'app/models/vintervale.rb',
    'src/vintervale/app.py',
    'deploy/vintervale.service'
  ]
  const WRAPS: ((path: string) => string)[] = [
    (p) => `${p}:41:export`,
    (p) => `${p}:12:in`,
    (p) => `${p.replace(/\.[^./]+$/, '')}:create_app`,
    (p) => `${p}:ExecStart`,
    (p) => `main:${p}:41`,
    (p) => `(webpack:///${p}:41)`,
    (p) => `webpack:///./${p}:41:7`,
    (p) => `webpack://app/${p}`,
    (p) => `webpack-internal:///./${p}?1234`,
    (p) => `app://-/${p}#L3`,
    (p) => `http://localhost:5173/${p}?t=1`,
    (p) => `https://dev.example.com/${p}:41:7`,
    (p) => `${p}-41-  return`
  ]

  it('is refused in every one of them', async () => {
    const repo = await makeRepo('dev/wrapped', FILES)
    const passed: string[] = []
    for (const file of FILES) {
      for (const wrap of WRAPS) {
        const got = await tried(repo, `At ${wrap(file)} it fails`)
        if (!got.includes('repo-path')) passed.push(`${wrap(file)} -> ${got}`)
      }
    }
    expect(passed).toEqual([])
  }, 60_000)
})

/** The folder in front names the client, whatever the last part says. */
describe('a path that ends in something no file carries', () => {
  const FILES = [
    'src/customers/vintervale/pricing.ts',
    'src/vintervale/app.py',
    'config/vintervale/app.php',
    'src/main/index.ts',
    '.github/workflows/ci.yml',
    'packages/api/src/index.ts'
  ]
  const ENDS = [
    '${name}',
    '${name}.ts',
    '$NAME',
    '%s.json',
    'invoice.ts',
    'new/deeper/file.ts',
    '**/*.ts',
    '{pricing,tax}.ts',
    '[slug].vue'
  ]
  let repo: Repo
  beforeAll(async () => {
    repo = await makeRepo('dev/folders', FILES)
  })

  it('is refused for the folder, in every one of them', async () => {
    const passed: string[] = []
    for (const file of FILES.slice(0, 3)) {
      const folder = path.dirname(file)
      const inner = folder.slice(folder.indexOf('/') + 1)
      for (const end of ENDS) {
        for (const written of [
          `${folder}/${end}`,
          `@/${folder}/${end}`,
          `$ROOT/${folder}/${end}`
        ]) {
          const got = await tried(repo, `Look in ${written} for it`)
          if (!got.includes('repo-path')) passed.push(`${written} -> ${got}`)
        }
      }
      // From inside a package: two names are enough.
      if (inner.includes('/')) {
        const got = await tried(repo, `Look in ./${inner}/\${name} for it`)
        if (!got.includes('repo-path')) passed.push(`./${inner}/\${name} -> ${got}`)
      }
    }
    expect(passed).toEqual([])
  }, 60_000)

  it('passes a new file in folders of ordinary words, and a route', async () => {
    for (const written of [
      'src/main/index.ts',
      'src/main/brightwater.ts',
      '.github/workflows/deploy-x.yml',
      'packages/api/src/new-file.ts',
      '/customers/vintervale/{id}',
      'http://zorblat.example/customers/vintervale/{id}'
    ]) {
      expect(await tried(repo, `Look in ${written} for it`), written).toBe('ok')
    }
  })
})

describe('a folder name with a space', () => {
  let repo: Repo
  beforeAll(async () => {
    repo = await makeRepo('dev/spaced', [
      'src/index.ts',
      'docs/Brightwater Notes/plan.md',
      'docs/test data/index.md'
    ])
  })

  it('is found in the text, from two names up', async () => {
    const passed: string[] = []
    for (const written of [
      'See docs/Brightwater Notes/plan.md.',
      'Open Brightwater Notes/plan first',
      'The folder docs/brightwater notes has it',
      'See docs\\Brightwater Notes\\plan.md',
      'See [it](docs/Brightwater%20Notes/plan.md)',
      'See docs/Brightwater\nNotes/plan.md'
    ]) {
      const got = await tried(repo, written)
      if (!got.includes('repo-path')) passed.push(`${written} -> ${got}`)
    }
    expect(passed).toEqual([])
  })

  it('leaves ordinary words', async () => {
    for (const written of ['See docs/test data/index.md', 'Keep test data small']) {
      expect(await tried(repo, written), written).toBe('ok')
    }
  })
})

describe('the paths of the repository that proposes', () => {
  it('asks git, in the proposing folder and in the main checkout', async () => {
    const repo = await makeRepo('dev/shop', [
      'src/main/index.ts',
      'packages/storefront/src/billing/invoice-export.ts'
    ])
    await put(path.join(repo.checkout, '.gitignore'), 'ignored/\n')
    await put(path.join(repo.checkout, 'ignored', 'zorblat.ts'))
    const tree = path.join(home, 'dev/shop-wt')
    git(repo.checkout, 'worktree', 'add', '-q', '-b', 'topic', tree)
    await put(path.join(tree, 'docs/clients/brightwater/notes.md'))

    expect(await tried(repo, 'The bug is in billing/invoice-export.ts of that package.')).toBe(
      'repo-path'
    )
    expect(await tried(repo, 'See docs/clients/brightwater/notes.md.', tree)).toBe('repo-path')
    // A file git ignores is not one of the repository's.
    expect(await tried(repo, 'Read ignored/zorblat.ts.')).toBe('ok')
    // Ordinary words name no one, though the folder is there.
    expect(await tried(repo, 'Start from src/main/index.ts.')).toBe('ok')

    const root = freshRoot()
    const res = await propose(root, repo, 'Keep later/brightwater.md short.', { folder: tree })
    if (!res.ok) throw new Error(res.detail)
    await put(path.join(tree, 'later', 'brightwater.md'))
    expect(await accept(root, res.proposalId)).toMatchObject({
      ok: false,
      kinds: ['repo-path'],
      where: ['text']
    })
    // With the worktree gone, the main checkout alone answers.
    git(repo.checkout, 'worktree', 'remove', '--force', tree)
    expect(await accept(root, res.proposalId)).toMatchObject({ ok: true })
  })

  it('reads the disk of a folder with no git', async () => {
    const repo = await makeRepo(
      'dev/loose',
      ['docs/zorblat/plan.md', 'node_modules/zorblat/a.js'],
      false
    )
    expect(await tried(repo, 'Read docs/zorblat/plan.md.')).toBe('repo-path')
    expect(await tried(repo, 'Read node_modules/zorblat/a.js.')).toBe('ok')
  })
})

/** Stamps as Harnu writes them and as a hand may dress them, each naming a branch or an entry. */
const DRESSED_STAMPS = [
  '> provenance: author=agent · branch=feat/marlin-vault · session=abcd1234',
  '- > provenance: branch feat/marlin-vault',
  '**provenance:** branch feat/marlin-vault',
  '**Provenance**: session abcd1234',
  '_provenance_: commit 0a1b2c3d on feat/marlin-vault',
  '* _entry_: e-0a1b2c3d · valid_from=2026-12-01',
  '1. provenance: sha 0a1b2c3d',
  '2) `provenance:` branch feat/marlin-vault',
  '  + __entry__: e-0a1b2c3d',
  '- [x] ~~provenance~~: branch feat/marlin-vault',
  '### provenance: branch feat/marlin-vault',
  '>* **entry:** e-0a1b2c3d'
]
/** Sentences that only begin like one. */
const PLAIN_SENTENCES = [
  'Provenance: check where the image came from.',
  '- **Provenance:** always record who built an artifact.',
  'Entry: the first line of the log is the one to read.',
  '* _entry_: add one per release.',
  'The provenance: field names a branch, so keep it out.',
  'Keep a branch per fix; its provenance is the commit.',
  `Provenance: compare the ${key('SHA', 256)} of the image with the published one.`
]
/** A stamp in a table row, or inside HTML tags. */
const BOXED_STAMPS = [
  '| provenance: | branch feat/marlin |',
  '| entry: e-0a1b2c3d | marlin |',
  '<b>provenance:</b> branch feat/marlin',
  '<p><strong>provenance</strong>: session abcd1234</p>',
  '<tr><td>provenance:</td><td>branch feat/marlin</td></tr>'
]

describe('a stamp in a table row or in HTML tags', () => {
  it('goes, the whole line, and other rows and tags stay', () => {
    const kept = [
      '| setting | value |',
      '<b>Note:</b> retry once.',
      '| provenance: | where an image came from |'
    ]
    const out = stripStamps([...BOXED_STAMPS, ...kept].join('\n'))
    expect(out.trim().split('\n')).toEqual(kept)
  })
})

const STAMPED = ['Retry the call once.', '', ...DRESSED_STAMPS, '', ...PLAIN_SENTENCES].join('\n')

describe('a stamp in any Markdown dress', () => {
  const expectStripped = (body: string): void => {
    for (const stamp of DRESSED_STAMPS) expect(body, stamp).not.toContain(stamp.trim())
    expect(body).not.toMatch(/marlin|abcd1234|e-0a1b2c3d|0a1b2c3d/)
    for (const sentence of PLAIN_SENTENCES) expect(body).toContain(sentence)
    expect(body).toContain('Retry the call once.')
  }

  it('is stripped, and a sentence that only begins like one stays', () => {
    expectStripped(stripStamps(STAMPED))
  })

  it('is stripped when the page is proposed and again when it is accepted', async () => {
    const repo = await makeRepo('dev/stamped')
    const root = freshRoot()
    const id = await proposed(root, repo, STAMPED)
    const file = path.join(root, 'pending', `${id}.md`)
    const waiting = await fs.readFile(file, 'utf8')
    expectStripped(waiting)

    // Stamps put back into the waiting file by hand do not reach the accepted page.
    await fs.writeFile(file, `${waiting.trimEnd()}\n\n${DRESSED_STAMPS.join('\n')}\n`)
    const done = await accept(root, id)
    expect(done).toMatchObject({ ok: true })
    if (!done.ok) return
    expectStripped(
      await fs.readFile(path.join(root, ...done.page.split('/').slice(1)) + '.md', 'utf8')
    )
  })
})

/** One row per way a developer writes a path. */
const PATH_FORMS: [string, string][] = [
  ['dot slash', './src/clients/brightwater.ts'],
  ['dot dot', '../clients/brightwater.ts'],
  ['a run of dot dot', '../../../clients/brightwater.ts'],
  ['diff old side', 'a/src/clients/brightwater.ts'],
  ['diff new side', 'b/src/clients/brightwater.ts'],
  ['alias at', '@/clients/brightwater.ts'],
  ['alias tilde', '~/clients/brightwater.ts'],
  ['revision branch', 'main:src/clients/brightwater.ts'],
  ['revision offset', 'HEAD~1:src/clients/brightwater.ts'],
  ['line', 'src/clients/brightwater.ts:12'],
  ['line and column', 'src/clients/brightwater.ts:12:3'],
  ['line anchor', 'src/clients/brightwater.ts#L12'],
  ['any anchor', 'src/clients/brightwater.ts#rounding'],
  ['query', 'src/clients/brightwater.ts?raw'],
  ['query with value', 'src/clients/brightwater.ts?v=2/a'],
  ['test name', 'tests/billing/test_brightwater.py::test_rounding'],
  ['class and method', 'tests/billing/test_brightwater.py::Totals::test_rounding'],
  ['controller method', 'app/Models/BrightwaterOrder@total'],
  ['full stop', 'src/clients/brightwater.ts.'],
  ['comma', 'src/clients/brightwater.ts,'],
  ['backslash', 'app\\Models\\BrightwaterOrder.php'],
  ['namespace', 'App\\Models\\BrightwaterOrder'],
  ['namespace method', 'App\\Models\\BrightwaterOrder::total()'],
  ['no extension', '../clients/brightwater'],
  ['import without extension', "'@/clients/brightwater'"],
  ['folder of an index', '../portals/brightwater'],
  ['letter case', 'Src/Clients/Brightwater.ts'],
  ['one name after dot dot', '../brightwater'],
  ['one folder after dot dot', '../../zorblat'],
  ['one name after dot slash', './BrightwaterBadge'],
  ['one name after alias', '@/BrightwaterBadge.vue']
]
/** Nothing of the repository, or nothing but ordinary words. */
const NOT_ITS_PATHS = [
  '../billing',
  './index',
  '../contoso',
  '../../contoso/brightwater-notes',
  'src/index.ts',
  'and/or',
  'main:src/index.ts',
  '/clients/brightwater',
  'billing.brightwater',
  'BrightwaterOrder.php'
]

describe('a path the way people write it', () => {
  let repo: Repo
  beforeAll(async () => {
    repo = await makeRepo('dev/forms', [
      'src/index.ts',
      'src/clients/brightwater.ts',
      'src/components/BrightwaterBadge.vue',
      'tests/billing/test_brightwater.py',
      'app/Models/BrightwaterOrder.php',
      'src/portals/brightwater/index.ts',
      'packages/zorblat/index.ts'
    ])
  })

  it('is compared as the plain path it names', async () => {
    const passed: string[] = []
    for (const [form, written] of PATH_FORMS) {
      const got = await tried(repo, `Open ${written} first`)
      if (!got.includes('repo-path')) passed.push(`${form}: ${written} -> ${got}`)
    }
    expect(passed).toEqual([])
  })

  it('leaves what names no file of the repository', async () => {
    const refused: string[] = []
    for (const written of NOT_ITS_PATHS) {
      const got = await tried(repo, `Open ${written} first`)
      if (got !== 'ok') refused.push(`${written} -> ${got}`)
    }
    expect(refused).toEqual([])
  })
})

describe('an accept that was half done', () => {
  it('publishes once when the proposal cannot be removed', async () => {
    const repo = await makeRepo('dev/half')
    const root = freshRoot()
    const id = await proposed(root, repo)
    await fs.chmod(path.join(root, 'pending'), 0o500)
    try {
      const first = await accept(root, id)
      expect(first).toMatchObject({ ok: true, uncleared: true })
      expect(await accept(root, id)).toMatchObject({ ok: true, uncleared: true })
      expect(await rejectProposal(root, id)).toMatchObject({
        ok: false,
        error: 'PROPOSAL_ACCEPTED'
      })
    } finally {
      await fs.chmod(path.join(root, 'pending'), 0o700)
    }
    const last = await accept(root, id)
    expect(last).toMatchObject({ ok: true })
    expect(last).not.toHaveProperty('uncleared')
    expect(await readGlobalPages(root)).toHaveLength(1)
    expect((await listGlobal(root)).pending).toEqual([])
  })

  it('writes nothing new when the proposal outlived its page', async () => {
    const repo = await makeRepo('dev/crash')
    const root = freshRoot()
    const id = await proposed(root, repo)
    const file = path.join(root, 'pending', `${id}.md`)
    const kept = await fs.readFile(file, 'utf8')
    const sources = await fs.readFile(path.join(root, 'sources.json'), 'utf8')
    const first = await accept(root, id)
    await fs.writeFile(file, kept)
    await fs.writeFile(path.join(root, 'sources.json'), sources)
    expect(await accept(root, id)).toEqual(first)
    expect(await readGlobalPages(root)).toHaveLength(1)
    expect(await rejectProposal(root, id)).toMatchObject({ error: 'PROPOSAL_NOT_FOUND' })
  })
})

describe('a note that points at another page', () => {
  it('is not taken for this proposal', async () => {
    const repo = await makeRepo('dev/other')
    const root = freshRoot()
    const id = await proposed(root, repo)
    const file = path.join(root, 'pending', `${id}.md`)
    const kept = await fs.readFile(file, 'utf8')
    const sources = await fs.readFile(path.join(root, 'sources.json'), 'utf8')
    const first = await accept(root, id)
    if (!first.ok) throw new Error(first.detail)
    const page = path.join(root, 'gotchas', `${first.page.split('/')[2]}.md`)
    const theirs = (await fs.readFile(page, 'utf8')).replace('Retry the call once.', 'Theirs.')
    await fs.writeFile(page, theirs)
    await fs.writeFile(file, kept)
    await fs.writeFile(path.join(root, 'sources.json'), sources)

    const again = await accept(root, id)
    expect(again).toMatchObject({ ok: true, page: `${first.page}-2` })
    expect(await fs.readFile(page, 'utf8')).toBe(theirs)
  })
})

describe('one file that cannot be read', () => {
  it('does not hide the others, and is said once', async () => {
    const repo = await makeRepo('dev/broken')
    const root = freshRoot()
    await accept(root, await proposed(root, repo))
    await proposed(root, repo)
    const bad = path.join(root, 'rules', 'bad.md')
    const waiting = path.join(root, 'pending', 'p-0000bad0.md')
    for (const file of [bad, waiting]) {
      await put(file)
      await fs.chmod(file, 0o000)
    }
    if (process.getuid?.() === 0) return
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await readGlobalPages(root)).toHaveLength(1)
      expect((await listGlobal(root)).accepted).toHaveLength(1)
      expect((await listGlobal(root)).pending).toHaveLength(1)
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('bad.md'))).toHaveLength(1)
    } finally {
      warn.mockRestore()
      await fs.chmod(bad, 0o600)
      await fs.chmod(waiting, 0o600)
    }
  })
})

describe('a page that quotes a tool', () => {
  it('says so while it waits, and not once it is accepted', async () => {
    const repo = await makeRepo('dev/quoting')
    const root = freshRoot()
    const res = await propose(root, repo, 'Retry the call once.', { taint: 'tool-output' })
    if (!res.ok) throw new Error(res.detail)
    expect((await listGlobal(root)).pending[0]).toMatchObject({ tainted: true })
    await accept(root, res.proposalId)
    const [file] = await fs.readdir(path.join(root, 'gotchas'))
    expect(await fs.readFile(path.join(root, 'gotchas', file), 'utf8')).not.toContain('taint')
  })
})
