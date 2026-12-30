/**
 * How Codex 0.180.0 treats trust (T545 F5), as `evals/t545-codex/trust.mjs` records it: the part of a
 * scripted Codex that reads and writes a `config.toml`. The second Codex Harnu asks gets a real folder,
 * so what Harnu wrote there is what this one goes by.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { FakeCall, FakeCodex } from './codex-server'

export interface Folder {
  /** What Codex would save as trusted on a start that may write; null when nothing there needs trust. */
  project: string | null
  /** It has a `.codex` folder. `second-only`: it is Codex's own home, which only the second Codex takes for a project's. */
  codex?: boolean | 'second-only'
}

type List = Record<string, string | null>

export class TrustWorld {
  readonly folders = new Map<string, Folder>()
  /** The operator's list, as their own Codex reports it. */
  list: List = {}
  /** The operator's own top-level settings. */
  settings: Record<string, unknown> = {}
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

  private folder(cwd: string): Folder {
    const known = this.folders.get(cwd)
    if (known) return known
    const codex = existsSync(join(cwd, '.codex'))
    return { project: codex || existsSync(join(cwd, '.git', 'HEAD')) ? cwd : null, codex }
  }

  private level(c: FakeCall, cwd: string): string | null {
    const list = this.listOf(c)
    const { project } = this.folder(cwd)
    return list[cwd] ?? (project === null ? null : (list[project] ?? null))
  }

  private answer(c: FakeCall, value: unknown): void {
    c.reply(this.twist && this.isSecond(c) ? this.twist(c, value) : value)
  }

  private readConfig(c: FakeCall): void {
    const cwd = String(c.params.cwd)
    const { project, codex } = this.folder(cwd)
    const level = this.level(c, cwd)
    const list = this.listOf(c)
    const why =
      level === 'trusted'
        ? null
        : level === 'untrusted'
          ? `${project ?? cwd} is marked as untrusted in the effective configuration.`
          : `To load project-local config, hooks, and exec policies, add ${project ?? cwd} as a trusted project in /x/config.toml.`
    const shows = codex === true || (codex === 'second-only' && this.isSecond(c))
    this.answer(c, {
      config: {
        ...(this.isSecond(c) ? {} : this.settings),
        projects: Object.keys(list).length
          ? Object.fromEntries(Object.entries(list).map(([k, v]) => [k, { trust_level: v }]))
          : null
      },
      origins: {},
      layers: [
        ...(shows
          ? [
              {
                name: { type: 'project', dotCodexFolder: join(cwd, '.codex') },
                config: {},
                disabledReason: why
              }
            ]
          : []),
        { name: { type: 'user', file: '/x/config.toml' }, config: {}, disabledReason: null }
      ]
    })
  }

  private startSecond(c: FakeCall): void {
    const cwd = String(c.params.cwd)
    const writes = c.params.sandbox === 'workspace-write'
    const { project, codex } = this.folder(cwd)
    const level = this.level(c, cwd)
    const saves = writes && level === null && project !== null
    if (saves) {
      const file = this.file(c)
      const entry = `\n[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`
      writeFileSync(file, readFileSync(file, 'utf8') + entry)
    }
    const loadedProject = !!codex && (level === 'trusted' || saves) && basename(cwd) !== 'control'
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
