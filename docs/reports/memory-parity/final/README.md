# Parity comparison, evidence of the probe and read rows

`verdicts.json` holds the 25 rows that are not measured by the runner, and the `by-choice` entries of R14, R22 and N3. The Harnu side is judged at
commit `87a802732`, ai-memory at 3.8.1 (`6e63c512`).

## Harnu side

`sh docs/reports/memory-parity/final/rerun-probes-harnu.sh [work folder] [part pattern]`, from the
repository root. The evidence is the chapter's own tests: no row was seen in a live app.

All parts passed at `fea4df838`. The head then moved to `87a802732`;
`git diff fea4df838 87a802732 --stat` shows only `src/main/pty.ts` and
`tests/pty-spawn-mcp-withholding.test.ts`. The parts with tests that import `pty.ts` (R01, R10, N1, N2)
ran again at `87a802732` and passed. The other parts were not run a second time.

## ai-memory side

Each script runs inside the sealed container, fed to the runner's shell; its first lines give the
command. Output: `ai-memory-probes.log` and `ai-memory-probes-2.log`. The seed set at 20 pages, with
`--history by-hand` (the automatic import of history lost its race on the first try).
