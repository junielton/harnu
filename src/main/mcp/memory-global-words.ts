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

/**
 * A word here excuses a key in capitals, so none is an everyday word or a likely tracker prefix
 * (delta 4). The ones that are both a standard and that stay countable, in lower case only.
 */
const STANDARDS = new Set(
  list(`
  aes ansi bcp crc cve cwe ecma fips ghsa http https iec ieee ipv iso jsr nist pci pep rfc rsa sha
  tls usb utf wcag

  jdk jre jep psr ndk esm gcc llvm cuda

  hdmi ddr din nbr lgpd cpf cnpj covid

  hmac dsa ecdsa ecdh pbkdf bcrypt scrypt ssl quic
`)
)

/** A time zone is followed by its offset, never by a larger number. */
const ZONES = new Set(list('utc gmt brt est edt cst cdt mst pst pdt cet cest bst ist jst aest'))

/** Delta 4: the real uses of a word too common to excuse alone, by the numbers it takes. */
const PAIRS: Record<string, string> = {
  rj: '11 45',
  base: '32 58 64',
  ed: '448 25519',
  arm: '32 64',
  cp: '437 850 1252 65001',
  rs: '232 422 485',
  tc: '39',
  en: '301549',
  poly: '1305',
  chacha: '20'
}

const COUNTABLE = new Set([
  ...STANDARDS,
  ...ZONES,
  ...list(`
  abi aria arm base cat cep chacha cp css des ed en es html md poly rj rs soc std tc

  during within without around near past through between against off onto into desde durante sem sob
  contra quando como porque pois mas nem ja so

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

/** Delta 4: the usual places of a machine, by family. */
const PLACES = list(`
  boot lib32 libx32 libexec include man info locale icons fonts themes applications autostart
  udev rules modprobe firmware skel profiles keyrings alternatives security pam
  network netplan interfaces hostname timezone localtime mime polkit xdg x11 logrotate
  tmpfiles sysctl limits inotify fs spool mail audit overlay overlay2 state swapfile

  developer frameworks launchagents launchdaemons deriveddata coresimulator keychains receipts

  syswow64 programdata fonts drivers inetpub wwwroot prefetch winsxs recycle startup menu start

  homebrew linuxbrew cellar caskroom cask snap snapd flatpak nix asdf mise pyenv rbenv sdkman
  chocolatey scoop dnf pacman rpm dpkg

  syslog messages auth kern dmesg cups dbus launchd rsyslog journald wtmp btmp lastlog faillog
  spooler unattended upgrades init cloudinit

  live archive renewal accounts csr keys
`)

/** Delta 4: software a developer names every week, one per product and never a company alone. */
const SOFTWARE = list(`
  mssql sqlserver cockroachdb cassandra scylladb couchdb neo4j influxdb timescaledb
  clickhouse duckdb dynamodb firestore memcached elasticsearch opensearch solr meilisearch
  milvus rocksdb leveldb etcd zookeeper kafka rabbitmq activemq mosquitto pgbouncer
  pgadmin phpmyadmin adminer flyway liquibase sqlalchemy hibernate knex sequelize typeorm

  apache2 httpd caddy traefik haproxy tomcat jetty undertow gunicorn uvicorn lighttpd openresty
  varnish postfix dovecot sendmail exim dnsmasq openssh openssl openvpn wireguard certbot
  letsencrypt fail2ban iptables nftables ufw firewalld supervisor supervisord pm2 nodemon

  golang clojure groovy erlang haskell ocaml fsharp csharp dotnet objc dart perl lua
  fortran cobol solidity zig nim elm powershell awk sed sass wasm
  webassembly graphql protobuf grpc markdown latex openjdk graalvm jdk jre gcc
  clang llvm cuda ndk

  sveltekit jquery lodash koa hapi hanami symfony wordpress drupal magento joomla
  codeigniter quarkus micronaut ktor actix axum gin tauri capacitor xamarin qt
  gtk tkinter wxwidgets bootstrap bulma redux pinia vuex mobx zustand urql trpc nextjs nuxtjs
  vuepress vitepress docusaurus jekyll eleventy hexo

  playwright puppeteer selenium appium pytest unittest tox nox rspec minitest capybara phpunit
  junit testng mockito xunit nunit gotest testcafe webdriver stylelint flake8 pylint
  mypy isort rubocop phpstan golangci clippy rustfmt shellcheck hadolint sonarqube

  gradle sbt ant bazel cmake make meson scons msbuild xcodebuild esbuild swc turbopack
  turborepo lerna tsc tsup gulp snowpack rspack pipenv poetry conda bundler rubygems cocoapods
  carthage gradlew mvnw lefthook commitlint changesets renovate dependabot

  jenkins teamcity argocd terraform ansible saltstack vagrant
  cloudformation serverless kubectl kustomize minikube microk8s k3s k8s openshift istio
  linkerd containerd podman buildah skopeo celery sidekiq resque dagster zipkin kibana
  logstash filebeat fluentd fluentbit opentelemetry otel

  aws gcp ec2 s3 rds iam ecs eks gke gce bigquery cloudwatch cloudfront cloudrun sqs sns firebase
  route53 fargate

  vim neovim nvim emacs intellij pycharm webstorm phpstorm goland clion rubymine
  datagrip androidstudio xcode netbeans postman insomnia dbeaver tableplus wireshark curl wget
  httpie tmux iterm wezterm alacritty ghostty
`)

for (const word of [...PLACES, ...SOFTWARE]) ORDINARY.add(word)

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
  // `conf.d`, `sources.list.d`: a folder of fragments.
  const whole = name.replace(/^[.$%{]+|[.:!?$%}]+$/g, '').replace(/\.d$/, '')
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

/**
 * True when `word-number` written in capitals is a standard and no ticket key: `UTF`, `RFC`, `SHA`
 * before any number, a time zone before an offset, `ES` before a year, or one of the pairs.
 */
export function isStandard(word: string, number: string): boolean {
  const name = word.toLowerCase()
  if (STANDARDS.has(name)) return true
  if (ZONES.has(name)) return number.length === 2 && Number(number) <= 14
  if (name === 'es') return /^20\d\d$/.test(number)
  return PAIRS[name]?.split(' ').includes(number) ?? false
}
