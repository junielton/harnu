---
status: draft
tier: large
---

# Acme record export

## Problem

Records can only be read one at a time. The request, atomized:

- R-1 Export every record of a workspace to a CSV file.
- R-2 Archived records are handled as the operator decides.
- R-3 A failed upload of the CSV file is reported.

Two entry points start an export: the `acme export` command and the `POST /api/export` endpoint.
Both call `exportRecords` in `src/export/run.ts`.

## Goals

- G-1 An operator gets a workspace's records as one CSV file, from the command or the endpoint.

**Non-goals:**

- NG-1 `acme export` does not retry a failed upload; it exits with code 3 (R-3).
- NG-2 `POST /api/export` leaves archived records out of the file, per D-1 (R-2).

## Slices

### S-1 · Export to CSV

- depends-on: —
- substrate: worktree
- files-may-touch: `src/export/run.ts`, `src/export/cli.ts`, `src/export/http.ts`, `tests/export.test.ts`
- produces: record-export
- consumes: existing:record-store
- acs: AC-1, AC-2, AC-3

## Acceptance criteria

| id   | statement                                                                | proof                                         | refines/inherits | covers |
| ---- | ------------------------------------------------------------------------ | --------------------------------------------- | ---------------- | ------ |
| AC-1 | `exportRecords` writes one CSV row per record, with a header row.        | test:tests/export.test.ts::one row per record | —                | R-1    |
| AC-2 | `acme export` includes archived records in the file.                     | test:tests/export.test.ts::cli archived       | —                | R-2    |
| AC-3 | A failed upload makes `acme export` exit with code 3 and writes no file. | test:tests/export.test.ts::failed upload      | —                | R-3    |

## Open decisions

| id  | question                                                       | options       | default | status                          |
| --- | -------------------------------------------------------------- | ------------- | ------- | ------------------------------- |
| D-1 | Does `acme export` include archived records in the file (R-2)? | include; skip | include | resolved · include · 2026-12-01 |
