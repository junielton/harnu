import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  appendTombstone,
  composeUpCommand,
  derivePaused,
  isTombstone,
  journalFile,
  parseJournal,
  readJournal,
  restoreHintForRemove,
  restoreHintForStop,
  serializeTombstone,
  shellQuote
} from '../src/main/containers/containers-journal'
import type { Tombstone } from '../src/main/containers/containers-wire'
import { realTmpdir } from './helpers/tmp'

function tomb(at: number, over: Partial<Tombstone> = {}): Tombstone {
  return {
    at,
    actor: 'operator',
    verb: 'stop',
    stacks: [
      {
        stack: 'proj-82',
        name: 'proj-82',
        path: '/home/dev/org/proj/www',
        containerIds: ['a'.repeat(64)],
        freed: { ramBytes: 10, ports: [8082], volumes: [], volumeBytes: 0 }
      }
    ],
    restoreHint: 'docker start aaaaaaaaaaaa',
    ...over
  }
}

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

describe('tombstone (de)serialization', () => {
  it('writes one JSON line and parses it back unchanged', () => {
    const t = tomb(1)
    const line = serializeTombstone(t)
    expect(line.endsWith('\n')).toBe(true)
    expect(line.slice(0, -1)).not.toContain('\n')
    expect(parseJournal(line)).toEqual([t])
  })

  it("round-trips a removal's kept volumes, and drops a line whose keptVolumes is malformed (T331)", () => {
    const base = tomb(7, { verb: 'remove', restoreHint: null })
    const kept: Tombstone = {
      ...base,
      stacks: [{ ...base.stacks[0]!, keptVolumes: ['proj-82_mysql'], keptVolumeBytes: 249_200_000 }]
    }
    expect(parseJournal(serializeTombstone(kept))).toEqual([kept])
    const bad = { ...base, stacks: [{ ...base.stacks[0]!, keptVolumes: 'proj-82_mysql' }] }
    expect(isTombstone(bad)).toBe(false)
    const badBytes = {
      ...base,
      stacks: [{ ...base.stacks[0]!, keptVolumes: [], keptVolumeBytes: '1' }]
    }
    expect(isTombstone(badBytes)).toBe(false)
  })

  it('returns newest first, skips malformed lines, and honors the limit', () => {
    const content = [
      serializeTombstone(tomb(1)),
      'not json\n',
      JSON.stringify({ at: 5, actor: 'robot', verb: 'stop', stacks: [], restoreHint: null }) + '\n',
      JSON.stringify({ ...tomb(6), stacks: [{ stack: 'x' }] }) + '\n',
      serializeTombstone(tomb(3, { actor: 'agent' })),
      serializeTombstone(tomb(2, { verb: 'remove', restoreHint: null }))
    ].join('')
    expect(parseJournal(content).map((t) => t.at)).toEqual([3, 2, 1])
    expect(parseJournal(content, 1).map((t) => t.at)).toEqual([3])
  })

  it('validates every field', () => {
    expect(isTombstone(tomb(1))).toBe(true)
    expect(isTombstone(null)).toBe(false)
    expect(isTombstone({ ...tomb(1), verb: 'kill' })).toBe(false)
    expect(isTombstone({ ...tomb(1), restoreHint: 3 })).toBe(false)
    const badFreed = { ...tomb(1).stacks[0]!, freed: { ...tomb(1).stacks[0]!.freed, ports: ['x'] } }
    expect(isTombstone({ ...tomb(1), stacks: [badFreed] })).toBe(false)
  })
})

describe('a pause tombstone (U3.4)', () => {
  const paused = {
    project: 'proj-82',
    workingDir: '/w',
    configFiles: ['/w/compose.yml'],
    profiles: [],
    envFile: null,
    hasBuild: false,
    ports: [8082],
    restoreCommand: 'docker compose -p proj-82 --project-directory /w -f /w/compose.yml up -d',
    pausedAt: 5
  }
  const withPaused = (value: unknown): Tombstone => {
    const t = tomb(5, { actor: 'autopilot' })
    return { ...t, stacks: [{ ...t.stacks[0]!, paused: value } as never] }
  }

  it('is accepted when its record is whole, and parsed back unchanged', () => {
    const t = withPaused(paused)
    expect(isTombstone(t)).toBe(true)
    expect(parseJournal(serializeTombstone(t))).toEqual([t])
  })

  it.each([
    ['a missing restore command', { ...paused, restoreCommand: undefined }],
    ['ports that are not numbers', { ...paused, ports: ['x'] }],
    ['a non-boolean build flag', { ...paused, hasBuild: 'yes' }],
    ['files that are not strings', { ...paused, configFiles: [1] }],
    ['not an object', 'paused']
  ])('is rejected with %s', (_name, value) => {
    expect(isTombstone(withPaused(value))).toBe(false)
  })
})

describe('restore hints (PRD §3.5)', () => {
  it('after a stop of a standalone container: docker start with every stopped container', () => {
    const standalone = {
      kind: 'container',
      project: null,
      worktreePath: null,
      worktreeExists: false
    }
    expect(restoreHintForStop(standalone, ['a'.repeat(64), 'b'.repeat(12)])).toBe(
      `docker start ${'a'.repeat(12)} ${'b'.repeat(12)}`
    )
    expect(restoreHintForStop(standalone, [])).toBeNull()
  })

  it('after a stop of a compose stack: the compose up command, never docker start (U3.4 AC-3)', () => {
    const hint = restoreHintForStop(
      {
        kind: 'compose',
        project: 'proj-82',
        worktreePath: '/w',
        worktreeExists: true,
        facts: { configFiles: ['/w/compose.yml'], envFile: null }
      },
      ['a'.repeat(64)]
    )
    expect(hint).toBe('docker compose -p proj-82 --project-directory /w -f /w/compose.yml up -d')
    expect(hint).not.toContain('docker start')
  })

  it('a compose stack whose directory is unknown or gone has no honest hint — null, not docker start', () => {
    const base = { kind: 'compose' as const, project: 'p', worktreeExists: true }
    expect(restoreHintForStop({ ...base, worktreePath: null }, ['a'.repeat(64)])).toBeNull()
    expect(
      restoreHintForStop({ ...base, worktreePath: '/gone', worktreeExists: false }, [
        'a'.repeat(64)
      ])
    ).toBeNull()
  })

  it('after a removal whose worktree still exists: the compose recreate command', () => {
    expect(
      restoreHintForRemove({
        kind: 'compose',
        project: 'proj-231',
        worktreePath: '/home/dev/org/proj/www',
        worktreeExists: true
      })
    ).toBe('docker compose -p proj-231 --project-directory /home/dev/org/proj/www up -d')
  })

  it('names the project, so a -p or COMPOSE_PROJECT_NAME stack comes back with its volumes', () => {
    expect(
      restoreHintForRemove({
        kind: 'compose',
        project: 'custom name',
        worktreePath: '/w',
        worktreeExists: true
      })
    ).toBe(`docker compose -p 'custom name' --project-directory /w up -d`)
    expect(
      restoreHintForRemove({
        kind: 'compose',
        project: null,
        worktreePath: '/w',
        worktreeExists: true
      })
    ).toBe('docker compose --project-directory /w up -d')
  })

  it('after a removal: the facts add compose files, profiles, env file and --build', () => {
    expect(
      restoreHintForRemove({
        kind: 'compose',
        project: 'p',
        worktreePath: '/w',
        worktreeExists: true,
        facts: { configFiles: ['/w/a.yml'], profiles: ['web'], envFile: '/w/.env', hasBuild: true }
      })
    ).toBe(
      'docker compose -p p --project-directory /w -f /w/a.yml --profile web --env-file /w/.env up -d --build'
    )
  })

  it('after a removal whose worktree is gone, or of a standalone container: nothing', () => {
    expect(
      restoreHintForRemove({
        kind: 'compose',
        project: 'p',
        worktreePath: '/gone',
        worktreeExists: false
      })
    ).toBeNull()
    expect(
      restoreHintForRemove({
        kind: 'container',
        project: null,
        worktreePath: '/x',
        worktreeExists: true
      })
    ).toBeNull()
    expect(
      restoreHintForRemove({
        kind: 'compose',
        project: 'p',
        worktreePath: null,
        worktreeExists: true
      })
    ).toBeNull()
  })

  it('quotes a hostile path so a pasted hint stays literal', () => {
    expect(shellQuote('/a/b')).toBe('/a/b')
    expect(shellQuote("/tmp/x;rm -rf ~/it's")).toBe(`'/tmp/x;rm -rf ~/it'\\''s'`)
    expect(
      restoreHintForRemove({
        kind: 'compose',
        project: 'x;id',
        worktreePath: '/tmp/$(id)',
        worktreeExists: true
      })
    ).toBe(`docker compose -p 'x;id' --project-directory '/tmp/$(id)' up -d`)
  })
})

describe('composeUpCommand (U3.4 AC-2)', () => {
  const base = {
    project: 'proj-231',
    workingDir: '/home/dev/org/proj/www',
    configFiles: [] as string[],
    profiles: [] as string[],
    envFile: null as string | null,
    hasBuild: false
  }

  it('image-only stack: plain up -d', () => {
    expect(composeUpCommand(base)).toBe(
      'docker compose -p proj-231 --project-directory /home/dev/org/proj/www up -d'
    )
  })

  it('a stack that builds gets --build', () => {
    expect(composeUpCommand({ ...base, hasBuild: true })).toBe(
      'docker compose -p proj-231 --project-directory /home/dev/org/proj/www up -d --build'
    )
  })

  it('names every compose file in order, then profiles, then the env file', () => {
    expect(
      composeUpCommand({
        ...base,
        configFiles: ['/w/compose.yml', '/w/compose.dev.yml'],
        profiles: ['web', 'jobs'],
        envFile: '/w/.env.dev',
        hasBuild: true
      })
    ).toBe(
      'docker compose -p proj-231 --project-directory /home/dev/org/proj/www ' +
        '-f /w/compose.yml -f /w/compose.dev.yml --profile web --profile jobs ' +
        '--env-file /w/.env.dev up -d --build'
    )
  })

  it('quotes paths with spaces or quotes so the pasted command stays literal', () => {
    expect(
      composeUpCommand({
        ...base,
        workingDir: '/tmp/my proj',
        configFiles: ["/tmp/my proj/it's.yml"],
        envFile: '/tmp/$(id)/.env'
      })
    ).toBe(
      `docker compose -p proj-231 --project-directory '/tmp/my proj' ` +
        `-f '/tmp/my proj/it'\\''s.yml' --env-file '/tmp/$(id)/.env' up -d`
    )
  })

  it('a null project omits -p', () => {
    expect(composeUpCommand({ ...base, project: null })).toBe(
      'docker compose --project-directory /home/dev/org/proj/www up -d'
    )
  })
})

describe('journal file', () => {
  it('lives at <userData>/containers-log.jsonl and appends one line per tombstone', async () => {
    const dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-containers-journal-'))
    dirs.push(dir)
    const file = journalFile(path.join(dir, 'nested'))
    expect(path.basename(file)).toBe('containers-log.jsonl')
    await appendTombstone(file, tomb(1))
    await appendTombstone(file, tomb(2))
    const raw = await fs.readFile(file, 'utf8')
    expect(raw.trim().split('\n')).toHaveLength(2)
    expect((await readJournal(file)).map((t) => t.at)).toEqual([2, 1])
    expect(await readJournal(file, 1)).toHaveLength(1)
  })

  it('reads a missing journal as empty', async () => {
    expect(await readJournal('/nonexistent/containers-log.jsonl')).toEqual([])
  })
})

describe('derivePaused — the paused registry is the journal (U3.4 AC-5)', () => {
  const record = (project: string, at: number) => ({
    project,
    workingDir: `/w/${project}`,
    configFiles: [],
    profiles: [],
    envFile: null,
    hasBuild: false,
    ports: [8082],
    restoreCommand: `docker compose -p ${project} --project-directory /w/${project} up -d`,
    pausedAt: at
  })
  const pauseTomb = (
    project: string,
    at: number,
    actor: 'autopilot' | 'operator' = 'autopilot'
  ) => {
    const t = tomb(at, { actor })
    return {
      ...t,
      stacks: [{ ...t.stacks[0]!, stack: project, name: project, paused: record(project, at) }]
    }
  }
  const plain = (project: string, at: number, verb: Tombstone['verb']): Tombstone => {
    const t = tomb(at, { verb })
    return { ...t, stacks: [{ ...t.stacks[0]!, stack: project, name: project }] }
  }

  it('lists a paused stack with its actor and name, newest first', () => {
    const out = derivePaused([pauseTomb('b', 20), pauseTomb('a', 10, 'operator')], new Set())
    expect(out.map((p) => [p.stack, p.name, p.actor, p.pausedAt])).toEqual([
      ['b', 'b', 'autopilot', 20],
      ['a', 'a', 'operator', 10]
    ])
    expect(out[0]!.restoreCommand).toContain('docker compose -p b')
  })

  it('survives a restart: the same answer from a journal read cold', () => {
    const journal = parseJournal(
      [pauseTomb('a', 10), plain('other', 12, 'stop')].map(serializeTombstone).join('')
    )
    expect(derivePaused(journal, new Set()).map((p) => p.stack)).toEqual(['a'])
  })

  it('a later tombstone for the stack ends the pause', () => {
    for (const verb of ['start', 'remove', 'stop', 'sweep'] as const) {
      expect(derivePaused([plain('a', 20, verb), pauseTomb('a', 10)], new Set())).toEqual([])
    }
  })

  it('a stack with containers again is no longer paused', () => {
    expect(derivePaused([pauseTomb('a', 10)], new Set(['a']))).toEqual([])
    expect(derivePaused([pauseTomb('a', 10)], new Set(['b'])).map((p) => p.stack)).toEqual(['a'])
  })

  it('two pauses of the same stack are one entry — the newest', () => {
    const out = derivePaused([pauseTomb('a', 30), pauseTomb('a', 10)], new Set())
    expect(out.map((p) => p.pausedAt)).toEqual([30])
  })

  it('a pause that was undone and repeated counts once, at the second pause', () => {
    const out = derivePaused(
      [pauseTomb('a', 30), plain('a', 20, 'start'), pauseTomb('a', 10)],
      new Set()
    )
    expect(out.map((p) => p.pausedAt)).toEqual([30])
  })

  it('an empty journal has nothing paused', () => {
    expect(derivePaused([], new Set())).toEqual([])
  })
})

describe('the optional reason of a journal line (U3.5 AC-5)', () => {
  const line = {
    at: 1,
    actor: 'autopilot',
    verb: 'stop',
    stacks: [],
    restoreHint: null
  }

  it('accepts a line with a string reason, and one without', () => {
    expect(isTombstone({ ...line, reason: 'Paused `x` — idle 3 h · bring back: `y`' })).toBe(true)
    expect(isTombstone(line)).toBe(true)
  })

  it('rejects a reason that is not a string', () => {
    expect(isTombstone({ ...line, reason: 3 })).toBe(false)
    expect(isTombstone({ ...line, reason: null })).toBe(false)
  })

  it('keeps the reason when the line is read back', () => {
    const t = { ...line, reason: 'Paused `x` — idle 3 h · bring back: `y`' }
    expect(parseJournal(JSON.stringify(t))[0]!.reason).toBe(t.reason)
  })
})
