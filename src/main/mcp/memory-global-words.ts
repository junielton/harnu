/**
 * Memory U4 S-4 — the two pinned word lists of the privacy check. Pure.
 *
 * `ORDINARY` holds words that name no one: conventional folders and files, places every machine has
 * and technology words. A path is refused only when one of its segments holds another word, and a
 * repository or folder name made of these words alone is not forbidden.
 *
 * `COUNTABLE` holds words a number normally follows (a port, an exit code, a shade of a colour), which are
 * therefore no ticket key. It is narrower on purpose: `app`, `web` or `api` name no one, yet are
 * common tracker prefixes. Written in capitals, only its standards (`STANDARDS`) excuse a key.
 */

const list = (words: string): string[] => words.split(/\s+/).filter(Boolean)

const ORDINARY = new Set(
  list(`
  admin agency ai api apis app apps backend bitbucket claude client clients cloud code common company
  config configs consulting core dashboard data demo desktop development digital docs doc documents
  downloads example examples frontend gateway git github gitlab global group home host hosting hub
  infra internal lab labs lib libs local main media mirror mirrors misc mobile node official online
  package packages personal stack platform playground portal private project projects repo repos
  repositories repository sandbox server service services shared shop site sites software solution
  solutions source sources src store studio studios stuff systems system team teams tech
  technologies temp template templates test tests tool tools trunk user users utils util volume
  volumes work works workspace workspaces worktree worktrees web www

  spec specs e2e script scripts index bin build dist out public resources vendor assets static
  components composables stores helpers types styles i18n locales preload renderer database
  migrations migration seeders seeds storage logs log cache tmp fixtures mocks mock stubs stub samples
  sample data error errors access workflows workflow hooks hook husky vscode harnu dev ops devops deploy release releases
  builds builder images image backups backup runner runners worker workers queue jobs job cli plugin
  plugins extension extensions debug testing coverage output input cjs esm

  root opt srv var mnt private usr etc share lib64 proc sys null stdout stderr stdin shm run enabled
  available sites conf confd ssh sshd ssl certs certificates keys key authorized known id rsa ed25519
  sock socket modules module kernel library application support preferences caches containers
  container programs program files x86 x64 arm64 windows system32 appdata roaming locallow pictures
  music videos wsl systemd journal cron crontab sudoers apt yum hosts passwd fstab resolv daemon
  nginx apache default current latest env profile bashrc zshrc zsh bash sh shell readme changelog
  license dockerfile makefile compose lock yarn pnpm npm nvm npmrc nvmrc gitignore gitconfig
  editorconfig dockerignore ignore commit msg pre post push postgres postgresql mysql mariadb redis
  mongodb sqlite pg hba pgsql pgdata

  angular browser customer docker electron eslint express flutter jest kotlin laravel linux monorepo
  native next nuxt postcss prettier python react rust swift tailwind typescript vite vitest vue
  webpack windows ubuntu debian alpine macos darwin win32 android ios java jvm php composer cargo
  gem gems rails ruby django flask fastify nest spring svelte go deno bun rustup pip venv python3
  nodejs webpack rollup babel tsconfig vuejs reactjs javascript

  ts tsx js jsx mjs json md mdx yml yaml toml cfg ini txt xml html css scss vue py rb rs java kt sql
  d list properties png jpg jpeg svg gif ico csv pdf zip gz tar

  setup environment version versions settings secrets secret
  host docker kubernetes svc cluster threading self this localhost
  `)
)

const STANDARDS = new Set(
  list(`
  aes ansi bcp cp css crc cve cwe des ecma es fips ghsa html http https iec ieee ipv iso jsr md nist
  pci pep rfc rs rsa sha soc std tls usb utf wcag arm base cat rj ed
`)
)

const COUNTABLE = new Set([
  ...STANDARDS,
  ...list(`
  a an the and or of in on at to by as is be if it no not for with from into over under than then
  until after before since about above below max min top all any new old one two use uses used set
  get got run runs add put has have had was are can may per via exit code port error status line page
  step day year pid uid gid mode chmod chown umask signal bits bit byte bytes size limit batch wait
  ping takes took needs gives keeps sends hits reads writes serve rate every each first last next
  prev id num nr retry sleep kill fail fails costs allow loop width height delay col row gap

  node java ruby php perl go rust python vite redis mysql nginx linux ubuntu debian alpine win mac
  ios

  slate gray zinc stone red orange amber yellow lime green teal cyan sky blue indigo violet purple
  pink rose

  de da do das dos em nos na nas com por para ate ou e o os um uma apos antes depois cada mais menos
  que se ao aos erro porta codigo linha passo dia ano saida usa usar use rode mata passa acima abaixo
  entre sobre tem
  `)
])

/** A version on its own, or at the end of an ordinary word: `18`, `v2`, `python3`. */
const VERSION = /^v?\d+$/

function isWord(word: string): boolean {
  return ORDINARY.has(word) || VERSION.test(word) || ORDINARY.has(word.replace(/\d+$/, ''))
}

/**
 * True when `name` (a path segment, a folder, a repository, a host label) holds ordinary words only.
 * The caller has already folded accents and invisible characters.
 */
export function isOrdinaryName(name: string): boolean {
  const whole = name.replace(/^[.$%{]+|[.:!?$%}]+$/g, '')
  if (whole === '' || isWord(whole.toLowerCase())) return true
  const words = whole
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[-_.\s+]+/)
    .filter(Boolean)
  return words.every(isWord)
}

/** True for a word that a number follows without naming a ticket. */
export const isCountable = (word: string): boolean => COUNTABLE.has(word.toLowerCase())

/** `UTF`, `RFC`, `SHA` before their number: the one kind of word that excuses a key in capitals. */
export const isStandard = (word: string): boolean => STANDARDS.has(word.toLowerCase())
