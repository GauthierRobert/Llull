---
paths:
  - 'packages/protocol/**'
  - 'server/**'
  - 'src/ui/store/**'
  - 'src/app/**'
---

# RULE: sync (live document + local backend + CLI detail, L6 as built)

- Live sync = the command log (`@protocol/liveSync`): `/live` SSE broadcasts `command`
  `{ seq, name, params, stateHash, source?, commandId?, snapshotOnly? }` and `snapshot` `{ seq, stateHash, document }` events. Both also carry the
  backend's `canUndo` / `canRedo` (optional on the wire; the store adopts them, so Undo / Redo follow CLI commands and File > Open). Clients
  re-run each command with `execute` and check `stateHash`; a seq gap, hash mismatch or `snapshotOnly` event ⇒
  `GET /live/snapshot`. No document-diff channel, no UI bridge.
- Host-only ports: the renderer's `applyLiveCommand` runs `execute` with its in-process Manifold kernel and WITHOUT `meshAssets` (the content-addressed
  mesh store, native mesh engine and OCCT kernel sidecar live in the backend process). The backend sets `snapshotOnly: true` on a `command` event the
  renderer cannot reproduce, from the registry annotations only (`@protocol/liveSnapshotOnly`): `requiresKernel` / `kernelOptional` while its kernel is
  not Manifold, `readsMeshTriangles` when the params reach an asset-backed mesh, and the same for any step of a plan; the client then fetches the
  snapshot without re-running (absent flag = re-run, so old servers / clients keep working). An unannotated command that needs a host port
  (`attach_mesh_asset`, `import_mesh_file fileKey`, `import_texture fileKey`) or a history regeneration through kernel steps is not flagged: the re-run
  is refused or differs, the `stateHash` mismatches and the client resyncs. Correctness never depends on the renderer re-running a command
  (tests: `liveSync.test.ts`, `liveSnapshotOnly.test.ts`). Asset-backed entities keep their display level of detail in the document, so the snapshot
  renders without the store.
- While the backend is unreachable the UI runs `execute` locally (undo snapshots, no outbox, no replay); the next
  snapshot replaces the local document (LC1 step 6). `POST /command` is idempotent per `commandId`; events carry
  a server `epoch` so `(epoch, seq)` orders resyncs across restarts. `source` is `rest` | `cli`.
- Agents use the `llull` CLI (no MCP server): `--doc` runs `execute` in-process on a file, `--app` / `--server` send
  `POST /command` / `POST /exchange` to the local backend. Toolsets (`@protocol/toolsets`) are a listing view
  (`llull list <toolset>`, UI palette); every tool stays callable. Tool schemas come only from the registry (`paramsSchema` / `toToolSchemas()`).
- The backend is local-only (LC1): loopback bind, the desktop app's per-launch bearer token, no users / licence / admin.
- No business logic in `server/`; it forwards to the registry. Verify server changes with
  `npm --prefix server run typecheck && npm --prefix server test`.
