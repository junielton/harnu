import { resolveKeybindings } from '../../../src/main/keybindings-core'

// Fake `window.api` for the browser preview. Every method not listed in
// `overrides` resolves to `null` (or returns an unsubscribe for `on*`).
// Add an override here when a screen needs data to render.

const now = Date.now()
const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()

function session(id: string, projectPath: string, title: string, minAgo: number, state = 'idle') {
  return {
    sessionId: id,
    fullPath: `/home/demo/.claude/projects/x/${id}.jsonl`,
    fileMtime: now - minAgo * 60_000,
    firstPrompt: title,
    summary: title,
    messageCount: 12,
    created: iso(minAgo + 30),
    modified: iso(minAgo),
    gitBranch: 'main',
    projectPath,
    isSidechain: false,
    status: 'idle',
    agents: [],
    resumable: true,
    bridged: false,
    transcriptState: state
  }
}

const P1 = '/home/demo/Workspace/org/example-web'
const P2 = '/home/demo/Workspace/org/api-gateway'
const P3 = '/home/demo/Workspace/org/api-gateway-wt/feature-search'
const P4 = '/home/demo/Workspace/org/portal'

export const folders = [
  {
    path: P1,
    alias: 'example-web',
    gitBranch: 'main',
    repoId: 'repo-web',
    isMainWorktree: true,
    diskExists: true,
    sessions: [
      session(
        '11111111-0000-4000-8000-000000000001',
        P1,
        'Fix the login redirect loop',
        3,
        'working'
      ),
      session('11111111-0000-4000-8000-000000000002', P1, 'Add dark mode to settings', 45),
      session('11111111-0000-4000-8000-000000000003', P1, 'Refactor the checkout form', 300)
    ]
  },
  {
    path: P2,
    alias: 'api-gateway',
    gitBranch: 'main',
    repoId: 'repo-api',
    isMainWorktree: true,
    diskExists: true,
    sessions: [
      session(
        '22222222-0000-4000-8000-000000000001',
        P2,
        'Rate limiter for public routes',
        12,
        'needs-input'
      )
    ]
  },
  {
    path: P3,
    alias: 'feature-search',
    gitBranch: 'feature-search',
    repoId: 'repo-api',
    isMainWorktree: false,
    diskExists: true,
    sessions: [
      session('33333333-0000-4000-8000-000000000001', P3, 'Search endpoint with filters', 20)
    ]
  },
  {
    path: P4,
    alias: 'portal',
    gitBranch: 'main',
    repoId: 'repo-portal',
    isMainWorktree: true,
    diskExists: true,
    sessions: [session('44444444-0000-4000-8000-000000000001', P4, 'Upgrade to Vue 3.5', 1440)]
  }
]

const overrides: Record<string, (...a: unknown[]) => unknown> = {
  foldersLoad: async () => folders,
  claudeRescan: async () => folders,
  userProjectsList: async () => ({
    projects: [P1, P2, P4].map((p) => ({
      path: p,
      alias: p.split('/').pop(),
      addedAt: iso(10_000),
      worktrees: []
    })),
    hiddenPaths: []
  }),
  settingsDefaultPath: async () => '/home/demo/.config/harnu/settings.json',
  settingsLoad: async (p: unknown) => ({ path: p, data: { terminalFontSize: 13, uiZoom: 1 } }),
  uiZoomApply: () => undefined,
  keybindingsLoad: async () => ({ path: '', resolved: resolveKeybindings(null, { mac: false }) }),
  usageGet: async () => null,
  telemetryGet: async () => ({ perSession: [], lastKnown: [], fleet: null }),
  claudeChangelogGet: async () => ({ releases: [], lastReadVersion: '', lastFetchedAt: 0 }),
  automationsList: async () => ({ items: [], readOnly: null }),
  getPathForFile: () => '',
  ptyCreate: async () => 'fake-pty',
  ptyWrite: () => undefined,
  ptyResize: () => undefined,
  ptyDestroy: () => undefined,
  ptyList: async () => [],
  ptyListLive: async () => []
}

const calls = new Map<string, number>()

function fallback(name: string) {
  if (/^on[A-Z]/.test(name)) return () => () => undefined
  return (..._args: unknown[]) => {
    calls.set(name, (calls.get(name) ?? 0) + 1)
    // Methods that read a list get an empty one; everything else gets null.
    return Promise.resolve(/List($|[A-Z])|^list[A-Z]/.test(name) ? [] : null)
  }
}

const api = new Proxy(overrides, {
  get(target, prop) {
    if (typeof prop !== 'string') return undefined
    return target[prop] ?? fallback(prop)
  }
})

const w = window as unknown as Record<string, unknown>
w.api = api
w.electron = {
  ipcRenderer: {
    send: () => undefined,
    on: () => () => undefined,
    invoke: async () => null,
    removeAllListeners: () => undefined
  },
  process: { platform: 'linux', versions: {}, env: {} }
}
// Inspect which API calls hit the null fallback: `__mockCalls()` in the console.
w.__mockCalls = () => Object.fromEntries(calls)
