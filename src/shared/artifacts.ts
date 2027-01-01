/**
 * The record of one artifact (spec "Record shape"), as `<main checkout>/.harnu/artifacts/` holds it and
 * as the listing hands it out. Nothing here names a CLI or assumes the shape of its session ids.
 */
import type { ArtifactKind } from './artifact-rule'

export type { ArtifactKind }

/** The verb that recorded it. */
export type ArtifactVia =
  'open_file' | 'draw_canvas' | 'browser_open' | 'walk_open' | 'save_artifact'

export interface ArtifactRecord {
  id: string
  kind: ArtifactKind
  title: string
  via: ArtifactVia
  /** `path` is relative to `worktree`: the checkout that holds the file, else the file's directory. */
  source: { worktree: string; path: string } | null
  /** Relative to the store directory; `null` for a walk and for a file over the size cap. */
  snapshot: string | null
  walk?: { walkId: string }
  /** Where the call was made. */
  worktree: { path: string; branch: string }
  sessionId: string | null
  sessionName: string | null
  createdAt: string
  updatedAt: string
  rev: number
  seenAt: string | null
  bytes: number
  sourceMtime: string | null
  /** A page whose files did not all fit: the snapshot is the entry file alone. */
  partial: boolean
  /** The title was set by hand: recording again leaves it alone. */
  titleSet?: boolean
}

export interface ArtifactListItem extends ArtifactRecord {
  worktree: ArtifactRecord['worktree'] & { removed: boolean }
  /** Walks only, read from the walks store when the list is built. */
  progress?: { done: number; total: number }
}

export interface ArtifactList {
  artifacts: ArtifactListItem[]
  counts: { session: number; project: number }
}

export interface ArtifactChange {
  id: string
  reason: 'recorded' | 'seen' | 'removed' | 'rekeyed'
  record: ArtifactRecord | null
}

/** A tab asking which record it shows: its file, or the walk it walks. */
export interface ArtifactMatchAsk {
  tabId: string
  artifactId?: string
  file?: string
  walkId?: string
}

export const ARTIFACT_ID_RE = /^art-[0-9a-f]{8}$/

/** What asking the index to reopen an artifact answers (S-4). */
export type OpenArtifactResult =
  /** A pane shows it, in `folder`. */
  | { ok: true; folder: string; paneId: string }
  /** A walk: the renderer opens it by the rule of the Walks list. */
  | {
      ok: true
      folder: string
      walk: { walkId: string; ownerSessionId: string | null; artifactId: string }
    }
  | { ok: false; error: string }
