import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
import eslintConfigPrettier from '@electron-toolkit/eslint-config-prettier'
import eslintPluginVue from 'eslint-plugin-vue'
import vueParser from 'vue-eslint-parser'

export default defineConfig(
  // .claude/worktrees holds full nested checkouts Harnu creates for parallel agent
  // sessions — without this, ESLint re-lints every source file in every worktree
  // on top of the real tree, inflating the file count enough to OOM the process.
  {
    // Generated report trees carry bundled/minified JS. Linting them is
    // meaningless AND actively harmful: enough messages to overflow V8's max
    // string length inside eslint's stylish formatter, which surfaces as a bare
    // `RangeError: Invalid string length` and takes the husky pre-push hook down
    // with it — so anyone who has run `test:coverage` or playwright locally
    // finds `git push` blocked by an error that names nothing.
    ignores: [
      '**/node_modules',
      '**/dist',
      '**/out',
      '.claude/**',
      // Harnu's own per-repo data dir (gitignored): agent scratch scripts, panels and evidence
      // land here, and linting them blocks `git push` over files no branch carries.
      '.harnu/**',
      // The engine writes these next to a loaded mod (companion mod, T389); never hand-edited.
      '**/.claude-plugin/types/**',
      // Approved mockups are design artifacts landed verbatim (e.g. docs/design/links-shelf), not app code.
      'docs/design/**',
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      // Bundled by evals/doc-reader/run.sh from gate-entry.ts on every run (T1 spike).
      'evals/*/hooks/gate.mjs'
    ]
  },
  tseslint.configs.recommended,
  eslintPluginVue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        ecmaFeatures: {
          jsx: true
        },
        extraFileExtensions: ['.vue'],
        parser: tseslint.parser
      }
    }
  },
  {
    files: ['**/*.{ts,mts,tsx,vue}'],
    rules: {
      'vue/require-default-prop': 'off',
      'vue/multi-word-component-names': 'off',
      'vue/block-lang': [
        'error',
        {
          script: {
            lang: 'ts'
          }
        }
      ],
      // Honor the repo's `_`-prefix convention for intentionally-unused bindings
      // (e.g. `registerHaikuHandlers(_getWindow)`, `(_e, payload) => …`).
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }
      ]
    }
  },
  {
    // Tests, one-off probe scripts, standalone runtime resources (e.g. the
    // orchestrator guard hook script, which runs as plain Node with zero build
    // step — real TS-style return-type annotations there would break execution)
    // don't need explicit return-type annotations. Eval harness scripts (evals/) are the same
    // kind of standalone tooling.
    files: ['tests/**', 'scripts/**', 'resources/**', 'evals/**'],
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'off'
    }
  },
  eslintConfigPrettier
)
