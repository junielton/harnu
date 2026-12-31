/**
 * T545 D3: a manifest entry and a card name the client a dispatch runs on. A refused client refuses
 * the whole batch before any card is stamped, naming the slug. The drain launches another client
 * without the routing table (its own model and effort), and a card with no client drains as before.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

const h = vi.hoisted(() => ({ enabled: ['copilot'] as string[] }))

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/experimental-clients', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isClientEnabled: (p: string): boolean => h.enabled.includes(p)
}))

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { createCardFile, readCard } from '../src/main/roadmap-ipc'
import { runDrainPass, type DrainCardView, type DrainPassDeps } from '../src/main/manifest-drain'
import { realTmpdir } from './helpers/tmp'

const submitManifest = WIRED_TOOLS.find((t) => t.op === 'submit_manifest')!.handler!
const baseCtx = { folders: [], denyFolders: [], bridge: undefined }

function text(res: CallToolResult): string {
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text content')
  return first.text
}

async function makeCard(folder: string, slug: string, extra = ''): Promise<void> {
  const created = await createCardFile(
    folder,
    slug,
    `---\nid: ${slug}\ntitle: ${slug}\nstatus: ready\nkind: feature\n${extra}---\nDo ${slug}.`
  )
  expect(created.ok).toBe(true)
}

describe('submit_manifest with a client', () => {
  let folder: string
  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-manifest-provider-'))
    h.enabled = ['copilot']
  })
  afterEach(async () => {
    await fs.rm(folder, { recursive: true, force: true })
  })

  it("an entry's client is stamped on its card with the approval", async () => {
    await makeCard(folder, 'fix-login')
    const res = await submitManifest(
      { folder, cards: [{ slug: 'fix-login', provider: 'copilot' }] },
      { ...baseCtx, folder }
    )
    expect(JSON.parse(text(res)).ok).toBe(true)
    const found = await readCard(folder, 'fix-login')
    expect(found.ok && found.card.provider).toBe('copilot')
  })

  it("an entry's client overrides the card's", async () => {
    await makeCard(folder, 'fix-login', 'provider: copilot\n')
    await submitManifest(
      { folder, cards: [{ slug: 'fix-login', provider: 'claude' }] },
      { ...baseCtx, folder }
    )
    const found = await readCard(folder, 'fix-login')
    expect(found.ok && found.card.provider).toBe('claude')
  })

  it("an entry's model and effort for another client are stamped on its card (D-5)", async () => {
    await makeCard(folder, 'fix-login')
    const res = await submitManifest(
      {
        folder,
        cards: [{ slug: 'fix-login', provider: 'copilot', model: 'gpt-5-mini', effort: 'high' }]
      },
      { ...baseCtx, folder }
    )
    expect(JSON.parse(text(res)).ok).toBe(true)
    const found = await readCard(folder, 'fix-login')
    expect(found.ok && found.card).toMatchObject({
      provider: 'copilot',
      clientModel: 'gpt-5-mini',
      clientEffort: 'high'
    })
  })

  it('a re-stamp without a model clears the one an earlier entry left', async () => {
    await makeCard(folder, 'fix-login', 'clientModel: gpt-5-mini\nclientEffort: high\n')
    await submitManifest(
      { folder, cards: [{ slug: 'fix-login', provider: 'copilot' }] },
      { ...baseCtx, folder }
    )
    const found = await readCard(folder, 'fix-login')
    expect(found.ok && found.card).not.toHaveProperty('clientModel')
    expect(found.ok && found.card).not.toHaveProperty('clientEffort')
  })

  it("a Claude card's entry model and effort stay a routing hint, never written", async () => {
    await makeCard(folder, 'fix-login')
    await submitManifest(
      { folder, cards: [{ slug: 'fix-login', model: 'opus', effort: 'high' }] },
      { ...baseCtx, folder }
    )
    const found = await readCard(folder, 'fix-login')
    expect(found.ok && found.card).not.toHaveProperty('clientModel')
  })

  it('a model that is not a model name refuses the batch and stamps nothing', async () => {
    await makeCard(folder, 'fix-login')
    const res = await submitManifest(
      { folder, cards: [{ slug: 'fix-login', provider: 'copilot', model: 'gpt 5: mini' }] },
      { ...baseCtx, folder }
    )
    expect(res.isError).toBe(true)
    expect(text(res)).toMatch(/fix-login/)
    const found = await readCard(folder, 'fix-login')
    expect(found.ok && found.card.approved).toBeFalsy()
  })

  it('a card with no client is stamped exactly as before', async () => {
    await makeCard(folder, 'fix-login')
    await submitManifest({ folder, cards: [{ slug: 'fix-login' }] }, { ...baseCtx, folder })
    const found = await readCard(folder, 'fix-login')
    expect(found.ok && found.card).not.toHaveProperty('provider')
  })

  it('a client that is off refuses the whole batch, naming the slug, and stamps nothing', async () => {
    h.enabled = []
    await makeCard(folder, 'ok-card')
    await makeCard(folder, 'fix-login', 'provider: copilot\n')
    const res = await submitManifest(
      { folder, cards: [{ slug: 'ok-card' }, { slug: 'fix-login' }] },
      { ...baseCtx, folder }
    )
    expect(res.isError).toBe(true)
    expect(text(res)).toMatch(/^CLIENT_DISABLED: card "fix-login" asks for copilot, which is off/)
    for (const slug of ['ok-card', 'fix-login']) {
      const found = await readCard(folder, slug)
      expect(found.ok && found.card.approved).toBeFalsy()
    }
  })

  it('T545 F7: Codex, off, is refused like that from the entry and from the card', async () => {
    await makeCard(folder, 'by-entry')
    await makeCard(folder, 'by-card', 'provider: codex\n')
    for (const card of [{ slug: 'by-entry', provider: 'codex' }, { slug: 'by-card' }]) {
      const res = await submitManifest({ folder, cards: [card] }, { ...baseCtx, folder })
      expect(text(res)).toContain(
        `CLIENT_DISABLED: card "${card.slug}" asks for codex, which is off. The operator turns it on in Settings → Clients and restarts Harnu`
      )
      const found = await readCard(folder, card.slug)
      expect(found.ok && found.card.approved).toBeFalsy()
    }
  })

  it('an unknown client is refused UNKNOWN_PROVIDER, naming the slug', async () => {
    await makeCard(folder, 'fix-login')
    const res = await submitManifest(
      { folder, cards: [{ slug: 'fix-login', provider: 'nope' }] },
      { ...baseCtx, folder }
    )
    expect(text(res)).toMatch(/^UNKNOWN_PROVIDER: card "fix-login" asks for nope/)
  })

  it('a mission step on a client without Harnu verbs is refused CLIENT_NO_MCP', async () => {
    await makeCard(folder, 'fix-login')
    const res = await submitManifest(
      {
        folder,
        cards: [
          { slug: 'fix-login', provider: 'copilot', missionId: 'mnt-0a1b2c3d', stepId: 'stp-1' }
        ]
      },
      { ...baseCtx, folder }
    )
    expect(text(res)).toMatch(/^CLIENT_NO_MCP: card "fix-login"/)
  })

  it('a card that already is a mission step is refused CLIENT_NO_MCP with no missionId on the entry', async () => {
    await makeCard(folder, 'fix-login', 'mission: mnt-0a1b2c3d\nstep: stp-1\nprovider: copilot\n')
    const res = await submitManifest(
      { folder, cards: [{ slug: 'fix-login' }] },
      { ...baseCtx, folder }
    )
    expect(text(res)).toMatch(/^CLIENT_NO_MCP: card "fix-login"/)
    const found = await readCard(folder, 'fix-login')
    expect(found.ok && found.card.approved).toBeFalsy()
  })
})

describe('create_card and update_card with a client', () => {
  const createCard = WIRED_TOOLS.find((t) => t.op === 'create_card')!.handler!
  const updateCard = WIRED_TOOLS.find((t) => t.op === 'update_card')!.handler!
  let folder: string
  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-card-provider-'))
  })
  afterEach(async () => {
    await fs.rm(folder, { recursive: true, force: true })
  })

  it('create_card writes a known client and refuses an unknown one', async () => {
    const ok = JSON.parse(
      text(
        await createCard(
          { folder, title: 'Fix login', provider: 'copilot' },
          { ...baseCtx, folder }
        )
      )
    )
    const found = await readCard(folder, ok.slug)
    expect(found.ok && found.card.provider).toBe('copilot')
    const res = await createCard(
      { folder, title: 'Other', provider: 'nope' },
      { ...baseCtx, folder }
    )
    expect(text(res)).toMatch(/^UNKNOWN_PROVIDER: Harnu has no client named "nope"/)
  })

  it('update_card refuses an unknown client and locks a bound card', async () => {
    await makeCard(folder, 'fix-login')
    const bad = await updateCard(
      { folder, slug: 'fix-login', set: { provider: 'nope' } },
      { ...baseCtx, folder }
    )
    expect(text(bad)).toMatch(/^UNKNOWN_PROVIDER/)
    await makeCard(folder, 'bound', 'session: 0f8fad5b-d9cb-469f-a165-70867728950e\n')
    const locked = await updateCard(
      { folder, slug: 'bound', set: { provider: 'copilot' } },
      { ...baseCtx, folder }
    )
    expect(text(locked)).toMatch(/^PROVIDER_LOCKED/)
  })
})

describe('the drain with a client', () => {
  function deps(cards: DrainCardView[], refuse: string | null = null) {
    const calls = {
      routed: 0,
      spawned: [] as Array<{ routing: unknown; provider: unknown; client?: unknown }>,
      bound: [] as string[],
      released: [] as string[],
      checked: [] as Array<{ slug: string; provider: string; mission?: string }>
    }
    const d: DrainPassDeps = {
      loadState: async () => ({ cards, wipLimit: 5 }),
      plan: async (_f, slug) => ({
        ok: true,
        mode: 'auto',
        prompt: `boot:${slug}`,
        grantId: `g-${slug}`,
        grantBudgetRemaining: 3
      }),
      resolveRouting: async () => {
        calls.routed += 1
        return { model: 'sonnet', effort: 'high' }
      },
      createWorktree: async () => null,
      spawnSession: async (_f, _p, routing, _a, provider, client) => {
        calls.spawned.push({ routing, provider, ...(client ? { client } : {}) })
        return { ok: true, sessionId: 'synthetic-1' }
      },
      rollbackWorktree: async () => ({ rolledBack: true, branchDeleted: null }),
      bindSession: async (_f, _s, _id, dispatchedWith) => {
        calls.bound.push(dispatchedWith)
        return true
      },
      resolveBranch: async () => undefined,
      releaseGrant: (g) => calls.released.push(g),
      emit: () => {},
      clientRefusal: (slug, provider, mission) => {
        calls.checked.push({ slug, provider, mission })
        return refuse
      }
    }
    return { d, calls }
  }

  it('a card with no client takes the routing table, as before', async () => {
    const { d, calls } = deps([{ slug: 'a', status: 'ready', approved: '1' }])
    await runDrainPass('/repo', d)
    expect(calls.routed).toBe(1)
    expect(calls.spawned).toEqual([
      { routing: { model: 'sonnet', effort: 'high' }, provider: undefined }
    ])
    expect(calls.bound).toEqual(['dispatched-with: sonnet·high'])
  })

  it("another client's card skips the routing table and launches with the client's own defaults", async () => {
    const { d, calls } = deps([{ slug: 'a', status: 'ready', approved: '1', provider: 'copilot' }])
    await runDrainPass('/repo', d)
    expect(calls.routed).toBe(0)
    expect(calls.spawned).toEqual([{ routing: null, provider: 'copilot' }])
    expect(calls.bound).toEqual(['dispatched-with: copilot · default'])
  })

  it("another client's card launches with the model and effort its entry stamped (D-5)", async () => {
    const { d, calls } = deps([
      {
        slug: 'a',
        status: 'ready',
        approved: '1',
        provider: 'copilot',
        clientModel: 'gpt-5-mini',
        clientEffort: 'high'
      }
    ])
    await runDrainPass('/repo', d)
    expect(calls.routed).toBe(0)
    expect(calls.spawned).toEqual([
      { routing: null, provider: 'copilot', client: { model: 'gpt-5-mini', effort: 'high' } }
    ])
    expect(calls.bound).toEqual(['dispatched-with: copilot · gpt-5-mini·high'])
  })

  it('a stamped model with no effort leaves the effort to the client', async () => {
    const { d, calls } = deps([
      { slug: 'a', status: 'ready', approved: '1', provider: 'copilot', clientModel: 'gpt-5-mini' }
    ])
    await runDrainPass('/repo', d)
    expect(calls.spawned[0].client).toEqual({ model: 'gpt-5-mini' })
    expect(calls.bound).toEqual(['dispatched-with: copilot · gpt-5-mini·default'])
  })

  it("the drain checks a step card's client against the card's own mission", async () => {
    const { d, calls } = deps(
      [{ slug: 'a', status: 'ready', approved: '1', provider: 'copilot', mission: 'mnt-0a1b2c3d' }],
      'CLIENT_NO_MCP: card "a" is a mission step'
    )
    const res = await runDrainPass('/repo', d)
    expect(calls.checked).toEqual([{ slug: 'a', provider: 'copilot', mission: 'mnt-0a1b2c3d' }])
    expect(calls.spawned).toEqual([])
    expect(res.failedCards).toEqual([
      { slug: 'a', reason: 'CLIENT_NO_MCP: card "a" is a mission step' }
    ])
  })

  it('a card whose client was turned off since the stamp fails with the reason and spawns nothing', async () => {
    const { d, calls } = deps(
      [{ slug: 'a', status: 'ready', approved: '1', provider: 'copilot' }],
      'CLIENT_DISABLED: Copilot CLI is off'
    )
    const res = await runDrainPass('/repo', d)
    expect(calls.spawned).toEqual([])
    expect(calls.released).toEqual(['g-a'])
    expect(res.failedCards).toEqual([{ slug: 'a', reason: 'CLIENT_DISABLED: Copilot CLI is off' }])
  })
})
