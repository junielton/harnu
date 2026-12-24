/**
 * Memory U4 S-4, delta 1: the accidents the privacy check must stop, and the ordinary lessons it
 * must let through. A true lesson carries a client's name in a path or an address; nobody is
 * attacking it. Every name here is invented, and everything shaped like a ticket key is assembled at
 * run time. Real files and real git under a fake home.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { acceptProposal, globalRoot, proposeGlobalPage } from '../src/main/mcp/memory-global-store'
import {
  checkGlobalPrivacy,
  checkPagePrivacy,
  denyTermsFor,
  pageNeeds,
  type PrivacyContext
} from '../src/main/mcp/memory-global-core'
import { renderTypedPage, type TypedPageKind } from '../src/main/mcp/memory-pages-core'
import { mkRealTmpAsync } from './helpers/tmp'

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

interface Repo {
  checkout: string
  memoryDir: string
}

let home: string
let shop: Repo
let plain: Repo
let portal: Repo

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], { stdio: 'ignore' })
}

async function put(file: string, content = 'x\n'): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
}

async function makeRepo(rel: string, remote?: string): Promise<Repo> {
  const checkout = path.join(home, rel)
  await fs.mkdir(checkout, { recursive: true })
  git(checkout, 'init', '-q')
  if (remote) git(checkout, 'remote', 'add', 'origin', remote)
  return { checkout, memoryDir: path.join(checkout, '.harnu', 'memory') }
}

let count = 0

/** Propose one lesson from `repo`: `ok`, or the kinds it was refused for. */
async function tried(repo: Repo, title: string, body: string): Promise<string> {
  const kind: TypedPageKind = 'gotcha'
  const name = `gotcha-${++count}`
  await put(
    path.join(repo.memoryDir, 'pages', `${name}.md`),
    renderTypedPage(
      {
        id: 'e-0a1b2c3d',
        kind,
        title,
        valid_from: '2026-12-01',
        author: 'agent',
        evidence: ['[[sessions/2026-12-01-abcd1234]]']
      },
      `${body}\n`
    )
  )
  // A fresh root each time, so one lesson never collides with another by title.
  const root = globalRoot(path.join(home, 'roots', String(count)))
  const res = await proposeGlobalPage(root, {
    ...repo,
    page: `pages/${name}`,
    proposedBy: 'agent',
    now: NOW,
    home
  })
  if (res.ok) return 'ok'
  return res.kinds?.join('+') ?? res.error
}

const inShop = (body: string): Promise<string> => tried(shop, 'A lesson', body)

beforeAll(async () => {
  home = await mkRealTmpAsync('harnu-accidents-')
  shop = await makeRepo(
    'code/northwind-traders/web-api',
    'git@github.com:northwind-traders/web-api.git'
  )
  plain = await makeRepo('projects/app')
  portal = await makeRepo(
    'dev/lumen-works/customer-portal',
    'git@gitlab.com:lumen/web/customer-portal.git'
  )

  const accented = 'docs/relat\u00F3rios/cliente.md'
  const files = [
    accented,
    'src/billing/invoice-export.ts',
    'src/main/index.ts',
    'docs/clients/brightwater/notes.md',
    '.github/workflows/ci.yml',
    'gone/from/disk.ts'
  ]
  for (const file of files) await put(path.join(shop.checkout, file))
  git(shop.checkout, 'add', ...files)
  // Tracked and no longer on disk; and one on disk that git does not know.
  await fs.rm(path.join(shop.checkout, 'gone'), { recursive: true })
  await put(path.join(shop.checkout, 'local', 'only-here.txt'))
  await put(path.join(shop.checkout, 'local', 'configura\u00E7\u00E3o', 'a.txt'))
  await put(path.join(home, 'outside', 'secret-folder', 'file.txt'))
  await fs.symlink(path.join(home, 'outside'), path.join(shop.checkout, 'linked'))
  await put(path.join(shop.memoryDir, 'decisions.md'), '# Decisions\n')
  await put(path.join(shop.memoryDir, 'pages', 'rule-money.md'), 'x\n')
  await put(
    path.join(shop.memoryDir, 'roadmap', 'brightwater-export.md'),
    `---\nid: ${key('PROJ', 231)}\ntitle: "Export"\nstatus: ready\n---\n`
  )
  await put(path.join(shop.memoryDir, 'roadmap-archive', `${key('BUG', 77)}-old-fix.md`), 'x\n')
  await put(path.join(portal.checkout, '.harnu', 'private-denylist.txt'), 'Brightwater\n')
  await put(path.join(shop.checkout, '.harnu', 'private-denylist.txt'), 'Zorblat\n')
  await put(path.join(plain.checkout, 'src', 'index.ts'))
  await put(path.join(plain.checkout, 'config', 'app.json'))
})

afterAll(async () => {
  await fs.rm(home, { recursive: true, force: true })
})

describe('accidents that must not reach an accepted page', () => {
  it('a path that exists in the source repository', async () => {
    for (const body of [
      'The bug lives in src/billing/invoice-export.ts, make the job idempotent.',
      'Read `./src/billing/invoice-export.ts:42` first.',
      'On Windows that is src\\billing\\invoice-export.ts.',
      'docs/clients/brightwater/notes.md was shipped once.',
      'Look in docs/clients/brightwater/ before shipping.',
      'See [the notes](docs/clients/brightwater/notes.md).',
      'It was gone/from/disk.ts before.',
      'Leia docs/relat\u00F3rios/cliente.md antes.',
      'Or docs/relatorio\u0301s/ without the file.',
      'The file local/only-here.txt is not committed.',
      'Veja local/configura\u00E7\u00E3o/a.txt antes.',
      'Read /docs/clients/brightwater/notes.md.'
    ]) {
      expect(await inShop(body), body).toBe('repo-path')
    }
  })

  it('lets the conventional places and paths of nothing through', async () => {
    for (const body of [
      'Put CI in .github/workflows and nowhere else.',
      'The main process is under src/main.',
      'Tools live in node_modules/.bin.',
      'Choose input/output or and/or, never both.',
      'A folder named ../outside/secret-folder/file.txt is not looked at.',
      // Git lists the link itself and nothing behind it.
      'Do not follow linked/secret-folder/file.txt.',
      'The route /api/users/:id answers 404.',
      'Edit src/does/not/exist.ts.'
    ]) {
      expect(await inShop(body), body).toBe('ok')
    }
  })

  it('refuses the page when the repository cannot be read', async () => {
    const locked = path.join(shop.checkout, 'locked')
    await put(path.join(locked, 'a.txt'))
    await fs.chmod(locked, 0o000)
    try {
      if (process.getuid?.() !== 0) {
        expect(await inShop('Read locked/a.txt first.')).toBe('PROMOTE_UNCHECKED')
      }
    } finally {
      await fs.chmod(locked, 0o700)
    }
  })

  it('checks the paths again at accept', async () => {
    const name = 'gotcha-later'
    await put(
      path.join(shop.memoryDir, 'pages', `${name}.md`),
      renderTypedPage(
        {
          id: 'e-0a1b2c3d',
          kind: 'gotcha',
          title: 'Added later',
          valid_from: '2026-12-01',
          author: 'agent',
          evidence: ['[[sessions/2026-12-01-abcd1234]]']
        },
        'Keep later/client.md short.\n'
      )
    )
    const root = globalRoot(path.join(home, 'roots', 'accept'))
    const res = await proposeGlobalPage(root, {
      ...shop,
      page: `pages/${name}`,
      proposedBy: 'agent',
      now: NOW,
      home
    })
    if (!res.ok) throw new Error(res.detail)
    await put(path.join(shop.checkout, 'later', 'client.md'))
    expect(await acceptProposal(root, res.proposalId, { now: NOW, home })).toMatchObject({
      ok: false,
      error: 'PROMOTE_PRIVACY',
      kinds: ['repo-path']
    })
  })

  it('a full path', async () => {
    for (const body of [
      'Read it from /app/clients/bluefin/config.yml.',
      'It is under /workspaces/bluefin/build.',
      'Copy /usr/src/bluefin first.',
      'Edit /etc/nginx/sites-enabled/bluefin.conf.',
      'Look at /data/bluefin/dump.sql.',
      'D:/bluefin/build holds it.',
      'E:\\bluefin\\build holds it.',
      'The share is \\\\fileserver\\bluefin\\build.',
      'Set $HOME/clients/bluefin first.',
      'Or ${HOME}/bluefin.',
      'Or %USERPROFILE%\\bluefin.',
      'Or ~/clients/bluefin.',
      'Or ~/../bluefin.',
      'Open file:///C:/clients/bluefin/index.html.',
      'Open file://fileserver/bluefin.'
    ]) {
      expect(await inShop(body), body).toContain('absolute-path')
    }
    for (const body of [
      'Edit /etc/hosts, send noise to /dev/null and temporary files to /tmp.',
      'Start with /usr/bin/env bash.',
      'Mount /var/run/docker.sock only when you must.',
      'The route /api/users/:id is public.',
      'A registry in ~/.npmrc or ~/.config/npm wins, also $HOME/.ssh and %USERPROFILE%\\.gitconfig.',
      'Postgres keeps data in /var/lib/postgresql/data.',
      'Set WORKDIR /app and mount $(pwd)/data there.'
    ]) {
      expect(await inShop(body), body).toBe('ok')
    }
  })

  it('a repository address with no scheme or on a server of its own', async () => {
    for (const body of [
      'Mirror it from github.com/bluefin-co/payments-core first.',
      'Mirror it from gitlab.com/bluefin/core.',
      'Mirror it from https://gitlab.bluefin.example/payments/core first.',
      'Mirror it from git.bluefin.example/payments/core.',
      'Clone https://code.bluefin.example/payments/core.git now.',
      'See https://code.bluefin.example/payments/core/-/issues/4.',
      'See code.bluefin.example/payments/core/blob/main/a.ts.',
      'See https://code.bluefin.example/payments/core/pull/4.',
      'Use deploy@host.bluefin.example:payments/core.git.',
      'Use ssh://git@host.bluefin.example/payments/core.'
    ]) {
      expect(await inShop(body), body).toContain('remote-url')
    }
    for (const body of [
      'Read https://git-scm.com/docs/git-stash and https://docs.github.com/en/actions/reference.',
      'Create the token at github.com/settings/tokens.',
      'The registry is https://registry.npmjs.org/electron.',
      'Read https://www.postgresql.org/docs/current/sql-createindex.html.',
      'The manual is https://cli.github.com/manual/gh_pr_create.'
    ]) {
      expect(await inShop(body), body).toBe('ok')
    }
  })

  it('a name a renderer makes whole', async () => {
    for (const body of [
      'Ask [Zor](https://example.com)blat first.',
      'Ask Zor[blat](https://example.com) first.',
      'Ask [Zor][1]blat first.',
      'Ask Zor&shy;blat first.',
      'Ask Zor&ZeroWidthSpace;blat first.',
      'Ask Z&omicron;rblat first.',
      'Ask \u0396orblat first.',
      'Ask Z\u043Erblat first.',
      'A note <!-- Z\u043Erblat --> hides it.',
      'Ask Zor\u00ADblat first.',
      'Ask Zor\u{E0041}blat first.'
    ]) {
      expect(await inShop(body), body).toContain('denylist')
    }
  })
})

describe('ordinary lessons that must pass', () => {
  it('a number after a word is a card id only when that card exists', async () => {
    const port = key('port', 3000)
    expect(await tried(shop, `The ${port} is taken`, `Free ${port} first.`)).toBe('ok')
    expect(await tried(shop, 'Port 5432 is taken', 'Exit code 137 means memory.')).toBe('ok')
    // The cards of the source repository are refused in any case.
    expect(await inShop(`As in ${key('proj', 231)}.`)).toBe('tracker-key')
    expect(await tried(shop, `${key('proj', 231)} came back`, 'Again.')).toBe('tracker-key')
    expect(await inShop(`As in ${key('bug', 77)}.`)).toBe('card-id')
    // Capitals keep the shape of a ticket, except the names of standards.
    expect(await inShop(`As in ${key('ZOR', 142)}.`)).toBe('tracker-key')
    for (const name of [
      key('UTF', 16),
      key('SHA', 256),
      key('ISO', 8601),
      key('RFC', 3339),
      `${key('CVE', 2024)}-12345`,
      key('AES', 256),
      key('CWE', 79)
    ]) {
      expect(await inShop(`Follow ${name}.`), name).toBe('ok')
    }
  })

  it('a bash test is not a page link', async () => {
    for (const body of [
      'In bash, test with [[ -f "$file" ]] not [ -f $file ].',
      'Use `[[ $a == $b ]]` for strings.',
      '```sh\nif [[ -n "$x" ]]; then echo ok; fi\n```',
      'A Cargo manifest declares each binary:\n\n```toml\n[[bin]]\nname = "tool"\n```',
      'Write `[[deps]]` twice for two entries.'
    ]) {
      expect(await inShop(body), body).toBe('ok')
    }
    for (const body of [
      'See [[decisions]].',
      'See [[pages/rule-money|the money rule]].',
      'See [[anything-else]].',
      'Read `[[pages/rule-money]]`.',
      '```\n[[decisions]]\n```'
    ]) {
      expect(await inShop(body), body).toBe('repo-link')
    }
  })

  const LESSONS: [string, string][] = [
    [
      'A stash is shared by every git worktree',
      '`git stash pop` in one worktree can take work another one saved. Commit a WIP commit instead.'
    ],
    [
      'Never rebase a branch someone else pulled',
      'Rewriting published history forces everyone else to recover by hand.'
    ],
    [
      'Use force-with-lease, nunca force',
      'Com `git push --force-with-lease` o push falha se alguém publicou algo que você não viu.'
    ],
    [
      'Run npm ci in CI',
      '`npm ci` installs exactly the lockfile and fails when package.json disagrees with it.'
    ],
    [
      'A user npmrc overrides the registry',
      'A registry set in `~/.npmrc` wins. Check `npm config get registry` before blaming the network.'
    ],
    [
      'Copy package.json first in a Dockerfile',
      '`COPY package*.json ./` then `RUN npm ci`, then `COPY . .`, so the layer is cached.'
    ],
    [
      'docker compose down -v deletes volumes',
      'The `-v` flag removes the database volume too. Use plain `down` to keep data.'
    ],
    [
      'Exit code 137 is a memory kill',
      'Look at `docker inspect` for `OOMKilled` before reading application logs.'
    ],
    [
      'O servidor precisa escutar em 0.0.0.0',
      'Se ele escuta só em localhost, a porta publicada recusa a conexão.'
    ],
    [
      'CREATE INDEX CONCURRENTLY and transactions',
      'It cannot run inside a transaction. Turn that off for this one migration.'
    ],
    [
      'Sempre defina lock_timeout nas migrações',
      "Um ALTER TABLE esperando o lock bloqueia as leituras atrás dele. Use `SET lock_timeout = '5s'`."
    ],
    ['Port 5432 already in use', 'Stop the system service or publish the container on port 5433.'],
    [
      'Rebuild native modules after an Electron upgrade',
      'A module built for another ABI fails at require time. Run `electron-builder install-app-deps`.'
    ],
    [
      'userData differs in a packaged Electron build',
      "`app.getPath('userData')` follows the app name. Never hardcode it."
    ],
    [
      'Test with double brackets in bash',
      'Use [[ -f "$file" ]], not [ -f $file ]: the single bracket splits on spaces.'
    ],
    [
      'Todo script começa com set -euo pipefail',
      'Sem isso um comando que falha no meio de um pipe passa despercebido.'
    ],
    [
      'SSH refuses a readable private key',
      'Run chmod 600 on ~/.ssh/id_ed25519; 644 is not enough.'
    ],
    [
      'A test that passes alone and fails in the suite',
      'It shares state: look for module caches and fake timers never restored.'
    ],
    [
      'Fake timers do not resolve promises',
      'Use `advanceTimersByTimeAsync`, or the awaited code never runs.'
    ],
    [
      'Não use sleep em teste e2e',
      'Um `sleep(3000)` é lento quando passa e instável quando falha. Use `waitFor`.'
    ],
    [
      'The port is taken by another server',
      `Free ${key('port', 3000)} before starting the dev server.`
    ],
    [
      'HTTP status codes and encodings',
      `A 404 is not a 410. Hash with ${key('SHA', 256)}, write ${key('UTF', 8)}.`
    ],
    [
      'The docker socket is root access',
      'Mounting /var/run/docker.sock gives the container the whole host.'
    ],
    [
      'Discard output, not errors',
      'Send noise to /dev/null and keep stderr; check /etc/hosts when a name fails.'
    ],
    [
      'Keep workflows in one place',
      'CI files go in .github/workflows; binaries are under node_modules/.bin.'
    ],
    [
      'A route parameter is not a file',
      'The route `/api/users/:id` is matched before `/api/users/me` unless ordered.'
    ],
    [
      'Read the manual before a rebase',
      'https://git-scm.com/docs/git-rebase explains --onto with a picture.'
    ],
    [
      'Um volume do Postgres sobrevive ao contêiner',
      'Os dados ficam em /var/lib/postgresql/data; apagar o volume apaga o banco.'
    ],
    [
      'The app, the web and the api are words',
      'A client calls the server; the docs on main describe the app, the web page and the API.'
    ],
    [
      'Vitest workers share nothing',
      'Run `npx vitest run --maxWorkers=1` to see if a failure depends on order.'
    ],
    [
      'Playwright traces explain flaky runs',
      'Turn on `trace: "on-first-retry"` and open the trace viewer.'
    ]
  ]

  it('passes the table of lessons from three repositories', async () => {
    expect(LESSONS.length).toBeGreaterThanOrEqual(25)
    const refused: string[] = []
    for (const [title, body] of LESSONS) {
      for (const [name, repo] of [
        ['web-api', shop],
        ['app', plain],
        ['portal', portal]
      ] as const) {
        const got = await tried(repo, title, body)
        if (got !== 'ok') refused.push(`${name}: ${title} → ${got}`)
      }
    }
    expect(refused).toEqual([])
  }, 60_000)

  it('keeps an ordinary word out of the deny terms unless it is part of a longer name', () => {
    const terms = denyTermsFor({
      checkout: '/home/dev/server/client/docs/main/app',
      home: '/home/dev',
      remotes: ['git@host.example:web/api.git', 'git@host.example:acme-web/server.git'],
      denylist: []
    })
    for (const word of ['app', 'web', 'api', 'www', 'server', 'client', 'docs', 'main']) {
      expect(terms, word).not.toContain(word)
    }
    expect(terms).toContain('acme-web')
    expect(terms).toContain('acme')
  })
})

describe('a repository named after the technology it holds', () => {
  const terms = (name: string, denylist: string[] = []): string[] =>
    denyTermsFor({
      checkout: `/home/dev/code/${name}`,
      home: '/home/dev',
      remotes: [`git@github.com:northwind-traders/${name}.git`],
      denylist
    })

  it('forbids its whole name, not the name of the technology', () => {
    for (const [name, words] of [
      ['electron-shell', ['electron', 'shell']],
      ['docker-images', ['docker', 'images']],
      ['postgres-backup', ['postgres', 'backup']],
      ['react-dashboard', ['react']],
      ['node-runner', ['node', 'runner']],
      ['customer-portal-monorepo', ['customer', 'monorepo']]
    ] as const) {
      expect(terms(name), name).toContain(name)
      for (const word of words) expect(terms(name), word).not.toContain(word)
    }
  })

  it('still forbids a word the operator lists', () => {
    expect(terms('electron-shell', ['Shell'])).toContain('Shell')
  })
})

describe('the cost of a page full of paths', () => {
  const ctx: PrivacyContext = {
    checkout: '/home/dev/code/northwind-traders/web-api',
    centralFolderName: 'web-api--0a1b2c3d',
    remotes: ['git@github.com:northwind-traders/web-api.git'],
    denyTerms: ['northwind', 'traders'],
    ownPaths: new Set(),
    cardIds: new Set(),
    memoryPages: new Set()
  }

  it('asks for each path once', () => {
    const body = 'src/a.ts and ./src/a.ts and src\\a.ts:12 and src/a.ts.\n'.repeat(500)
    expect(pageNeeds({ title: 't', slug: 't', body }).paths).toEqual(['src/a.ts'])
  })

  it('reads 64 KiB full of slashes in under 200 ms', () => {
    const bodies = [
      '/'.repeat(65_536),
      'a/'.repeat(32_768),
      Array.from({ length: 8_000 }, (_, i) => `d${i}/f.ts`)
        .join(' ')
        .slice(0, 65_536),
      '/var/'.repeat(13_000),
      'x.y/'.repeat(16_000),
      '.'.repeat(65_535) + 'x/y'
    ]
    for (const body of bodies) {
      const started = performance.now()
      pageNeeds({ title: 't', slug: 't', body })
      checkPagePrivacy({ title: 't', slug: 't', body }, ctx)
      expect(performance.now() - started, body.slice(0, 20)).toBeLessThan(200)
    }
    expect(checkGlobalPrivacy('nothing here', ctx)).toEqual([])
  })
})
