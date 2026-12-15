// Browser-only preview of the Harnu renderer with a fake `window.api`.
// Layout work only: no main process, no PTYs, no disk. Run it with
// `npm run dev:browser` (scripts/dev/browser-preview.sh).
import { resolve } from 'path'
import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

const repo = resolve(__dirname, '../../..')
const mockPath = resolve(__dirname, 'mock-api.ts')

// Load the fake API before the app entry, and drop the Electron CSP.
const injectMock: Plugin = {
  name: 'harnu-browser-mock',
  transformIndexHtml(html) {
    return html
      .replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, '')
      .replace(
        '<script type="module" src="/src/main.ts"></script>',
        `<script type="module" src="/@fs${mockPath}"></script>\n    <script type="module" src="/src/main.ts"></script>`
      )
  }
}

export default defineConfig({
  root: resolve(repo, 'src/renderer'),
  resolve: { alias: { '@renderer': resolve(repo, 'src/renderer/src') } },
  plugins: [injectMock, vue(), tailwindcss()],
  worker: { format: 'es' },
  // Its own dependency cache, so running this beside `npm run dev` never
  // invalidates the other server's pre-bundled modules.
  cacheDir: resolve(repo, 'node_modules/.vite-browser-preview'),
  server: { port: Number(process.env.PORT) || 5190, strictPort: true, fs: { allow: [repo] } }
})
