# Architecture

## The core idea: one command layer, two callers

The hardest requirement of this project is "everything controllable by AI."
The naive approach — building UI features, then separately building AI
integrations for each — leads to duplicated logic and drift. We avoid that with
a single **command layer**. AI control is delivered through the `llull` CLI, not a
bespoke in-app integration (llull is local only, decision LC1: there is no MCP server).

A _command_ is a pure function:

```ts
(document, params, context) => { document, summary, affected, data? }
```

It takes the current document and parameters, and returns a _new_ document plus
metadata. It never mutates its input and never touches React, the DOM, or the
network. Everything it needs from the outside world — the geometry kernel, the id
source, the registry for commands that run other commands — arrives in an injected
`ExecutionContext`.

Each command is declared once with `defineCommand`, from a single zod schema. That one
schema gives the TypeScript type of the parameters, the JSON Schema agents read (`llull describe`),
and the runtime validation `execute` applies before the command runs (invalid params are
rejected with a summary naming the offending field, and the document is left unchanged).

Two callers invoke the same commands:

1. **React UI** — a button or gizmo gathers params and calls `dispatch(...)`, which runs
   the command on the server's live document (or locally when offline).
2. **`llull` CLI** — tool schemas generated from the command registry are listed, searched and
   described by the CLI, and `llull exec` / `llull run` call the same `execute(...)`: in-process on a
   document file, or on the open desktop app's live document (`--app`). Claude Code and scripts drive
   llull this way.

Because both converge on the registry, **any operation a human can do, an agent
can do, for free.** Add a command once; both surfaces gain it.

## Packages and their rules

The repository is an npm-workspaces monorepo:

```
packages/core            model, command layer, execution context, persistence,
                         geometry kernel interface, plugin host, code generators, pure helpers
packages/protocol        host protocol: live sync, REST bodies, CLI tool definitions (exchange / FE /
                         library), toolsets, tool search, result shaping
packages/domain-aec      building (AEC/BIM), industrial steel, civil, piping and scan plugins
packages/domain-cae      analysis: FEA set-up and results, thermal, dynamics, topology optimisation, explicit
packages/domain-aero     aerodynamics, sheet metal, composites, fasteners, fluids, flow (CFD)
packages/domain-dynamics rigid bodies, joints, motors, motion simulation
packages/domain-implicit implicit fields and lattices
packages/design-lang     `.lld` text designs          packages/plm   revisions, change control, signatures
packages/kernel-manifold Manifold mesh kernel         packages/physics-*   rigid-body engines
src/app                  composition root: installs the default plugins
src/ui                   React UI, itself layered: docs/UI.md, "Where UI code goes"
server/                  Express local backend (live document, exchange, exports) + the `llull` CLI
desktop/                 Electron shell               solver/   native engines (Rust, OCCT facade)
```

**Dependency direction is one-way:** the UI and the server depend on the composition
root, which depends on the plugins, kernels and the protocol package, which all depend on the core.
The core depends on nothing else in the repository. This is what keeps the brain testable
in isolation, reusable by the headless backend and CLI, and open to new domains without edits.

## Inside the core

The core is layered too, bottom to top:

```
lib/        tiny pure helpers (vectors, polygons, ids, hashing) — depend only on model/vectors
model/      the document and entity types (incl. MeshData, ShapeRecipe), vectors, units —
            data only; imports nothing outside model/ and lib/
geometry/   kernel interface, shape recipes, and pure geometry shared by commands, kernels,
            plugins and the viewport: tessellation, triangles, bounds, instance expansion
commands/   the command layer (below)            plugins/  plugin contract and host
codegen/    CadQuery / build123d / OpenSCAD / FreeCAD emitters
```

`commands/` separates the **engine** from the **features**. The engine sits at its root:

| File              | Role                                                                  |
| ----------------- | --------------------------------------------------------------------- |
| `types.ts`        | contracts: `CommandDefinition`, `CommandResult`, `ExecutionContext`   |
| `schema.ts`       | `defineCommand` (one zod schema per command) and `commandCatalog`     |
| `context.ts`      | the active execution context (kernel, ids, registry, replay cache)    |
| `commandTable.ts` | registered commands by name, `toToolSchemas`; imports no command      |
| `execute.ts`      | the single choke point: validation, kernel check, feature-step append |
| `guard.ts`        | the safety wrapper every registered command runs inside               |
| `registry.ts`     | composition: registers every feature catalog and every plugin         |

Every feature lives in its own folder with a `catalog.ts` that lists its commands:
`solids`, `draw2d`, `modify2d`, `edit`, `brep` (kernel operations), `inspect` (read-only
queries and measurements), `render`, `exchange` (import/export), `persistence`, `history`,
`parametric`, `project` (`build_project`, templates), `assembly`, `motion`, `document`
(units, layers, materials, camera), plus `entity` (shared construction helpers). Adding a
command means editing one feature folder; `registry.ts` changes only when a folder is added.
Because the lookup table imports no command, a command that runs other commands
(`build_project`, history replay, recipes) never creates an import cycle.

Plugins follow the same shape: `packages/domain-aec` splits into `building/` (elements,
geometry, evaluate, drawings, exchange, quantities), `industrial/` (one folder per
discipline: frames, purlins, foundations, piping, …) and `civil/` (alignment, road, drainage,
surface, …), each with its plugin entry at its root. A `CadPlugin` is `{ name, toolset, commands, guards?, document?, entityProperties?, onInstall?, retiredCommands? }`;
`onInstall` is a generic hook the host calls once, after the plugin was accepted, so a plugin can register with an extension point of another plugin
(for example the piping plugin's clash source) at install time rather than at import.

## Architecture as code

The dependency laws are executable. `npm run arch` (part of `npm run check`) runs
[dependency-cruiser](https://github.com/sverweij/dependency-cruiser) with the rules in
`.dependency-cruiser.cjs`:

- no import cycles anywhere, type-only imports included;
- `packages/core` imports no other package; no package imports the app or the server;
- packages are headless: no React, three.js or UI state;
- plugins and kernels see only core's public API — `model`, `lib`, `geometry`, the plugin
  contract and the command-authoring API (`schema`, `types`, `noop`, `derivation`,
  `registry`); composing another command goes through `execute`;
- the protocol package never depends on a plugin or a concrete kernel; `lib` is a leaf; `model` imports only
  itself and `lib`; `geometry` never reaches up into commands;
- the UI renderer and the server never import each other;
- inside the UI, shared view logic and state never import what draws them, and a viewport never imports a panel.

A contract test (`tests/unit/contract/catalogs.test.ts`) checks that every exported command
definition is registered, so a command missing from its catalog fails the build. CI
(`.github/workflows/check.yml`) runs the full gate, coverage and the server suite on every push
to `main` (and on manual dispatch); a Claude Code hook additionally gives agents immediate feedback while they edit.
See `docs/decisions/AR1-modular-command-layer.md` for the reasoning and `AR2-architecture-review.md` for the last review.

## Plugins

A domain such as building or industrial design extends the core through a plugin: a
name, the toolset its commands belong to (CLI listings, UI palette), the commands themselves, optional
_derivation guards_, and an optional document extension. The composition root installs
the default plugins at start-up in the UI renderer, the server, the CLI and the test setup. The
registry is the core commands plus every installed plugin's commands.

Derivation guards protect generated geometry: the building plugin regenerates walls,
slabs and frames from its constructive model, so editing those generated entities
directly is rejected — the agent or user edits the source element instead. The document
extension validates the plugin's data when a file is loaded and re-derives the omitted
geometry.

## The document is a recipe

Every mutating command run through `execute` is recorded as a step in the document's
feature history. Ids are scoped to the step that created them (`box-7.1` is the first
id minted by step 7), so replaying the history produces the same ids — references
between steps never need rewriting. On top of that:

- **Parameters** are document data; step parameters may be expressions (`=width * 2`).
  Changing a parameter regenerates only the steps that read it.
- **Replay cache.** Replay reuses the cached result of an unchanged history prefix, so
  editing step _k_ re-runs only steps _k_…_n_.
- **History editing** (edit params, reorder, suppress, insert, delete) re-evaluates the
  model, as feature-based CAD tools do.
- **Constructive vs evaluated.** The definition (history, parameters, constraints,
  domain models) is the source of truth; `entities` and `order` are the evaluated cache.
  Saved files (llull-document version 3) omit plugin-derived geometry and re-derive it on
  load. Versions 1 and 2 are still read. Kernel results (`mesh` entities with a `brep` recipe) are
  derived too, opt-in: `set_mesh_storage recipe` makes a save omit their triangles (envelope version 4,
  `derivedMeshes`) and the loader rebuilds them from the recipe with the kernel it is given
  (`KRN_DERIVED_MESH_NO_KERNEL` / `KRN_DERIVED_MESH_UNBUILT` when it cannot). Listed entities are validated before any
  kernel sees them (`KRN_DERIVED_MESH_INVALID`); rebuilt triangles must hash to the saved ones, so content hashes and
  released revisions stay stable (`KRN_DERIVED_MESH_DRIFT`, `load_document acceptMeshDrift` to take them anyway). Recipes
  with an imported exact leaf (`{ op: 'brep' }`) keep their triangles, and recovery slots, autosave, crash reports and
  vault objects always store full meshes (`keepKernelMeshes`). Default `full` keeps the stored triangles, which also
  serve as the fallback when a kernel cannot rebuild a tree.

## Geometry kernel

three.js renders meshes; it is not a CAD kernel. Booleans, fillets, chamfers and shells go
through a `GeometryKernel` interface with two implementations: the native `llull-kernel` sidecar (exact OpenCascade 7.9 B-rep, the
default of the backend, the CLI and the desktop app; `solver/crates/llull-kernel-occt`, reached through `server/src/kernel/nativeKernel.ts`) and
Manifold (small, mesh only: the renderer's in-process kernel, tests, and the fallback when the sidecar binary is missing). The
opencascade.js WASM kernel was retired (LC1 step 5). Commands receive the kernel through their execution context.

The kernel boundary is a shape, not a mesh. A command describes what it wants as a
`ShapeRecipe` — a serializable construction tree (primitive leaves, then boolean, fillet,
chamfer, shell, placement and scale nodes, plus `feature` nodes — holes and pockets cut into a face, lowered to one compound boolean tool by `geometry/featureLowering`) — and the kernel evaluates it to an opaque,
kernel-owned `ShapeHandle` (a TopoDS_Shape inside the sidecar). The kernel caches its native
shapes by the recipe's content hash, so an unchanged prefix of the feature tree is never
rebuilt; a handle carries its recipe, so a shape evicted from the cache, or lost with a
restarted worker, is simply rebuilt. Meshes only come out of the kernel, for display and mesh
exports. Each boolean/fillet result is stored as a `mesh` entity whose `brep` field is its
recipe: the next operation on it resumes the exact tree (a fillet on a boolean result rounds
a true edge), `inspect_topology` lists its real faces and edges, and `export_step_ap242`
writes it as an exact STEP solid. When a kernel cannot rebuild a stored tree (a fillet
document opened under Manifold) the stored triangles are used instead. See
`docs/decisions/KI5-shape-kernel-boundary.md`.

Commands that need a kernel declare it; while none is loaded they refuse with an explicit
message instead of silently doing nothing.

The local backend and the CLI pick the kernel with `LLULL_KERNEL` (`server/src/kernel/geometryKernel.ts`: the native sidecar unless `manifold`), so a command
produces the same result whichever of them ran it. The desktop renderer installs Manifold in-process
(`src/main.tsx`) for the commands it runs itself (offline mode, read-only queries, live replay); when the backend
runs another kernel, a replay hash mismatch falls back to a snapshot fetch (`docs/decisions/LC1-local-only.md`).

## State management and sync

The UI keeps the document in a single Zustand store (`src/ui/store`). `dispatch(name, params)`:

- **online** — sends the command to the server, which runs it on the shared live
  document; the result comes back over the `/live` stream;
- **backend unreachable** (not started yet, restarting) — runs `execute` in the renderer and keeps an
  undo snapshot; nothing is queued, and the backend's snapshot replaces the local document when it
  connects (the status bar says so; the autosave copy keeps the local work recoverable).

The live stream carries the **command log**, not document diffs: each event is
`{ seq, name, params, stateHash }`. Clients re-run the command with the same `execute`
and compare the resulting state hash; a missed event or a mismatch triggers a full
snapshot fetch (`GET /live/snapshot`). Deterministic ids and the shared kernel choice are
what make this replay exact. The desktop window and every `llull --app` call therefore edit one
document.

Events also carry `source` (`cli` | `rest`) and the sender's `commandId`. The UI
uses them only for presentation: it diffs each new document against the previous one
(`src/ui/viewModel/planLiveFx.ts`) and animates the change — new entities grow with a
ripple, remotely moved ones travel from their old pose, reshaped / removed ones leave a fading
hologram, and a badge plus an activity feed say who did it (`CLI · add_box`). Its own commands
(recognised by `commandId`) get only a subtle glow. Because the plan comes from the entity diff,
every command — present or future — is animated with no per-tool code.

## The local backend

llull is CLI + local only (`docs/decisions/LC1-local-only.md`): there is no browser or cloud
deployment. The React UI is rendered by the Electron desktop app (`desktop/`), which starts one
local backend (`server/`) on loopback and loads the UI from it. The backend:

- **Shared live document:** the local backend holds the document that the desktop window and
  `llull --app` edit together, with autosave. It binds loopback only and is guarded by the desktop
  app's per-launch token (decision LC1: one local backend per machine, no cloud host).
- **Native and Python I/O:** STEP / DWG / CadQuery exchange, FE solvers and native compute run
  behind ports implemented in `server/`.

The CLI without `--app` runs `execute` in-process on a document file. Nothing needs the network.

### Local backend layout

`server/src` is grouped by concern: `http/` (app, route table, security, lifecycle) is the outer ring; `live/`, `exchange/`, the domain folders
(`native/`, `fea/`, `cfd/`, ...) and `cli/` sit inside it; `kernel/`, `persistence/`, `process/` and `shared/` are the bottom. The table is in
`server/README.md` (Source layout), the laws in `.dependency-cruiser.cjs` (`server-*`). Older specs name files by their former flat path
(`server/src/liveDocument.ts` is now `server/src/live/liveDocument.ts`); the file names did not change.

`index.ts` only builds the app (`http/app.ts` `buildApp()`, which starts nothing) and starts it (`http/lifecycle.ts`). `GET /capabilities` tells a
client which engines the machine has before a run. A caller that goes away cancels its host tool: the engine it started is killed and nothing is
recorded; `fea_stop` / `cfd_stop` do the same on request. At most `LLULL_FEA_MAX_RUNS` (2) FE runs go at a time; a further one waits its turn.

## Data flow of an AI edit (via the CLI)

```
Agent (Claude Code) is told to "make a 3-story tower"
        │
        ▼
Agent finds tools: llull search box · llull describe add_box
        │
        ▼
Agent runs: llull run tower.json --app   (one build_project plan; or llull exec add_box … ×3)
        │  (POST /command to the desktop app's local backend)
        ▼
For each call: execute("add_box", params) on the shared live document
        │  (params validated, step recorded, ids step-scoped)
        ▼
Server broadcasts { seq, name, params, stateHash } on /live
        │
        ▼
Desktop UI re-runs the command, checks the hash → React-Three-Fiber re-renders
```

The agent edits the same document the UI does because it is calling the same
`execute` the buttons call — there is no separate "AI mode."

## Testing strategy

- **Unit tests** target the command layer, the core geometry and the domain plugins heavily
  (90 % statements / 85 % branches / 90 % functions / 90 % lines). These are pure functions,
  so they're fast and exhaustive.
- **Contract tests** pin the cross-cutting guarantees: schema derivation, a snapshot of
  every tool schema agents see, the execution context, plugins, persistence, live sync.
- **Golden corpus** (`tests/golden`) runs representative `build_project` plans — 2D,
  booleans, parametric, assemblies, a building, an industrial portal — and compares the
  resulting documents (ids normalized) with stored snapshots, plus checks that replaying
  the history reproduces them. Any behaviour change shows up here.
- **Integration tests** exercise `store.dispatch` end-to-end (command → store → undo,
  sync, local fallback).
- **Component tests** (Testing Library) cover panels and param-gathering, not
  geometry math. **E2E tests** (Playwright `_electron`) drive the built desktop app with its backend.

Files are kept small (at most 500 lines of code each, enforced by oxlint) so that a
change touches, and an agent reads, only what it needs.
