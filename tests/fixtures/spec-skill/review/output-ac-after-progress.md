---
status: draft
tier: medium
---

# Acme record export

## Problem

Records can only be read one at a time. The request, atomized:

- R-1 Export every record of a workspace to a CSV file.
- R-2 The command says how many records it exported.

`acme export <workspace> <file>` calls `exportRecords` in `src/export/run.ts`, which writes the
records of `<workspace>` to `<file>`: the CSV header line is `id,title,created_at,archived`, then
one row per record in that column order.

While it runs, `acme export` prints a progress line `exported <k> of <n>` to stdout after every
100 records, then, last, the summary line `exported <n> records` to stdout.

## Slices

### S-1 · Export to CSV

- depends-on: —
- substrate: worktree
- files-may-touch: `src/export/run.ts`, `src/export/cli.ts`, `tests/export.test.ts`
- produces: record-export
- consumes: existing:record-store
- acs: AC-1, AC-2

## Acceptance criteria

| id   | statement                                                                                    | proof                                         | refines/inherits | covers |
| ---- | -------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------- | ------ |
| AC-1 | `exportRecords` writes the header line, then one row per record.                             | test:tests/export.test.ts::one row per record | —                | R-1    |
| AC-2 | On 250 records, the first line `acme export` prints to stdout equals `exported 250 records`. | test:tests/export.test.ts::summary line       | —                | R-2    |
