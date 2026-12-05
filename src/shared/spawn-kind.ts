/**
 * What a PTY is started as. `'shell'` runs the user's shell (or a program, T581); the three
 * `'claude-*'` kinds run the resolved `claude` CLI fresh (`claude-new`), on an existing session
 * (`claude-resume`, `claude --resume <uuid>`) or as a fork of one (`claude-fork`,
 * `claude --resume <uuid> --fork-session`).
 *
 * Declared once here and imported by main (`PtyKind` in `pty.ts`, `FleetKind` in
 * `fleet-policy.ts`, `shouldArmAtSpawn`), preload (the `pty:create` wire type) and the renderer
 * (`SpawnKind` in `spawn-spec.ts`, `HelperPtyKind` in `pane-registry.ts`). Type-only, so it costs
 * nothing at runtime and keeps every importer a leaf (T545 B3).
 */
export type SpawnKind = 'shell' | 'claude-new' | 'claude-resume' | 'claude-fork'
