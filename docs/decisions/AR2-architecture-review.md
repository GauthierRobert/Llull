# AR2: architecture review of the UI and the backend (2026-12)

Status: accepted. Reviews the whole repository against `.claude/rules/architecture.md`; follows `AR1-modular-command-layer.md` and
`UX4-workspaces-and-guided-studies.md`. Each finding says what was wrong, what was done and what enforces it.

## What was reviewed

| Part                         | Files | Lines | Verdict                                                                        |
| ---------------------------- | ----- | ----- | ------------------------------------------------------------------------------ |
| `packages/core`              | 1 684 | 218 k | Sound. Layers enforced, pure commands, one choke point. Not changed            |
| Domain plugins, protocol     | 3 050 | 380 k | Sound. Seen by the hosts only through their `index.ts`. Not restructured       |
| `src/ui`                     | 955   | 80 k  | **Weakest part**: no internal layers. Reworked (findings 1 to 5)               |
| `server/src`                 | 218   | 28 k  | Right idea (thin host), flat layout, runs nobody could stop. Reworked (6 to 9) |
| `desktop/src`                | 18    | 2 k   | Sound. Not changed                                                             |
| `solver/` (Rust, C++ facade) | 509   | 126 k | Sound. One slow path rewritten (10)                                            |

The two ideas the product stands on, one command layer for the UI and the CLI, and domains as plugins, hold everywhere: no component or route
builds an entity, and no core file imports a plugin. The problems were in the two hosts around that core.

## Findings

1. **A panel was declared in five places** (label, icon, count, visibility, component) and they drifted. Now one registry
   (`viewModel/workspacePanels.ts`, `workspaces/panelRegistry.ts`, `panelComponents.tsx`) read by the rail, the palette and the study list.
2. **Four arrow implementations** (move gizmo, cage, feature handles, load glyphs) looked and behaved differently. Now one kit,
   `viewport/3d/arrows/`.
3. **Analyses had no entry point**: a study meant five generated forms with ids and coordinates. Now guided studies that gather input by clicking
   and send the same commands the CLI has. No analysis logic moved into the UI.
4. **The UI had no layers.** The store imported the viewport 13 times, the viewport imported panels 30 times and studies twice, so neither could be
   rebuilt alone. Now: `viewModel` (pure) → `store` → `services` / `hooks` / `kit` → `viewport` → `panels` / `studies` / `components`. 49 files moved, no
   behaviour changed. Enforced by `ui-view-model-is-a-leaf`, `ui-foundations-stay-below`, `ui-views-and-panels-meet-in-the-store`.
5. **Switching 2D / 3D rebuilt the scene.** Both views are kept once visited; heavy meshes are built in a worker; the clipping range follows what is
   drawn, point clouds included.
6. **The backend was mostly one flat folder** (71 entries side by side). Now grouped by concern, HTTP as the outer ring, one route table; five `server-*` laws.
7. **An engine outlived its request.** Closing the window or pressing Stop now ends the program and records nothing (`process/requestSignal.ts`,
   `fea_stop`, `cfd_stop`).
8. **Runs competed for the machine.** At most `LLULL_FEA_MAX_RUNS` (2) finite-element runs go at once, the next waits (`process/runSlots.ts`). The flow
   solver's cell count is estimated the way the solver builds its grid, so an impossible run is refused before it starts.
9. **Clients guessed what the machine has.** `GET /capabilities` says which engines are present; the UI explains a missing one instead of failing.
   Engine versions are asked once at start, off the event loop (`host/warmEngineVersions.ts`).
10. **A face move cost a boolean.** The topology does not change when square neighbours slide, so it is edited directly
    (`face_slide.cxx`): about 480 to 160 ms on 200 faces.

## Kept on purpose

- **Commands are synchronous.** A command that needs a native job (ray batches, raster, field engine) blocks the backend while it runs. Making `execute`
  asynchronous would break replay, undo and the live command log for the sake of one user on one machine. Long jobs (finite elements, flow, exchange)
  already run beside the command layer as cancellable host tools; a job that grows past a second belongs there.
- **Kernel start-up failure** still runs one blocking probe to say why. It happens once, and nothing works before it.
- **`components/` may import panels**: it is the window's frame and composes them.
- **Two kernels** (native exact, Manifold in the renderer): the renderer needs an in-process kernel for its replay (KI7).

## Next, when the need shows

- Split `packages/domain-aec` (202 k lines, 1 666 files: building, industrial, civil, piping, scan) into one package per domain, once two of them have to change
  apart. The plugin boundaries inside it are already there.
