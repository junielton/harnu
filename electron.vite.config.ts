import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

// T16: electron-vite 6.0.0 derives the build targets from the installed Electron major, but its table stops
// at Electron 44 and falls back to that row (node24.18 / chrome152) for Electron 45. Pin the targets to what
// Electron 45.6.1 actually ships (`process.versions`: Node 24.23.0, Chrome 156). Update these when Electron
// is bumped, or drop them once electron-vite knows the installed major.
const ELECTRON_NODE_TARGET = 'node24.23'
const ELECTRON_CHROME_TARGET = 'chrome156'

export default defineConfig({
  main: {
    // Dependencies are externalized by default (`build.externalizeDeps`), which replaces the deprecated
    // `externalizeDepsPlugin()`.
    build: {
      target: ELECTRON_NODE_TARGET,
      rollupOptions: {
        // BUG-266: the app's main entry plus the spawn helper, which runs in its own process (an Electron
        // utilityProcess) and does the forking so the main thread never does. The helper is one
        // self-contained script with no local imports, so it never shares a chunk with the app.
        input: {
          index: resolve('src/main/index.ts'),
          'spawn-helper': resolve('src/main/spawn-helper.ts'),
          // The usage scan, started by usage-cost.ts as a worker thread so transcripts are never parsed
          // on the main thread.
          'usage-scan-worker': resolve('src/main/usage-scan-worker.ts'),
          // T545 D7: the screen models of message-tool sessions, parsed off the main thread (P1).
          'session-screen-worker': resolve('src/main/session-screen-worker.ts'),
          // The PTY host process (the default; HARNU_PTY_HOST=0 keeps the core in main), forked by src/main/index.ts.
          'pty-host': resolve('src/main/pty-host/entry.ts'),
          'screen-worker': resolve('src/main/pty-host/screen-worker.ts')
        }
      }
    }
  },
  preload: {
    build: {
      target: ELECTRON_NODE_TARGET,
      rollupOptions: {
        // T564 U1: the app preload plus the browser-pane GUEST preload (spec §3.3). The guest runs sandboxed
        // with contextIsolation, so it is its own single self-contained entry and never shares code with the
        // app preload: the guest must never see `window.api`.
        input: {
          index: resolve('src/preload/index.ts'),
          'browser-guest': resolve('src/preload/browser-guest.ts')
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    // BUG-117: `speech-kokoro.ts` spawns `speech-kokoro-worker.ts` as
    // `new Worker(url, { type: 'module' })`. Vite's default worker bundle
    // format is `iife`; forcing `es` keeps the built chunk an ES module so it
    // matches the `type: 'module'` the constructor call declares.
    worker: { format: 'es' },
    build: { target: ELECTRON_CHROME_TARGET },
    plugins: [vue(), tailwindcss()]
  }
})
