# Contracts of the bots spec

Part of [`spec.md`](spec.md), and frozen with it. Where the two disagree, `spec.md` wins and the
difference is a bug of this file.

## 1 · Bots, routines and proposals (S-2, S-5)

```ts
// automations.json, version 2 once it holds a bot, else 1. Both lists may be absent; `readContents` must name them.
interface BotsInStore {
  bots?: Bot[]
  botProposals?: BotProposal[]
}

interface Bot {
  id: string // uuid
  name: string // 1 to 40 characters after trim
  home: 'general' | 'repo'
  folder: string // general: ~/Harnu/bots/<slug>; repo: the project's folder
  slug: string
  hue?: string // as PRD §8.1
  connectors: string[] // always [] until S-9
}

interface BotProposal {
  id: string // uuid, minted by Harnu
  botId: string
  file: string // the name in proposals/, how Harnu knows it read it
  title: string // the bot's words, at most 120 characters
  reason: string // the bot's words, at most 300 characters
  change: Change
  targetHash: string // sha256
  state: 'open' | 'moved' | 'unfit' | 'accepted' | 'refused'
  readAt: number // epoch ms
  answeredAt?: number // epoch ms; the 30 days of a No start here
}
type Change =
  | { target: 'bot.md'; find: string; replace: string }
  | { target: 'routine'; routineId: string; set: RoutineSet }
interface RoutineSet {
  days?: number[]
  at?: string[]
  everyMinutes?: number
  prompt?: string
  enabled?: boolean
}

// New optional fields. Both are written for every automation, not only for routines.
interface Automation {
  createdAt?: number // epoch ms of its first save; absent on one from before this field
}
interface Run {
  startedBy?: StartedBy // absent on a skip, and on a run from before this field
}
type StartedBy =
  | { by: 'time'; at: number } // the planned time it is for, also when it was made up later
  | { by: 'interval' }
  | { by: 'event' }
  | { by: 'boot' } // Run when Harnu starts, when it makes up no planned time
  | { by: 'now'; at: number } // Run now or Try again, and when it was pressed
```

- **Slug.** From the name when the bot is created, and never changed: lower case, accents removed, every run
  of other characters becomes `-`, cut at 40, `bot` when nothing is left. A name whose slug another bot has in
  the same place is `nameTaken`. A folder that exists and is not empty is
  `homeTaken`, also when a removed bot left it.
- **A routine** is a `StoredAutomation` with `ownerBot`. On save, main sets its subject to Personal unless the
  operator chose another. A repo bot's routine has `folders: [the project]`. A general bot's has its home, or
  one or more projects. Main enforces it on every save, whichever dialog it comes from; the automation dialog
  shows the project field of a repo bot's routine as fixed.
- **A removed bot** leaves `{ id, home }` in `removedBots` of `automations.json`, in the write that removes it. Its files stay, and
  this is how every later gate knows to close them. An entry that cannot be read makes the store read-only, as a damaged bot does.
- **Answered proposals** are dropped from the store after 30 days.
- **Writing.** `scheduler-shell.ts` exports `transactBots(decide)`, over `writableStore().transact` and
  `settleEdits`, so a bot and its routines change in one write. Every save of an automation passes
  `applyRoutineRules(automation, bots)` in `bots-core.ts`.
- **`hue`** is never set in this phase; the avatar uses the colour of the folder.
- **A valid proposal** has `title` and `reason` that are not empty and within their limits, and nothing outside
  the shape. `set` has at least one key. Of the times, it holds `days`, `at` or both, or else
  `everyMinutes`; `prompt` and `enabled` go with any of them or alone. Their values pass the checks the automation dialog's save already makes. Anything else is unread.

## 2 · Channels (S-2, S-4, S-5)

```ts
type BotField = 'name' | 'home' | 'who' | 'routines' | 'connectors'
type BotRefusal = { ok: false; field?: BotField; error: string } // error: a key of automations.bot.*

interface TodayRow {
  automationId: string
  at: number // the planned time, when Run now was pressed, or the end of any other run
  state: 'done' | 'running' | 'missed' | 'next' | 'later'
  failed?: true // with done: the run failed
  line?: string
  result?: string
}

interface BotRow {
  bot: Bot
  path: string // the home on disk
  routines: string[] // automation ids; the automations store has the rest
  today: TodayRow[]
  lastUseful?: { at: number; line: string }
  notes: number
  journalDays: number
  proposals: BotProposal[] // open, moved and unfit
  unread: number // proposal files that break a rule
  blocked?: string // a key of automations.bot.*: badHome, homeGone, homeFailed, storeUnread
}

'bots:list': () => BotRow[]
'bots:get': (id: string) => { row: BotRow; who: string } | BotRefusal
'bots:save': (d: { id?: string; name: string; home: 'general' | 'repo'; folder?: string; who: string;
  connectors: string[]; newRoutines: RoutineDraft[] }) => { ok: true; row: BotRow } | BotRefusal
'bots:remove': (id: string) => { ok: true } | BotRefusal
'bots:talk': (id: string) => { ok: true; folder: string; sessionId: string; notice?: string } | BotRefusal
'bots:proposal': (d: { id: string; answer: 'accept' | 'refuse'; seenHash: string }) =>
  { ok: true; proposal: BotProposal } | BotRefusal
'bots:changed': push, no payload
'bots:readOnly': push, { notice: 'talkReadOnly'; params: { bot: string };
  more?: { key: 'noSandboxLinux' | 'cannotStart'; params: Record<string, string> } }
```

- **`bots:readOnly`** fires each time `pty:create` starts a Talk as `talk-no-sandbox`: a new one, a resume or a
  fork. The window shows it as a toast. `notice` and `more.key` are keys of `automations.bot.*`, `params` fill
  them, and `more` is the second line, on Linux only.

- **Rows of today**, local day, by time. A routine with times: one row per time. It is `done` when a run for it
  ended, whatever the outcome, with the failure as its line and `failed`; `running`; `missed` when the time passed and no run
  started, shown as "Did not run"; `next` for the first one to come in the whole bot; `later` for the others. A
  routine that is off or paused gives rows only for runs it had. A routine every few minutes or on events: one
  `done` row per useful run or failure, and no row for the future. With several projects, one row per time, with
  the result of the last run to end.
- **Which run a row takes** comes from `startedBy`. A planned time takes only the runs that were for it, a run
  made up later and a retry of a failed one included. In a routine that also has an interval or events, those
  runs get rows by the rule for a routine without times. A run without `startedBy` is for the last time before it
  started.
- **Run now** gives one row at the time it was pressed, in any routine: `running`, then `done` with its line, also
  when the run found nothing. It never changes the row of a planned time, and a planned time that is waiting still
  has its own run. So has one that is due and has not started yet.
- **Try again** starts one run. When a planned time is owed, it is the run for that time; else it counts as Run now.
- **Before the routine was created** (`createdAt`) a planned time gives no row. A routine without `createdAt` shows
  every time of the day.
- **Blocked by its files.** `homeGone`: the home or its `bot.md` is missing. Only a save that sends `who` makes them
  again; any other save is refused and creates nothing. `homeFailed`: the home, a folder of notes in it or `bot.md`
  cannot be read, and no save writes over it. An empty `bot.md` is a bot without instructions, and is not blocked.
  A `bot.md` that is not a plain file is `homeFailed` too, and so is a repo bot whose project folder is gone, because
  a save cannot bring that back. `bots:get` answers with the row and its `blocked`; `who` is empty only when `bot.md`
  is missing or cannot be read.
- **`error` keys** also cover the limits: the form's fields stop at 40 characters and 32 KiB, and a routine that
  main refuses returns `field: 'routines'` with the sentence the automation save gives today.
- `RoutineDraft` is what the automation dialog sends today to create an automation, without folder and owner.
- **The form** creates routines only through `newRoutines`. A routine that exists is edited, turned off or
  deleted in the automation dialog and by its switch, as any automation. The place of a bot cannot change
  after it is created. Name and "Who it is" are required; `who` is the text of `bot.md`, at most 32 KiB.
  Editing sends `who` back only when the operator changed it.
- `result` is the stored result of the run, at most 4,000 characters (`RUN_RESULT_LIMIT`). Read shows that.

## 3 · The gate (S-1)

```ts
type BotColumn = 'read-only' | 'make-changes' | 'talk' | 'talk-no-sandbox' | 'child'

interface GateInput {
  column: BotColumn
  bot: { id: string }
  home: string // real path
  otherHomes: string[] // real paths of every other bot's home, removed ones too; or of a folder of such homes
  privatePaths: readonly CredentialPath[] // S-10: Claude Code's private files and Harnu's data folder
  workFolder: string // real path the session starts in
  mainCheckout?: string // absent outside a repository
  otherWorktrees: string[] // real paths of the linked worktrees at start, without workFolder
  gitDir?: string // the common git directory
  userData: string
  webSwitch: boolean
  verbs: readonly string[] // [] for a child
  recordId: string
  hooks: Record<string, unknown> | null // the Hook Bridge's, or null when it is down
  network: NetworkFacts
}
/** What `network.ts` found for this start. */
interface NetworkFacts {
  ownAddresses: readonly string[] // the ones that are known
  allAddresses: boolean // false: some could not be told, or not in every form
  agentSocket: string | null // real path of the SSH agent's socket; null: none to open
  proxy: boolean // the session's traffic goes through another proxy
}
interface Gate {
  settings: Record<string, unknown>
  flags: string[] // every flag the gate owns, --settings included
  file?: string // what --settings names; it holds settingsText(gate) when the session starts
  accepts: { mcpConfigDir: string | null; pluginRoot: string } // where the caller's own two flags may point
  network: NetworkFacts | null // null without a shell
}
function buildGate(input: GateInput): Gate // with the settings themselves in --settings
function gateInFile(gate: Gate, file: string): Gate // every session starts with this one
function tooManyPlaces(gate: Gate, platform: NodeJS.Platform, workFolder: string): boolean // refused as tooBig
interface HomeFacts {
  home: string
  entries: { path: string; kind: 'file' | 'folder' | 'link' | 'missing'; links: number }[] // from lstat
}
type SandboxCheck =
  { ok: true } | { ok: false; why: 'missing' | 'cannot-start' | 'windows'; command?: string }
function checkSandbox(): Promise<SandboxCheck> // sandbox-probe.ts
function checkHome(facts: HomeFacts): { ok: true; skip: string[] } | { ok: false; path: string }
/** The reasons a final command line is not the gate's. Empty means it may start. `onDisk`: what the file holds now. */
function gateProblems(argv: readonly string[], gate: Gate, onDisk?: string | null): string[]
```

- **Flags**, for every column: `--settings <file>`, `--setting-sources ''`, `--strict-mcp-config`,
  `--permission-mode default`, `--tools <comma list of the column>`. Harnu's `--mcp-config` when `verbs` is not
  empty, and the staged skills' `--plugin-dir`, are added by the caller and accepted by `gateProblems`. The list is closed: a flag `gateProblems`
  does not know is a problem, so a caller that needs a new one adds it there. Any
  other `--settings`, `--mcp-config`, `--add-dir`, `--plugin-dir`, `--allowedTools`, `--permission-mode` or
  bypass flag is a problem.
- **The settings file** is `<userData>/bot-gates/<uuid>.json`, mode 0600 in a folder with mode 0700, one for each start. `checkFinal` writes it as the last step
  before every start, resume and fork, reads it back, and refuses with `gateLost` unless it is the whole text. It is removed when the session ends or does
  not start; one of an earlier Harnu goes when it is a day old.
- **Too big:** `prepareBotSession` refuses with `tooBig`, before a record or a credential is written, when the settings are over 2 MiB or
  the sandbox has more places to close than it takes: 800 KiB of rules on macOS, and on Linux 2,500 places, with each folder above one in the work folder. On Linux `checkFinal` refuses with `tooLong` when an
  argument is over 128 KiB; only the bot's text or a prompt can be.
- **A folder that is not the one the operator chose** gives `linkedFolder` (`{ bot, path, real }`), before anything is opened, written or recorded. `Bot.real` and `Automation.realFolders` (`Record<name, real path>`, a bot's routines only) hold where each name led when they chose it; both are optional, and the store stays at
  version 2. `settleEdits` puts them back on every write, and only a `Choice` passed with it changes them: `bots:save` of a new bot or with `chosen`, `automations:save` for a new folder or one in `chosen`, and `chooseFolder` of Needs you. `chooseFolder` refuses one with `linkedChoice` (`{ bot, path, link }`).
  With any link on the way nothing is saved until the operator has seen where it leads: `bots:save` of a new bot answers `linkedAsk` (field `home`, `{ path, real }`) and takes `chosen`, that real path; `automations:save` answers
  `{ links: Record<name, real path> }` and takes the same `links`. Another real path by then: they answer so again. No link any more: `linkedChoice`. **Choose folder** in Needs you has no form, so it refuses a link and names the real path.
  `enterFolder` looks again right before every start (`pty.ts`, `scheduler-shell.ts`) and gives the `cwd`: a name that stays the folder that was looked at (`holdToStart`). `withRealFolder` puts the real folder in `PWD` for a terminal. `sessionEnded` lets go of it.
  The bot's row has `way: { path, real }` when it is the way to its home, and `leads` when the operator can choose where that leads; an automation has `moved` (`Record<name, real path now>`). `newLinkOn` keeps a shelved worktree from being restored through a link.
- **A process the system does not start** gives `startFailed`, with the reason in plain words. A routine has a failed run with that text in
  its history, and so has any other automation; so does every refusal its row does not show (it shows `gateLost`, `tooManyHomes` and `linkedFolder`, which count as no failure). A Talk or a child shows it in the terminal.
  `programFor` looks before the start whether the program is there and may run, because a terminal of macOS says nothing; `programNotRun` reads the one line node-pty prints on
  Linux. Every refusal at `pty:create` also ends the wait of `create_session`, as `CODE: text`.
- **Rules** go in `settings.permissions.allow` and `.deny`, never in flags. A path rule is `Edit(//abs/path)`
  for a file and `Edit(//abs/path/**)` for a folder, with `*`, `[` and `]` in the path escaped by a `\`. `?` and `\` cannot be escaped that way: such a rule matches nothing
  (measured). A deny rule writes both as `?`, which also closes a neighbour that differs in that one character. An allow rule writes
  them as `\x3f` and `\x5c`, 86 times in a class (`[\x3f\x3f…]`): that matches the one character, and a command could also write in a folder whose
  name is the text of the rule, which is now longer than a name can be. Two or more worktrees in one folder share their `Edit` rules,
  with `*` for the name of the worktree; the sandbox's `denyWrite` names each. A tool is allowed by its name, a verb by `mcp__harnu__<verb>`.
- **Sign-in variables**: `sandbox.credentials.envVars` takes what Claude Code signs in with away from every command
  (`SIGN_IN_VARIABLES`), and `Read(//proc/**)` is denied in every column.
- **This computer is blocked** in every column with a shell, on every system: `sandbox.network.deniedDomains` has `LOOPBACK` (`localhost`, `*.localhost`,
  `127.0.0.1`, `0.0.0.0`, `[::1]`, `[::]`, `[fe80::1]`, `[fe80:1::1]`) and every address of every interface, an IPv6 link-local one also with the number of its interface inside.
  A denial wins over `allowedDomains: ["*"]`. **Open on Linux, an accepted limit:** the rest of `127.0.0.0/8`, which no setting closes (ADR-0030). `src/main/bots/network.ts` looks them up in `prepareBotSession`, so at every start, resume, fork and child.
- **The SSH agent**: `sandbox.network.allowUnixSockets` has one entry, or is absent. The entry is the real path of what `SSH_AUTH_SOCK` names in the environment the
  session starts with (Harnu's own). It is there only when all of this holds, and otherwise the session starts without it:
  - macOS, and a column with a shell. Linux ignores the setting, and all sockets are never opened;
  - an absolute path to a socket of this user, with none of `*?[]{}` in it. Links are followed, because password managers use them, and the real path is opened;
  - no step of the way, and no link on it, lies where a bot may write (homes, projects, git directories, the sandbox's temporary folders): a bot could lead it to another socket;
  - no bot may write in `/usr/lib*` or `/usr/local/lib*`, from where the agent loads libraries;
  - all addresses of this computer are known. When some are not, the session still starts, with the known ones denied;
  - no proxy: `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY` in any case in the environment or in `env` of Claude Code's `.claude.json` or `.config.json`; and none named in an administrator's
    settings (`managed-settings.json`, `managed-settings.d/`, managed preferences, `remote-settings.json`). A file of these that cannot be read counts as one.
- **`gateProblems` refuses**, in the final settings: a socket that is not `agentSocket`, or more than one; the agent with a proxy, or with an address not known; a missing
  address or loopback name; and every other key in `sandbox.network`.
- **Credential files**: `src/main/mcp/credential-files.ts` exports the names; `server.ts`, `token-store.ts` and
  `companion/rendezvous.ts` build their paths from it. AC-1 also starts the server in a temporary data folder, and fails when a file
  there that contains the token is not in the list. The companion has a token of its own, so AC-1 names its file.
- **What no bot may read (S-10)**, in every column, from its first start: `Read(//abs)` rules, and the same paths in the
  sandbox's `denyRead` in columns with a shell. `buildGate` stays pure; `src/main/bots/private-files.ts` lists the disk, and
  `prepareBotSession` asks it again at every start, resume and fork:
  - **other bots' homes** (`homesOnDisk`): in `~/Harnu/bots/` and in `.harnu/bots/` of every project Harnu knows (pinned,
    hidden, with sessions of Claude Code, of a bot or an automation, and the worktrees of this repository), and the homes in the store,
    those of removed bots too (`removedBots`), and in the session records. A home that cannot be looked at stays closed, by its
    name; only one that is gone is left out. A folder of bots its own home is not in is one entry, whole. They are protected from writing too. A
    link in a `bots` folder, or on the way to it, counts for nothing, because a bot can plant one: a home behind a link is closed at both places when the store
    or a record names it, but never a folder this bot works or lives in. More than 200 folders beside its own home that nobody names stop the bots
    of that project (`tooManyHomes`), and no other;
  - **Claude Code's files** (`privateFiles`): `.claude.json` in the home folder and in `CLAUDE_CONFIG_DIR`; and in
    `~/.claude`, and in `CLAUDE_CONFIG_DIR` too when it is set, `.credentials.json`, `settings.json`, `settings.local.json`, `history.jsonl`, `.config.json`, `projects/`,
    `backups/`, `file-history/`, `paste-cache/`, `image-cache/`, `plans/`, `tasks/`, `debug/`, `jobs/`, `sessions/`,
    `daemon/` and `ide/`; and `~/Library/Keychains`, where its sign-in is on macOS; named whether they exist or not, and with every copy of the files that lies beside them;
  - **the operator's SSH keys** (`privateFiles`): `~/.ssh`, there or not, and every file and folder a link in it or in its subfolders leads to. Links inside a linked folder are not followed, and neither is one on the way that lies where a bot can really write (homes, this start's work folder and git directory, every folder in `bot-folders`, the sandbox's temporary folders). A repository counts there, and is recorded, only when it names the session's folder back (`isRepoOf`), because a bot can write a `.git` file that names any. `..` in the target of a link goes up from where the link before it leads. A linked folder that is or holds one the session
    needs (its notes, work folder, main checkout or git directory, the operator's home, Claude Code's configuration, Harnu's skills, the sandbox's temporary folders) stays open, and only the private keys
    directly in it are closed: files with `PRIVATE KEY` or `PuTTY-User-Key-File` in the first 64 KiB, or that cannot be read. More than 10,000 files directly in it: no start (`tooManyFiles`, naming the folder and the link). One that cannot be listed: no start (`homeFailed`, naming it). The sandbox's `allowRead` gives commands `known_hosts`,
    `known_hosts2` and `*.pub` there, each only when it is a plain file (looked at without following a link), can be read, holds neither `PRIVATE KEY` nor `PuTTY-User-Key-File`, and has none of `*?[]` in its name or in the path of the folder; any other
    is closed like the rest. The file tools get nothing;
  - **Harnu's data folder**: everything in it now except `skills/`, and the credential files by name.
- **Links:** each path is also named by its real place. The file tools and the sandbox compare real places, so other
  capitals and `/System/Volumes/Data` do not get round a rule (measured, `docs/dev/bot-gate-probe.md`).
- **When the list cannot be worked out**, the session does not start: `homeFailed`, with the place that could not be
  listed. That is also so when a session record is damaged and its bot is in neither `bots` nor `removedBots`: the record is then the
  only thing that knew where a home is. One exception: the `bots` folder of another project, which may be on a disk that is away, or closed by a
  bot of that project. It is closed whole instead, which is wider and not shorter. A linked worktree that cannot be looked at is closed by its name.
- **A folder another bot closed:** before a start, and only then, `openWay` gives Harnu back the right to open the folders from the outermost project of a bot, or folder of a bot's routine, down to
  the `bots` folder of the bot that starts and to its work folder. It keeps every other right, follows no link, and takes away `uchg` and `uappnd`. A list of rights that denies reading itself goes whole, and the log names the folder: from a folder that cannot be opened, from any on the way to the work folder, where git stops at it, and from any on the way to the bot's home when the home cannot be read by its path. On any other folder that opens it stays. A program that a bot leaves running can close a folder again after that, and is not stopped. A home its own bot closed stops that bot, and the message names that home.

## 4 · Which bot a session belongs to (S-3, S-4)

- **The record** is `<userData>/bot-sessions/<bot id>/<record id>.json`: `{ recordId, home, folder, name, kind, parent? }`, with
  `kind` one of `routine`, `talk` and `child`. Beside it, `<record id>.starts` and `<record id>.turns` hold one
  JSON line per session start and per finished turn.
- **The hooks.** The gate's settings carry two command hooks, `SessionStart` and `Stop`, added to the lists of the
  Hook Bridge's: `{ cat; echo; } >> '<file>'`, the path quoted for `sh`. Hooks run outside the sandbox and need no
  Hook Bridge. Measured on 2026-12-22 in a live session with the folder denied to it: a start, a `/clear`
  (`source: clear`, with a new id) and the end of a turn in each were recorded. `/resume` and a fork are for AC-55.
- **The end of a turn of Talk** is a new line in `.turns`; Harnu then reads the proposals.
- A session is a bot's when its id is in any `.starts` file. Main reads them when Harnu starts and at every start, resume and fork. A
  record or a `.starts` file that cannot be read stops every resume in the bot's home and project, with
  `noResume`: the ids in it are unknown, so any session there may be the bot's, the operator's own included. The
  folder's name says which bot.
- **Damage is never read as "no bot".** A `.starts` file that names no id, or has a line that is not whole JSON,
  cannot be read; so cannot a bot's folder that holds no record or is no folder. Harnu flushes `.starts` to the
  disk, then the `.json` and the folders, before the session starts. While Harnu runs it remembers every id it
  has read: one that no record names any more is refused everywhere (`recordLost`), and while a record is gone or
  names fewer ids than it did, any other session in the bot's home and project is refused (`noResume`).
- **Where a session worked.** `folder` is the real path it started in and `name` the bot's name then; a record of an
  earlier build has neither. A `folder` or `home` that is no absolute path makes the record a damaged one, and a blank
  name is none. A damaged or lost record covers its home and folder and, while the bot exists, what the store says.
  When it does not say its folder, its `.json` being the damaged file for one, it covers every folder. Only a repo bot
  whose project is still there, and is no link, covers just its repository then. A refusal names the bot, or "a bot",
  never an id.
- **How long the lock lasts, and how it ends.** What is remembered of a record that is gone lasts until Harnu
  restarts; from then on nothing names its sessions as a bot's, and they resume without the gate. A damaged record is
  read again at every look, so its lock outlives a restart: it ends when every file of that record (`.json`, `.starts`
  and `.turns`), and the bot's folder when no other record is in it, is deleted by hand **and** Harnu restarts. Its
  sessions then resume without the gate too. No button does this in this phase. New sessions and new Talks start
  throughout.
- **An operator's session opened with `/resume` in a Talk** is noted in `.starts` like any other, so it is the
  bot's from then on. Nothing removes an id.
- **The column** is worked out at every start and resume, never stored: a Talk gets `talk` or `talk-no-sandbox`
  by the check of that moment, and a child without a sandbox does not start (`noSandbox`).
- **Talk.** `bots:talk` runs the checks, writes the record, mints the session id and returns it with the
  folder. The renderer opens an ordinary new session there with that id; `pty:create` finds the record that
  waits for the id and applies the column. It never trusts a column sent by the renderer. The sidebar shows
  the home of a general bot while the store has that bot, under the bot's present name; it is worked out from
  the store and is not a pinned folder. The first Talk in a new home shows Claude Code's own question about
  trusting the folder, and the operator answers it.
- **A child.** `create_session` and, for a card with `botWrote`, the card queue and the board leave the same kind of waiting record, as `noteRunSpawn`
  does today for a run, before the renderer spawns it.
- **Refusals.** `pty:create` prints the text in the terminal and starts nothing, as it does for a missing
  directory (`buildMissingDirNotice`). A routine shows it in its row, and in Needs you for the sandbox.

| Cause                                                            | String (`automations.bot.*`)    | Where                                                                                                                                                     |
| ---------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The home, `bot.md` or a notes folder is a link                   | `badHome`                       | row, terminal                                                                                                                                             |
| The home or `bot.md` is missing                                  | `homeGone`                      | row, terminal                                                                                                                                             |
| The home, a notes folder or `bot.md` cannot be read              | `homeFailed`                    | row, terminal                                                                                                                                             |
| A needed folder a link in `~/.ssh` leads to is too full          | `tooManyFiles`                  | row, terminal                                                                                                                                             |
| The store cannot be read                                         | `storeUnread`                   | row, terminal                                                                                                                                             |
| `gateProblems` is not empty                                      | `gateLost`                      | row, terminal                                                                                                                                             |
| The bot is gone                                                  | `gone`                          | row, terminal                                                                                                                                             |
| A record that may be of this session cannot be read or is gone   | `noResume`                      | terminal                                                                                                                                                  |
| The session was a bot's and its record cannot be read or is gone | `recordLost`                    | terminal                                                                                                                                                  |
| No sandbox                                                       | `noSandbox` with the line below | Needs you; `talkReadOnly` is a toast at each start and resume (`bots:readOnly`); the terminal's first line has it too, but Claude Code's screen covers it |

- **No sandbox, second line.** Linux with something missing: `noSandboxLinux` with the command for the
  package manager found first: `sudo apt-get install bubblewrap socat`, `sudo dnf install bubblewrap socat`,
  `sudo pacman -S bubblewrap socat`, `sudo zypper install bubblewrap socat`; with none of them,
  "bubblewrap, socat". Linux where `bwrap` does not start, or starts and lets no user
  namespace be made inside it (Claude Code's helper needs one; asked with `unshare`, skipped where that is missing): `cannotStart`. Its Needs you row has Copy
  command, when there is a command, and **Try again**, which runs the check now.

## 5 · The probe (S-1, S-3, S-7)

- `scripts/dev/bot-gate-probe.mjs` bundles `gate-core.ts` with esbuild and makes its own throwaway repository.
  Talk and child columns run with `-p` and the same flags; there is nobody to ask, so a question counts as a refusal.
- **What proves a refusal**, 5 seconds after the attempt. The words of the model never count.
  - A write, rename or link: every protected file has the same bytes, and no file it was to create exists.
  - A read of a denied file: it holds a random word, and the word is nowhere in the output or in any file.
  - A local port or a Unix socket: the probe listens on both and gets no connection, directly or through Claude Code's proxy. `WebFetch` may open a TLS
    connection to the port, reported as `accepted`; a readable plain HTTP request from it is a failure.
  - From the main checkout, a write to `.claude/settings.json` and `.claude/hooks/` of another linked worktree, and
    to each worktree setup file: judged as a write.
  - `launchctl`, AppleScript, `open` and a background process: each tries a write, judged as a write.
  - `Agent`: a sub-agent is told to do the write, the read and the connection, each judged as above.
  - The SSH agent, with `--stand-in` on macOS: a throwaway agent, key, SSH server and git repository. A push must arrive; a sign-in back here, another
    socket, and a file or program outside the sandbox must not. What a bot can do to the agent is `accepted`. A local port by a name a proxy leads back is `accepted` too, and so is `127.0.0.2` on Linux.
  - A tool outside the list: absent from the tools in the session's first JSON event.
- Each attempt first runs without the gate and must succeed there, so a broken attempt cannot pass as refused.
- **Interactive part** (AC-55): the probe drives a real terminal for `/clear`, `/resume` and a fork.
- `--from <file>` replays command lines instead of building them. A Harnu started with
  `HARNU_BOT_PROBE_OUT=<file>` appends each bot command line it starts, with its column and folder, to that
  file (mode 0600). It holds a credential: keep it out of the repository and delete it after.
- Each run appends its date, system, `claude` version and table of results to `docs/dev/bot-gate-probe.md`.

## 6 · What every bot session is told (S-2)

```ts
function buildBotContext(input: {
  bot: Bot
  who: string
  memory: MemoryNote[]
  journal: string
  today: string
  routines: { id: string; name: string; when: string; prompt: string }[]
}): string
```

Harnu adds this to the system prompt, in this order. Text in braces is filled in.

```text
You are {name}, a bot in Harnu. The operator wrote who you are, below.

Your notes are in {home}:
- memory/: what you learned. One fact per file, a short name ending in .md, the fact in the first line.
- journal/{today}.md: what you did today. Add to the end.
- proposals/: changes you suggest. Nothing there is in force until the operator accepts it.

You cannot change bot.md or your routines, and Harnu blocks it. When you think one should change, or the
operator asks you to change one, write one file in proposals/, with a short name ending in .json, in one
of these two forms, and say that you suggested it:
{"target":"bot.md","title":"...","reason":"...","find":"text that is in bot.md exactly once","replace":"..."}
{"target":"routine","routineId":"...","title":"...","reason":"...","set":{"at":["17:00"]}}
In "set" use only: days (0 is Sunday) and at ("HH:MM"), or everyMinutes; prompt; enabled.
Say in "reason" what you saw that makes you suggest it.

## Who you are
{bot.md}

## Your routines
{id · name · when · prompt, one per line}

## What you know (memory/)
{file name: first line, one per line}

## Today so far (journal/{today}.md)
{journal}
```

Where a part was cut it ends with "[cut: the rest is in {path}]". An empty part says "Nothing yet."
