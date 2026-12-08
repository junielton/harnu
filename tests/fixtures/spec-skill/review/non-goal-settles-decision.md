---
status: draft
tier: large
---

# Acme record export

## Problem

Records can only be read one at a time. The request, atomized:

- R-1 Export every record of a workspace to a CSV file.
- R-2 Archived records are handled as the operator decides.
- R-3 A failed write of the CSV file is reported.

Two entry points start an export: the `acme export <workspace> <file>` command and the
`POST /api/export` endpoint (body `{"workspace": "<id>", "file": "<path>"}`). Both call
`exportRecords` in `src/export/run.ts`, which writes the records of the workspace to the file: the
CSV header line is `id,title,created_at,archived`, then one row per record in that column order.
When the file cannot be written, `acme export` exits with code 3 and the endpoint answers status
500 with the body `{"error": "write failed"}`.

## Goals

- G-1 An operator gets a workspace's records as one CSV file, from the command or the endpoint.

**Non-goals:**

- NG-1 `acme export` does not retry a failed write (R-3).
- NG-2 `POST /api/export` leaves archived records out of the file, per D-1 (R-2).

## Slices

### S-1 · Export to CSV

- depends-on: —
- substrate: worktree
- files-may-touch: `src/export/run.ts`, `src/export/cli.ts`, `src/export/http.ts`, `tests/export.test.ts`
- produces: record-export
- consumes: existing:record-store
- acs: AC-1, AC-2, AC-3, AC-4, AC-5

## Acceptance criteria

| id   | statement                                                                            | proof                                         | refines/inherits | covers |
| ---- | ------------------------------------------------------------------------------------ | --------------------------------------------- | ---------------- | ------ |
| AC-1 | `exportRecords` writes the header line, then one row per record.                     | test:tests/export.test.ts::one row per record | —                | R-1    |
| AC-2 | `acme export` includes archived records in the file.                                 | test:tests/export.test.ts::cli archived       | —                | R-2    |
| AC-3 | A failed write makes `acme export` exit with code 3.                                 | test:tests/export.test.ts::cli failed write   | —                | R-3    |
| AC-4 | A failed write makes `POST /api/export` answer 500 with `{"error": "write failed"}`. | test:tests/export.test.ts::http failed write  | —                | R-3    |
| AC-5 | `POST /api/export` writes no row for an archived record.                             | test:tests/export.test.ts::http archived      | —                | R-2    |

## Open decisions

| id  | question                                                       | options       | default | status                          |
| --- | -------------------------------------------------------------- | ------------- | ------- | ------------------------------- |
| D-1 | Does `acme export` include archived records in the file (R-2)? | include; skip | include | resolved · include · 2026-12-01 |
