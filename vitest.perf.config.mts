import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// The scale-fixture perf suite (T697). Kept out of the main `vitest run`: timing needs a quiet
// process, so files run one at a time in one fork, and the sharded unit run would only add noise.
export default defineConfig({
  // BUG-265: a case may mount one component (`.vue`) against the fleet store.
  plugins: [vue()],
  test: {
    environment: 'node',
    include: ['tests/perf/**/*.perf.ts'],
    globals: false,
    globalSetup: ['tests/setup/tmp-root.ts'],
    reporters: ['default'],
    pool: 'forks',
    // Vitest 4 removed `poolOptions`; one fork reused for every file is now
    // `maxWorkers: 1` + `isolate: false` (the documented `singleFork` mapping).
    maxWorkers: 1,
    isolate: false,
    // Vitest 5 turned `clearMocks` on by default; keep the 2.x behavior.
    clearMocks: false,
    fileParallelism: false,
    testTimeout: 60_000
  }
})
