/**
 * How Codex 0.180.0 treats trust (T545 F5), as `evals/t545-codex/trust.mjs` records it: the part of a
 * scripted Codex that reads and writes a `config.toml`. The second Codex Harnu asks gets a real folder,
 * so what Harnu wrote there is what this one goes by.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { FakeCall, FakeCodex } from './codex-server'

export interface Folder {
  /** What Codex would save as trusted on a start that may write; null when nothing there needs trust. */
  project: string | null
  /** It has a `.codex` folder. `second-only`: it is Codex's own home, which only the second Codex takes for a project's. */
  codex?: boolean | 'second-only'
  /** The folders above it, up to `root`, whose `.codex` counts here too. */
  above?: string[]
  /** The one of `above` whose `.codex` is Codex's own home: only the second Codex takes it for a project's. */
  home?: string
  /** The checkout it is in, where that is not `project`: a worktree. */
  root?: string
  /**
   * Outside git: the folder at or above it that has `.hg`. Once `project_root_markers` names that, a start
   * saves the folder itself, whoever trusts the one with the marker, and a `.codex` there counts too.
   */
  hg?: string
}

type List = Record<string, string | null>

export class TrustWorld {
  readonly folders = new Map<string, Folder>()
  /** The folder with the operator's own Codex home in it, where the disk counts: only a second Codex takes it for a project's. */
  codexHome: string | null = null
  /** The operator's list, as their own Codex reports it. */
  list: List = {}
  /** The operator's own top-level settings. */
  settings: Record<string, unknown> = {}
  /** `project_root_markers` of the project's own settings: `config/read` shows it, and Codex ignores it. */
  projectMarkers: string[] | null = null
  /** What a trusted project's own settings make of an answer: the second Codex must not go by it. */
  projectAnswer: { sandbox: string; approvalPolicy: string } | null = null
  /** Every `thread/start` of a second Codex, with whether that project's own settings were loaded. */
  readonly asked: Array<{ cwd: string; writes: boolean; loadedProject: boolean }> = []
  /** Changes one answer of a second Codex, before it is sent. */
  twist: ((call: FakeCall, answer: unknown) => unknown) | null = null

  constructor(readonly codex: FakeCodex) {
    codex.on('config/read', (c) => this.readConfig(c))
    const start = codex.scripted('thread/start')
    codex.on('thread/start', (c) => (this.isSecond(c) ? this.startSecond(c) : start(c)))
  }

  isSecond(c: FakeCall): boolean {
    return c.server.spec.process.env.CODEX_HOME !== undefined
  }

  private file(c: FakeCall): string {
    return join(c.server.spec.process.env.CODEX_HOME, 'config.toml')
  }

  private listOf(c: FakeCall): List {
    if (!this.isSecond(c)) return this.list
    const out: List = {}
    const entry = /^\[projects\.("(?:[^"\\]|\\.)*")\]\n(?:trust_level = "(\w+)"\n)?/gm
    for (const [, key, level] of readFileSync(this.file(c), 'utf8').matchAll(entry)) {
      out[JSON.parse(key) as string] = level ?? null
    }
    return out
  }

  /** The operator's `project_root_markers`, as this Codex has it. */
  private markers(c: FakeCall): unknown {
    if (!this.isSecond(c)) return this.settings.project_root_markers
    const line = /^project_root_markers = (.*)$/m.exec(readFileSync(this.file(c), 'utf8'))
    return line ? JSON.parse(line[1]) : undefined
  }

  private folder(c: FakeCall, cwd: string): Folder {
    const known = this.folders.get(cwd)
    if (known?.hg) {
      const marked = ((this.markers(c) ?? ['.git']) as string[]).includes('.hg')
      return marked ? { ...known, project: cwd, root: known.hg } : { ...known, above: [] }
    }
    return known ?? this.onDisk(c, cwd)
  }

  /** What Codex makes of a folder no test describes: a `.git` folder is a repository only with a HEAD in it. */
  private onDisk(c: FakeCall, cwd: string): Folder {
    const up: string[] = [cwd]
    while (dirname(up[0]) !== up[0]) up.unshift(dirname(up[0]))
    up.reverse()
    const has = (at: string, name: string): boolean => {
      const path = join(at, name)
      if (name !== '.git' || !existsSync(path)) return existsSync(path)
      return statSync(path).isFile() || existsSync(join(path, 'HEAD'))
    }
    const names = (this.markers(c) ?? ['.git']) as string[]
    const repo = up.find((at) => existsSync(join(at, '.git', 'HEAD')))
    const marked = up.find((at) => names.some((name) => has(at, name)))
    const settings = up
      .slice(0, up.indexOf(marked ?? cwd) + 1)
      .filter((at) => existsSync(join(at, '.codex')))
    const own = settings.includes(cwd)
    return {
      project: repo ?? (marked || own ? cwd : null),
      codex: own && cwd === this.codexHome ? 'second-only' : own,
      above: settings.filter((at) => at !== cwd),
      root: marked,
      ...(this.codexHome ? { home: this.codexHome } : {}),
      ...(repo ? {} : { hg: marked ?? cwd })
    }
  }

  /** The first of these the list has an entry for decides, also one without a level. */
  private first(c: FakeCall, paths: Array<string | null | undefined>): string | null {
    const list = this.listOf(c)
    const hit = paths.find((p) => typeof p === 'string' && p in list)
    return hit ? list[hit] : null
  }

  /** The trust a start goes by: never that of a folder in between, nor of the worktree. */
  private level(c: FakeCall, cwd: string): string | null {
    return this.first(c, [cwd, this.folder(c, cwd).project])
  }

  /** The trust the `.codex` in `at` goes by. */
  private layerLevel(c: FakeCall, cwd: string, at: string): string | null {
    const { root, project, hg } = this.folder(c, cwd)
    return this.first(c, [at, root, hg ? null : project])
  }

  private answer(c: FakeCall, value: unknown): void {
    c.reply(this.twist && this.isSecond(c) ? this.twist(c, value) : value)
  }

  private readConfig(c: FakeCall): void {
    const cwd = String(c.params.cwd)
    const { project, codex, above = [], home } = this.folder(c, cwd)
    const list = this.listOf(c)
    const why = (level: string | null): string | null =>
      level === 'trusted'
        ? null
        : level === 'untrusted'
          ? `${project ?? cwd} is marked as untrusted in the effective configuration.`
          : `To load project-local config, hooks, and exec policies, add ${project ?? cwd} as a trusted project in /x/config.toml.`
    const own = codex === true || (codex === 'second-only' && this.isSecond(c)) ? [cwd] : []
    this.answer(c, {
      config: {
        ...(this.isSecond(c) ? {} : this.settings),
        project_root_markers: this.projectMarkers ?? this.markers(c) ?? ['.git'],
        projects: Object.keys(list).length
          ? Object.fromEntries(Object.entries(list).map(([k, v]) => [k, { trust_level: v }]))
          : null
      },
      origins: {},
      layers: [
        ...[...own, ...above.filter((at) => at !== home || this.isSecond(c))].map((at) => ({
          name: { type: 'project', dotCodexFolder: join(at, '.codex') },
          config: this.projectMarkers ? { project_root_markers: this.projectMarkers } : {},
          disabledReason: why(this.layerLevel(c, cwd, at))
        })),
        {
          name: { type: 'user', file: '/x/config.toml' },
          config: { project_root_markers: this.markers(c) },
          disabledReason: null
        },
        { name: { type: 'system', file: '/etc/x.toml' }, config: {}, disabledReason: null }
      ]
    })
  }

  private startSecond(c: FakeCall): void {
    const cwd = String(c.params.cwd)
    const writes = c.params.sandbox === 'workspace-write'
    const { project, codex, above = [] } = this.folder(c, cwd)
    const level = this.level(c, cwd)
    const saves = writes && level === null && project !== null
    if (saves) {
      const file = this.file(c)
      const entry = `\n[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`
      writeFileSync(file, readFileSync(file, 'utf8') + entry)
    }
    const loadedProject =
      [...(codex ? [cwd] : []), ...above].some((at) => this.layerLevel(c, cwd, at) === 'trusted') &&
      basename(cwd) !== 'control'
    this.asked.push({ cwd, writes, loadedProject })
    const own = loadedProject ? this.projectAnswer : null
    this.answer(c, {
      thread: { id: 'asked', status: { type: 'idle' } },
      cwd,
      sandbox: { type: own?.sandbox ?? (writes || level !== null ? 'workspaceWrite' : 'readOnly') },
      approvalPolicy: own?.approvalPolicy ?? (level === 'untrusted' ? 'untrusted' : 'on-request')
    })
  }
}
