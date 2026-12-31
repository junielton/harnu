/**
 * Remove, from the index (spec docs/specs/2026-12-30-artifacts, S-4): the artifact's store directory goes to the
 * system trash, so it can be taken back. The source file and a walk are never touched.
 */
import { createArtifactStore } from './store'

export interface RemoveDeps {
  /** `shell.trashItem`: rejects where there is no trash. */
  trash: (dir: string) => Promise<void>
}

export function removeArtifact(
  args: { id: string; folder: string },
  deps: RemoveDeps
): Promise<{ ok: true } | { ok: false; error: 'NOT_FOUND' | 'TRASH_UNAVAILABLE' }> {
  return createArtifactStore(args.folder).remove(args.id, deps.trash)
}
