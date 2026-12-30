# Public set

The invented set both memory tools are measured on. The format is in [`../README.md`](../README.md).
The set was frozen on 2026-12-30: a change to it is a new folder, so that results stay comparable.

## Reading the results

- **The plain half is easy on purpose.** A plain question uses the words of its answer. It is the
  floor both tools must keep; the reworded and cross-language halves are where a difference shows.
- **The filler shares words, not topics.** `scripts/memory-bench-filler.mjs` chains the words of this
  set, so its pages compete for the same words but are about nothing. It rarely pushes the right page
  out for a plain question.

## Phrasings

`phrasings.jsonl` is made once with `node scripts/memory-bench-phrasings.mjs <this folder>` and
committed. The script asks again when a question's text is not the one it had in the commit that
wrote its line. Outside a git repository it cannot tell: delete the line, or pass `--force`.
