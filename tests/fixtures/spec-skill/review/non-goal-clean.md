---
status: draft
tier: large
---

# Acme record export

## Problem

Records can only be read one at a time. The request, atomized:

- R-1 Export every record of a workspace to a CSV file.
- R-2 Archived records are handled as the operator decides.
- R-3 Importing a CSV file back is not part of this work.

One entry point starts an export: the `acme export` command, which calls `exportRecords` in
`src/export/run.ts`.

## Goals

- G-1 An operator gets a workspace's records as one CSV file.

**Non-goals:**

- NG-1 No import command: nothing here reads a CSV file back (R-3).
- NG-2 `acme export` leaves archived records out of the file, per D-1 (R-2).

## Slices

### S-1 · Export to CSV

- depends-on: —
- substrate: worktree
- files-may-touch: `src/export/run.ts`, `src/export/cli.ts`, `tests/export.test.ts`
- produces: record-export
- consumes: existing:record-store
- acs: AC-1, AC-2

## Acceptance criteria

| id   | statement                                                         | proof                                         | refines/inherits | covers |
| ---- | ----------------------------------------------------------------- | --------------------------------------------- | ---------------- | ------ |
| AC-1 | `exportRecords` writes one CSV row per record, with a header row. | test:tests/export.test.ts::one row per record | —                | R-1    |
| AC-2 | `acme export` writes no row for an archived record.               | test:tests/export.test.ts::skips archived     | —                | R-2    |

## Open decisions

| id  | question                                                       | options       | default | status                       |
| --- | -------------------------------------------------------------- | ------------- | ------- | ---------------------------- |
| D-1 | Does `acme export` include archived records in the file (R-2)? | include; skip | skip    | resolved · skip · 2026-12-01 |
