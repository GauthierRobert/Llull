# PHY-17 TOP-U: unstructured SIMP on the 05 tetrahedral mesh — specification

Gap id **TOP-U** · status: specification · written 2026-11-30 · parent: [`TECHNICAL_SPEC.md`](TECHNICAL_SPEC.md) (closes §11.5 for V1,
lifts the "own spec first" item of §15.7) · validation: §8 below, rows to be added to [`validation/README.md`](validation/README.md)

## 1. Why, and what stays

The voxel path (§2–§15 of the parent spec) is deterministic, matrix-free and fast, but its boundary is a staircase: a curved
design domain loses or gains up to half a voxel everywhere, loads and supports are moved to the nearest voxel node, and a thin
feature needs a voxel size that multiplies the whole grid. An unstructured study optimises the element densities of the
**05 tetrahedral mesh** of the design domain instead: the boundary is the mesher's, loads and supports are the 05 node / face
sets (no transfer), and local refinement costs only where it is asked for.

Kept unchanged: the study commands and their slice (`AnalysisCase.topology`), the trust model (artifact store + validated
`record_topology_result`), the objective / settings / constraint contracts (§3, §15.2, §15.8), SIMP interpolation, OC and MMA
(§5.2, §15.1), projection (§15.4), the checkpoint / resume contract (§15.6), the derived-geometry guard and the release hook.
The voxel path stays the default and the oracle.

## 2. Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **Mesh source = an existing 05 `FeMeshArtifact`** (any mesher: Netgen `llull-mesh`, or the native `field_to_tets` stuffing of 14 FLL, or an import). The study names it by hash; the solve never meshes. Element types C3D4 and C3D10 only; 2D (CPS\*) and shells refused (`TOP_MESH_UNSUPPORTED`): the 2D voxel path covers plates.                                                                                                                                                                                                                                     |
| D2  | **One design variable per element** (element-wise constant density). Nodal design variables are V2.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| D3  | **Native, in `llull-topopt`** as job op `topopt` with `discretization: "mesh"` (new modules `unstructured/{ke,operator,filter,job}.rs`); reuses `oc.rs`, `mma.rs`, `projection.rs`, `simp.rs` (the loop is generic over a `Discretization` trait: element count, volumes, `solve(xPhys) → (u, c, dc)`, filter). No new crate.                                                                                                                                                                                                                                            |
| D4  | **Matrix-free element-by-element operator with cached element matrices**: unit-E element stiffness `k0_e` computed once (C3D4 closed form, C3D10 4-point Gauss, both f64), stored packed-symmetric in f64 (C3D4 78 values, C3D10 465; f32 rounding moved a slender cantilever's compliance by 1 %, see §11); SIMP scale `E(xPhys_e)` applied per element in the mat-vec. Element order = mesh order; node colouring for the scatter is not used: the CPU twin scatters per thread into private buffers summed in fixed order (deterministic).                            |
| D5  | **Solver**: PCG, relative residual 1e-10 (same as TR-TOP-04), Jacobi preconditioner in U1; smoothed-aggregation AMG preconditioner in U3 (geometric multigrid does not apply). Warm start from the previous iteration's displacement (the voxel path's rule).                                                                                                                                                                                                                                                                                                            |
| D6  | **Density filter on centroids**: cone weights `w_ij = max(0, r −                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | c_i − c_j | )`, volume weighted `x̃_i = Σ w_ij v_j x_j / Σ w_ij v_j`(Bourdin / Bruns–Tortorelli form for non-uniform elements); neighbour lists from a uniform hash grid of cell size r, built once, sorted by element index (deterministic sums). Sensitivity filter: the same weights with the Sigmund 2001 form divided by`max(1e-3, x_i)`. Radius in document length units; default = 1.5 × the median element edge (named, `defaulted: true`). |
| D7  | **Volume is volume-weighted**: `V(x) = Σ v_e xPhys_e / Σ v_e` over the active design elements; OC bisection and MMA rows use it. A keep-in element is fixed at 1, a keep-out at `xmin` and both leave the design vector (they still count in `V`, as on the voxel path).                                                                                                                                                                                                                                                                                                 |
| D8  | **Regions on elements**: an element is keep-in / keep-out when its centroid is inside the region (box, entity via the kernel tessellation ray-parity test of TR-TOP-02, target = elements with a face in the 05 face set plus `depthLayers` element layers, default 1). Loads / supports are the 05 sets as they are (protectLoadSupport marks the elements touching them keep-in, the voxel rule).                                                                                                                                                                      |
| D9  | **Manufacturing in U1**: symmetry and extrusion refused on a mesh study (`TOP_MANUFACTURING_UNSUPPORTED`); `minMemberSize` maps to the filter radius as on the voxel path. Symmetry by mirrored-element pairing (nearest mirrored centroid within 0.25 × the local edge, else refused) and extrusion by column binning were planned for U3 and **built in U5 (§15)**: `TOP_MANUFACTURING_UNSUPPORTED` no longer exists.                                                                                                                                                  |
| D10 | **Derived geometry**: nodal densities = volume-weighted average of the adjacent elements' `xPhys`; **marching tetrahedra** at `threshold` on the corner nodes (C3D10 mid-side nodes ignored), vertex order = (tet index, edge index) so the mesh is deterministic; welded by edge key. `suggest_rebuild` slices the same nodal field on the section plane (marching triangles of the cut), then the existing loop / Douglas–Peucker / width pipeline. `compare_to_topology` voxelises the rebuild and tests element centroids: IoU is **volume-weighted** over elements. |

## 3. Data model (additions; core `model/topology.ts`)

```ts
export type TopologyDiscretization =
  | { readonly kind: 'voxel'; readonly voxel: number } // today's TopologyStudy.voxel moves here on write; old studies read as voxel
  | { readonly kind: 'mesh'; readonly meshHash: string; readonly depthLayers: number };
// TopologyStudy: `discretization?: TopologyDiscretization` (absent = voxel with `voxel`, so v1 studies load unchanged; `voxel` stays required
// for voxel studies and is absent for mesh studies; the persistence check enforces exactly one form)
// TopologyResultSummary.grid gains a variant:
//   | { kind: 'mesh'; meshHash; elements; active; keepIn; keepOut; elementType: 'C3D4' | 'C3D10'; dofs }
// FeTopologyArtifact gains `discretization: 'mesh'`, `meshHash`, `xPhys` / `x` per element in mesh element order (Float32, as today).
```

Input hash: the mesh hash enters the study input hash; a re-meshed analysis makes the result `stale` (`TOP_RESULT_STALE`), and a
study whose mesh hash is no longer the analysis's current mesh reports `TOP_MESH_STALE` in `check_topology` before a solve.

## 4. Commands (changes only)

| Name                                 | Change                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_topology_study`              | `discretization?: { kind: 'voxel', voxel } \| { kind: 'mesh', meshHash?, depthLayers? }`; `voxel` (top level) stays accepted as today. `mesh` without `meshHash` takes the analysis's current mesh; no mesh → `TOP_MESH_MISSING` ("run fea_mesh first"). `designDomain` must be blocks of that mesh (entity ids). Not `requiresKernel` for mesh studies unless an `entity` region is given. |
| `set_topology_settings`              | refused `manufacturing.symmetry` / `extrusion` on a mesh study in U1 (`TOP_MANUFACTURING_UNSUPPORTED`); enforced in the solve since U5 (§15).                                                                                                                                                                                                                                               |
| `topology_solve` ✱                   | builds `job.json` with `discretization: "mesh"`, the element blocks of the design domain + the non-design blocks (fixed solid, D7), node coordinates in the analysis length unit, 05 load / support sets resolved to DOFs.                                                                                                                                                                  |
| `topology_report` / `check_topology` | report the mesh variant of `grid`; new check items below.                                                                                                                                                                                                                                                                                                                                   |

## 5. Native job contract (`llull-compute topopt`, `discretization: "mesh"`)

Inputs beside today's keys: `nodes` (f64 file `nodes.f64`, x y z per node), `elements` (`elements.u32`, 4 or 10 indices per element), `elementType`,
`designMask` (u8 per element: 0 fixed-solid, 1 design, 2 keep-in, 3 keep-out), loads as `{ dof, value }` lists per load case (face pressure and
gravity integrated by the host on the 05 faces / elements with the element shape functions, so the native side only sees nodal forces),
supports as fixed DOF lists. Outputs: today's `result.json` + `x.f32` / `xPhys.f32` per element. Refusals (`report.json` `refusal`): inverted or
zero-volume element (`NATIVE_JOB_INPUT` naming the element), element type not 4 / 10 nodes, DOF count above the cap.

## 6. Error and check codes (additions to §7.1)

| Code                            | Severity | When                                                                                                                     | Remediation                                                                                               |
| ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `TOP_MESH_MISSING`              | error    | mesh study on an analysis without a mesh / hash not in the store                                                         | `fea_mesh`, then create the study                                                                         |
| `TOP_MESH_UNSUPPORTED`          | error    | element types other than C3D4 / C3D10 in the design domain                                                               | mesh the domain with tets or use a voxel study                                                            |
| `TOP_MESH_STALE`                | error    | the study's mesh is not the analysis's current mesh                                                                      | `set_topology_settings` → re-create on the new mesh                                                       |
| `TOP_MESH_TOO_LARGE`            | error    | DOFs above the mesh cap (§7)                                                                                             | coarser mesh, voxel study                                                                                 |
| `TOP_MANUFACTURING_UNSUPPORTED` | removed  | was: symmetry / extrusion on a mesh study (U1); lifted in U5 (§15)                                                       | -                                                                                                         |
| `TOP_SYMMETRY_UNPAIRED`         | error    | a design element has no mirrored partner within 0.25 of its local edge, or its partner is not a design element (U5, §15) | voxel study (meshes are generally not symmetric), symmetric loads / supports / regions, or drop the plane |
| `TOP_EXTRUSION_COLUMN_MIXED`    | error    | an extrusion column holds both keep-in and keep-out elements (U5, §15)                                                   | uniform regions along the axis, or drop the extrusion                                                     |
| `TOP_MESH_GRADED`               | warning  | max / min element volume > 1000 in the design domain (filter radius spans ≪ 1 element in the fine zone)                  | raise the radius or grade less                                                                            |

## 7. Budgets (provisional until measured, the voxel rule)

Cap on DOFs: 1.5e6 (C3D4) / 1.5e6 (C3D10) on the CPU twin (500 000 as built, §13), named `TOP_MESH_DOF_CAP`, set from the U1 measurement (target: 200 k-DOF C3D10
bracket, 100 iterations under 10 min on 8 threads). Element-matrix cache memory ≤ 1 GB at the cap (C3D10: 465 × 8 B + 30 × 8 B per element). Filter neighbour
lists capped per run at `ceil(1.5 · 4/3 π r³ / median filter-member (design-domain) element volume)` clamped to [64, 1024] (U4; beyond: the radius is reduced locally and `TOP_FILTER_CLIPPED` warns with the count).

## 8. Validation (VC-TOP-U\*)

| Id         | Check                                                                                                                                                                                                                            | Runs without ccx / Netgen                  |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| VC-TOP-U01 | Patch tests: C3D4 and C3D10 element stiffness reproduce a linear displacement field exactly (1e-12) and have six rigid-body zero eigenvalues.                                                                                    | yes (cargo test)                           |
| VC-TOP-U02 | Uniform density (x = 1) cantilever on a structured tet mesh (each hex split into 6 tets): tip deflection converges to Euler–Bernoulli + Timoshenko shear correction as h → 0 (C3D10 within 1 % at 4 elements through the depth). | yes                                        |
| VC-TOP-U03 | Sensitivities: dc/dx and dV/dx against central finite differences on a 50-element mesh (1e-6 relative), both filters.                                                                                                            | yes                                        |
| VC-TOP-U04 | Cross-check with the voxel path: 3D MBB / cantilever on the structured tet mesh of the voxel grid (6 tets per voxel) — final compliance within 5 % and volume-weighted IoU ≥ 0.85 of the thresholded fields.                     | yes                                        |
| VC-TOP-U05 | Mesh independence: same cantilever at two mesh sizes, compliance within 5 %.                                                                                                                                                     | yes (U6)                                   |
| VC-TOP-U06 | Determinism: two runs and 1 / 4 / 8 threads produce bit-identical `xPhys` and compliance; resume from a checkpoint is bit for bit (§15.6).                                                                                       | yes                                        |
| VC-TOP-U07 | Curved domain: a quarter-ring bracket meshed by `field_to_tets`; derived iso-surface is closed (watertight edge test) and lies within one element of the boundary on keep-in faces.                                              | yes                                        |
| VC-TOP-U08 | End to end with a Netgen mesh (fea_mesh → study → solve → record → report → suggest_rebuild).                                                                                                                                    | no: Netgen (server test, skips without it) |

## 9. Delivery

| M   | Content                                                                                                                                                                                                                                                                                                                                                  | Cloud-buildable    |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| U1  | `Discretization` trait in `llull-topopt` (voxel path unchanged bit for bit: MBB 60 × 20 MMA 203.1556703851201 / 138 it), C3D4 / C3D10 `ke`, EbE operator, Jacobi PCG, filter, job op, VC-U01..U04, U05 analysis level, U06                                                                                                                               | yes                |
| U2  | Core model + persistence (§3), command changes (§4), host transport (§5, loads integrated host side), record / report / check codes (§6), derived marching-tet iso-surface, VC-U07; `suggest_rebuild` / `compare_to_topology` on mesh studies                                                                                                            | yes (VC-U08 skips) |
| U3  | SA-AMG preconditioner, VC-U05 optimisation level (as built: plan pair 24×8×2 vs 48×16×4 6.2 % (not met); 24×8×2 vs 36×12×3 at neighbour cap 2000: 4.6 %; open until the filter cap follows the radius; U4: cap follows the radius, 6.2 % still above 5 %, §14), symmetry pairing + extrusion columns, measured cap (§7), VC-U08 on a machine with Netgen | AMG yes; VC-U08 no |

## 10. Open questions

1. Nodal design variables (D2) give smoother boundaries but need a node-to-element projection in the sensitivity chain: V2, after U1 numbers.
2. Whether `fea_mesh` should offer a "design mesh" refinement control (finer in the design domain, coarser in fixed parts): 05 change, not here.

## 11. As built (U1)

Native part only (Rust, `solver/crates/llull-topopt`, 2026-11-30); the TS model, commands, host transport and the iso-surface are U2, AMG is U3.
Measured on a 4-core machine, release build, CPU twin.

**Modules.** `discretization.rs` (traits `FieldFilter`, `Discretization`), `unstructured/{ke,operator,filter,simp,job,result}.rs`. The job op is
`llull-compute topopt` with `"discretization": "mesh"` (contract in the module doc of `unstructured/job.rs`, written to the §5 shape: `nodes.f64`,
`elements.u32`, `elementType`, `designMask`, nodal loads as `{ dof, value }` per load case (+ optional DOF-length `forces` file), fixed DOF list;
outputs `x.f32`, `xPhys.f32`, `design.f64`, `displacements.f64`, `state.json` (+ `mma.f64`), `result.json`).

**Departures from the spec, with the reason**

| Spec                                                            | As built                                                                                                                                                                                                                                                                                                                                                       | Why                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D3: the loop is generic over `Discretization`, voxel included   | The voxel loop `simp::optimise` is untouched (one visibility change: `collapse_backtrack` is `pub(crate)`). `unstructured::simp::optimise` is generic over the `Discretization` trait (implemented by the mesh); the voxel `Filter` meets `FieldFilter` by delegation. `oc`, `mma`, `projection`, `Settings`, `Outcome` and the job reader helpers are shared. | The voxel path is the pinned oracle (goldens, GPU backend, extrusion, gravity, displacement rows); a generic rewrite of a 700-line loop risks the bit-identity requirement for no U1 gain. Pinned by `tests/voxel_goldens.rs`. |
| D4: scatter by per-thread private buffers summed in fixed order | Two-pass gather: each element writes `s_e Ke x_e` into its own slot, each node then sums its incident slots in ascending element order (CSR built once). The slot buffer is `elements × 12 / 30` f64.                                                                                                                                                          | No atomics or per-thread DOF buffers (memory = threads × DOFs), same bit-for-bit result for any thread count by construction.                                                                                                  |
| D7: fixed-solid (mask 0) is "non-design block"                  | Mask 0 elements are pinned at 1, are not in the filter and not in the volume `V`; keep-in (2) and keep-out (3) are pinned at 1 / 0 but in the filter and in `V`.                                                                                                                                                                                               | Spec §5 lists four mask values without saying which count in `V`; this is the voxel rule (inactive = outside, keep-in / keep-out = inside).                                                                                    |
| D6: sensitivity filter "Sigmund form divided by max(1e-3, x_i)" | `dc̃_i = v_i Σ_j A_ij x_j (dc_j / v_j) / max(1e-3, x_i)`: the cone-weighted average is taken on the per-volume sensitivity `dc_j / v_j` and scaled by `v_i`. Identical to the voxel filter on equal volumes (test).                                                                                                                                             | Raw `dc_j` scales with the element volume; averaging it directly mixes volumes on a graded mesh.                                                                                                                               |
| §7: neighbour cap 64 reduces the radius locally                 | A clipped row keeps its 64 nearest and cuts its radius to the distance of the 65th. The filter is stored as a row-normalised sparse matrix with its explicit transpose (adjoint), so clipping keeps the chain rule exact. `TOP_FILTER_CLIPPED` carries the row count.                                                                                          | A per-row radius makes `w_ij ≠ w_ji`; the explicit transpose keeps `Aᵀ` exact.                                                                                                                                                 |
| §5: `solver` / `device`                                         | Always Jacobi PCG on the CPU twin; `device: gpu \| auto` adds a `TOP_GPU_FALLBACK` warning; `extrusion` is refused (`NATIVE_JOB_INPUT` naming `TOP_MANUFACTURING_UNSUPPORTED`).                                                                                                                                                                                | Multigrid / GPU do not apply to a tet mesh (D5); symmetry / extrusion are U3.                                                                                                                                                  |
| §5: the radius is in document units, default 1.5 × median edge  | `settings.filter.radius` absent → 1.5 × the median corner-edge length of the design-domain elements; `result.json` `filter { radius, defaulted, clipped }` and the echoed `settings.filter.radius` carry the resolved value.                                                                                                                                   | `defaulted: true` is what U2 reports to the user.                                                                                                                                                                              |
| Refusals                                                        | inverted / zero-volume element (`element <i> is inverted …`), element or node counts that do not fit, a node index out of range, a mask byte above 3, an element type other than C3D4 / C3D10, a DOF count above the cap (`TOP_MESH_TOO_LARGE`, `TOP_MESH_DOF_CAP` = 500 000 as built (§13), `dofCap` overrides).                                              | As specified; `TOP_MESH_TOO_LARGE` is a native code here, the others `NATIVE_JOB_INPUT`.                                                                                                                                       |

**Element matrices.** Unit-E, f64, packed upper triangle in **f64** (C3D4 78 values, C3D10 465): a departure from D4's f32 cache. Measured on the C3D10
cantilever (L/h = 6, 4 elements through the depth, ν = 0.3) the compliance of an all-f64 reference solve and of the f64-cached operator agree to 1.1e-12;
rounding the same element matrices to f32 changes it by **1.3e-3** (L/h = 6) and by **1.0e-2** (L/h = 10): the rounding breaks the near-null bending modes
of a slender structure. So the cache is f64 (about 3.7 kB per C3D10 element plus 240 B of mat-vec slot; the budget `TOP_MESH_MEMORY_BUDGET` = 1 GiB gives 270 k
C3D10 elements), the PCG tolerance stays 1e-10, and the earlier U02 figures (which carried the f32 error) were re-measured. C3D4 is closed form (`V BᵀDB`),
C3D10 uses the 4-point rule; C3D10 also needs a positive Jacobian at its 10 nodes, and an element repeating a node index is refused.

**Validation (all in `cargo test -p llull-topopt --release`; time = whole test)**

| Id         | Measured                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Verdict                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| VC-TOP-U01 | Linear-field strain energy exact to 1e-12 (both types, distorted straight-sided element); six rigid-body eigenvalues below 1e-12 of the largest, seventh above 1e-3 of it; dense f64 assembly of a 2 × 2 × 2 distorted patch: interior-node residual below 1e-12 of the element forces; through the (f64-cached) operator the interior residual is 6e-18 / 2e-17 against a force scale of 2.4e-3 / 8.0e-4. f32 cache: see the paragraph above (1.3e-3 and 1.0e-2 compliance shift).                                                                                                                                                        | pass                                                                                                                                                                                                                                                                                                                                                                                       |
| VC-TOP-U02 | Cantilever, b = h/2, uniform tip shear traction, clamped root, against EB + Timoshenko (Cowper κ). C3D10 with 4 elements through the depth: ν = 0 **−0.001 %** (L/h 6 and 10), ν = 0.3 **−0.92 %** (L/h 6; the clamped root stiffens the 3D solution slightly beyond beam theory). C3D4 (L/h 6, ν = 0) with 2 / 4 / 8 elements: −44.1 / −17.1 / −5.1 %. (The first U1 numbers, −0.12 / −0.90 / −1.06 %, carried the f32-cache error and were replaced.)                                                                                                                                                                                    | pass at 1 %                                                                                                                                                                                                                                                                                                                                                                                |
| VC-TOP-U03 | Central differences (h = 1e-5, PCG 1e-14), 48-element C3D4 / C3D10 cantilever, varied density: `dc/dxPhys` worst relative error 5.1e-8 / 5.1e-8; density-filter chain `dc/dx` 2.1e-9 / 1.1e-8; `dV/dx` 9.8e-10 / 1.2e-9. The sensitivity filter is a heuristic (not a gradient of anything): its input `dc/dxPhys` is the checked quantity, the filter itself is checked against an independent dense evaluation (1e-12) and against Sigmund's form on equal volumes.                                                                                                                                                                      | pass (1e-6)                                                                                                                                                                                                                                                                                                                                                                                |
| VC-TOP-U04 | Slow tier. MBB half-beam slab 30 × 10 × 1, 6 C3D4 per voxel, sensitivity filter r = 1.5, OC: mesh **215.33** (75 it) against voxel **225.00** (73 it): **−4.30 %**, volume-weighted IoU **0.876**. Same voxel field analysed on the mesh: C3D4 −4.15 %, C3D10 +7.91 %. C3D10 optimisation (measured once, 79 s): +6.5 %, IoU 0.90 (the trilinear brick is the stiffer one on a one-voxel-thick slab, so the 5 % bound is for C3D4).                                                                                                                                                                                                        | pass with C3D4                                                                                                                                                                                                                                                                                                                                                                             |
| VC-TOP-U05 | **Analysis level (slow tier):** a smooth non-uniform density on C3D10, 2 / 4 / 8 elements through the depth: compliance 360.2 / 420.9 / 436.1; the two finest differ by 3.5 %, the difference shrinks 5× per halving (second order). **Optimisation level is not met at affordable sizes (moved to U3 with AMG):** cantilever 24 × 8 × 1 (h = 1) against 36 × 12 × 1 (h = 2/3), C3D10, r = 1.5, sensitivity filter, 40 % volume (measured with the f32 cache, trend not expected to change): 518.2 (grey 0.71) against 411.9 (grey 0.57). The coarse design is greyer, and the density filter with projection oscillates on small domains. | analysis level pass; optimisation level **closed in U6 (§16)**, with projection + MMA only; history: (U3: plan pair 24×8×2 vs 48×16×4 6.2 % (not met); 24×8×2 vs 36×12×3 at neighbour cap 2000: 4.6 %; open until the filter cap follows the radius; U4: cap follows the radius, the slow-tier U05 test runs the plan pair and 24×8×2 vs 36×12×3 at the default cap, 6.2 % and 4.6 %, §14) |
| VC-TOP-U06 | Bit-identical `x`, `xPhys`, compliance history, displacements and PCG count for 1 / 4 threads (C3D4, OC and MMA; the slow tier adds 8 threads and C3D10) and a repeat; two job runs write identical `x.f32`, `xPhys.f32`, `design.f64`, `displacements.f64`, `state.json`, `result.json`; a `deadlineS: 0` checkpoint plus resume equals the whole run byte for byte (OC + projection β bumps, C3D4 and C3D10; MMA + projection).                                                                                                                                                                                                          | pass                                                                                                                                                                                                                                                                                                                                                                                       |

**U05 (optimisation level), closed in U6 (§16); history of the open state.** The 5 % criterion needs designs whose features span several elements at the coarser size; with Jacobi PCG
(iterations grow like 1/h: 1674 for 11 k DOFs, 2091 for 45 k DOFs) the meshes that satisfy it cost minutes per run. Re-measure with the U3 AMG
preconditioner (24 × 8 × 2 against 48 × 16 × 4) before closing it; until then VC-TOP-U05 is the analysis-level check above. The same limit shapes §7:
MBB 30 × 10 × 1 C3D10 (≈ 16 k DOFs) takes 1.2 s per iteration on 4 threads, so the 200 k-DOF target (100 iterations under 10 min on 8 threads) is out of
reach with Jacobi; `TOP_MESH_DOF_CAP` stayed at the provisional 1.5e6 in U1 (500 000 since U3, §13) (the element-matrix cache is 465 × 4 B per C3D10 element, well inside 1 GB).

**Voxel path unchanged.** `tests/voxel_goldens.rs` pins MBB 60 × 20 MMA **203.1556703851201** in **138** iterations and `min_volume` MBB 30 × 10
**373.2413141973718** in **45** iterations at volume **0.3926080424755817** bit for bit; the 25 earlier unit tests and 34 earlier integration tests of the crate (cases, mbb, v1) pass unchanged.

**Slow tier.** The default `cargo test -p llull-topopt` adds about 10 s in the dev profile (U01..U03, the U06 matrix on C3D4 for 1 and 4 threads, the job
refusals). The costly checks are `#[ignore]`d: `cargo test --release -p llull-topopt -- --ignored` runs U04, the analysis level of U05, the slender U02
case, the f32-versus-f64 cache measurement and the 1 / 4 / 8-thread × C3D4 / C3D10 determinism matrix (about 35 s in release).

**Contract notes for U2.** `displacements.f64` is the warm start: the displacements of the last loop solve, which belong to the design one step before
the final `x` / `xPhys`, not `u(final xPhys)` (the reported `compliance` is of the final `xPhys`, one more solve). The job refuses from file sizes alone
(`TOP_MESH_TOO_LARGE`: DOFs above the cap, or elements above the 1 GiB element-matrix budget), refuses an element repeating a node, a filter radius
outside 1e-6 to 1 times the bounding-box diagonal, and non-finite forces / start files; it warns `TOP_LOAD_ON_FIXED_DOF` for a load on a fixed or
unattached DOF.

## 12. As built (U2)

TypeScript side (2026-12-01): the document model, the commands, the host transport and the derived geometry. Native part: §11, unchanged.

**Departures from the design, with the reason**

| Spec                                                                          | As built                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Why                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| §3: `FeTopologyArtifact` gains `discretization: 'mesh'`                       | A second artifact interface `FeTopologyMeshArtifact` with its own `kind: 'fe_topology_mesh'` (`meshHash`, `grid` = the mesh variant of the summary grid, `xPhys` = base64 f32 per element of the mesh in mesh order, elements outside the design hold 1). `FeTopologyArtifact` is unchanged.                                                                                                                                                                          | Every reader of the voxel `fe_topology` field (rebuild, the implicit-body sampler, the artifact store) stays type-correct without a branch; a mesh field can never be read as a voxel grid.                                          |
| §3: `voxel` moves into `discretization` on write                              | A voxel study keeps its top-level `voxel` and no `discretization` (`create_topology_study discretization { kind: "voxel" }` is normalised to it); a mesh study has `discretization` and no `voxel`. Load validation enforces exactly one form, a 3D mesh study without `plane`, symmetry or extrusion, and a result `grid` of the matching variant. `voxelOf(study)` / `isMeshStudy(study)` read both forms.                                                          | Voxel studies hash, record and replay exactly as before (`inputHash` of a voxel study is unchanged).                                                                                                                                 |
| §4: mesh without `meshHash` takes the analysis's current mesh                 | As specified; the mesh artifact must be in the store when the study is created (it supplies the default radius, `TOP_MESH_UNSUPPORTED` and the element counts). A replay on a machine without the artifact refuses `create_topology_study` with `TOP_MESH_MISSING`.                                                                                                                                                                                                   | The default filter radius (1.5 x the median element edge of the design domain, `defaulted: true`) is stored in the study, so it has to be measured at creation.                                                                      |
| D8: regions `box`, `entity`, `target` (faces of the 05 face set + layers)     | `box` and `entity` (ray parity of the element centroid, as the voxel path) are built; a `target` region on a mesh study is refused (`TOP_REGION_OUTSIDE_DOMAIN`, "use a box or entity region"). Elements at a load or a support are protected keep-in (`protectLoadSupport`, the voxel rule: every element holding a node that carries force or is fixed). `depthLayers` is stored and not used until `target`.                                                       | The mesh face sets are keyed by load / support ids, not by arbitrary targets; the nearest-face selection of the voxel path has no counterpart yet.                                                                                   |
| §5: gravity integrated by the host                                            | Gravity and inertial loads are refused on a mesh study (a moment load is kept: the deck's statically equivalent nodal force couple, test: sum of forces 0, sum of r x f = M) (`TOP_SETUP_INVALID` naming the load). Force and pressure loads are integrated by the host: forces by the deck's face-consistent shares (`caseLoads`), a face pressure with the element shape functions (corner thirds for C3D4, mid-edge thirds for C3D10, positive into the material). | A mesh job carries nodal forces only (§11): a self-weight that follows the design density needs a native body-force term (reported, see below). A constant weight on the whole solid would be a wrong load for the removed material. |
| §4: displacement constraints on min_volume                                    | Refused on a mesh study (`TOP_SETUP_INVALID`).                                                                                                                                                                                                                                                                                                                                                                                                                        | The mesh job has no `displacementConstraints`.                                                                                                                                                                                       |
| D10: `suggest_rebuild` slices the nodal field (marching triangles of the cut) | The nodal density is interpolated linearly in every tetrahedron the plane cuts and sampled on a regular grid of half a median element edge (at most 4e6 points; 0 outside the design domain); the existing marching squares, Douglas-Peucker and width pipeline reads that grid. Defaults: tolerance = one median edge, minimum loop area = 4 edges squared.                                                                                                          | One contour / width pipeline for both disciplines.                                                                                                                                                                                   |
| `TOP_LOAD_ON_FIXED_DOF` relay                                                 | `check_topology` reports it from the job the host would send (the force on a fixed dof, before any solve); the native warning of the run is in the `topology_solve` summary and `data.warnings`.                                                                                                                                                                                                                                                                      | A recorded result carries no warnings; checking before the solve is the useful time.                                                                                                                                                 |
| `TOP_MESH_STALE` / input hash                                                 | The study's mesh hash enters `inputHash` together with the analysis's current mesh hash: a re-meshed analysis makes the result `stale` (`TOP_RESULT_STALE`); `check_topology` / `topology_solve` / `set_topology_regions` report `TOP_MESH_STALE` when the two differ.                                                                                                                                                                                                | As §3.                                                                                                                                                                                                                               |

**Plugin.** `packages/domain-cae/src/topology/`: `meshDomain` (element lists, volumes, centroids of a 05 mesh artifact), `meshLoads`, `meshRegions`, `meshJob` (`buildTopologyMeshJob`), `meshCreate` (the `discretization` parameter, mesh regions), `meshArtifact` (artifact, volume-weighted summary), `meshIso` (marching tetrahedra), `meshRebuild` / `rebuildCompare` (section, IoU), `meshChecks` (`check_topology` items). The summary of a mesh result is recomputed from the artifact **and the mesh artifact it names** (`volumeFraction`, `grey`, `thresholdedVolume` weighted by the design-domain element volumes); a missing mesh is a `TOP_SUMMARY_MISMATCH` / `missing` state, never a number. Codes added to the remediation table: `TOP_MESH_MISSING`, `TOP_MESH_UNSUPPORTED`, `TOP_MESH_STALE`, `TOP_MESH_TOO_LARGE` (DOFs above `TOP_MESH_DOF_CAP` = 500 000 (U3; 1.5e6 in U2) at creation and in the job), `TOP_MANUFACTURING_UNSUPPORTED`, `TOP_MESH_GRADED` (largest / smallest design element volume above 1000), `TOP_LOAD_ON_FIXED_DOF`.

**Host.** `server/src/native/topologyMeshSolve.ts` / `topologyMeshFiles.ts`: the job folder of §11 (`nodes.f64`, `elements.u32`, `design_mask.u8`, `fixed.u8`, nodal loads as `{ dof, value }` rows, resume files), `xPhys.f32` read back into an `fe_topology_mesh` artifact, `record_topology_result` with the recomputed summary; deadline, checkpoint and `resumeFromLast` as on the voxel path (the resume key is the element count). `runTopologySolve` dispatches on the study.

**Derived geometry.** The surface is the boundary of `{ nodal density > threshold }` inside the design domain, built per tetrahedron: the iso-triangles of the cut tetrahedra plus the clipped faces owned by one design element, so it is closed without padding; internal faces cancel. Nodal density = volume-weighted mean of the adjacent design elements; node values within 1e-6 of the threshold are moved below it; vertices are welded by node / edge key and numbered in order of first use (tetrahedron index, then face / edge); triangles face out of the material. The mesh is regenerated by every `record_topology_result` (and so by replay); like the voxel surface it is not restored by a file load.

**Validation**

| Id         | Measured                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Verdict |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| VC-TOP-U07 | Quarter ring r = 5..8, 0..90 degrees, 2 thick, structured tets warped to polar coordinates (4 x 6 x 2 cells, 288 elements, C3D4 and C3D10), a smooth density with the iso-line inside the domain and across its boundary: every edge of the surface is shared by exactly two triangles, every directed edge occurs once (consistent orientation), the enclosed volume lies strictly between the solid-at-every-corner and solid-at-some-corner element volumes, the mesh is identical on a second run, and every boundary face whose corners are all solid is a triangle of the surface. Run on a test-built mesh artifact (no `field_to_tets` binary in the build). | pass    |
| mesh job   | The real `llull-compute topopt` on a 6 x 1 x 1 cantilever, C3D4 and C3D10 (12 iterations): converged or capped within the limit, finite positive compliance, volume fraction within 0.4..0.6, the same field hash on a second run, summary and iso-surface recorded (`server/tests/topologyMeshSolve.test.ts`; skips without the binary).                                                                                                                                                                                                                                                                                                                            | pass    |

**Open.** `VC-TOP-U08` (Netgen end to end) needs a machine with Netgen. A `target` keep-in region and gravity on a mesh study (needs a design-dependent body force in the native job: `x_e rho g` on the element nodal weights, C3D4 `V/4`, C3D10 `-V/20` corners and `V/5` mid-side). A study created on a machine without the mesh artifact (replay). The Netgen `field_to_tets` mesh as a VC-U07 fixture. The slice fuzz of the voxel `topology#displacement` seed fails above the default case count (a malformed region in `keepIn`, `check_topology` reads `region.target`): not touched here.

## 13. As built (U3, native part)

Rust only (`solver/crates/llull-topopt`, 2026-12-01); the TS side only follows the cap (`TOP_MESH_DOF_CAP` = 500 000, parity-tested against `mod.rs`); U2 still refuses gravity on a mesh study. Measured on the 4-core machine, release build, CPU twin, f64.

**Smoothed-aggregation AMG (`unstructured/amg/`).** The fine matrix of the free DOFs is assembled in CSR f64 from the cached element matrices for
every design (the pattern is built once per job; `AMG_FINE_MATRIX_BUDGET` = 1 GiB of 12-byte entries (the fine matrix alone; coarse levels and the element cache come on top): a mesh over it solves with Jacobi and a
`TOP_SOLVER_FALLBACK` warning). Per level: strength of connection on the node blocks (`‖A_IJ‖_F ≥ θ sqrt(‖A_II‖_F ‖A_JJ‖_F)`, θ = 0.02: a void island is
left out of every aggregate), three-phase greedy aggregation in ascending block order, tentative prolongator from the six rigid-body modes per aggregate
(modified Gram-Schmidt twice, rank-deficient modes dropped, `B_coarse = R`, so a coarse level inherits the same near-null space), Jacobi-smoothed
prolongator (`ω = 4/3 / ρ(D⁻¹A)`, ρ by 12 power iterations ×1.15 capped by Gershgorin), Galerkin `Pᵀ A P` (assembled sparse, every row accumulated by one
thread in a fixed order), V-cycle with a degree-3 Chebyshev smoother on `D⁻¹A` over `[λmax/10, λmax]` (the same polynomial before and after, so the
preconditioner is symmetric positive definite), dense Cholesky below 500 DOFs. The fine level is **assembled** rather than matrix-free (the smoothed
prolongator and the Galerkin product need `A`'s rows); the PCG operator itself stays the matrix-free element-by-element one. Everything is bit-identical
for any thread count (test: 1 / 3 / 4 threads, hierarchy sizes and solution bits).
Job: top-level `preconditioner: "amg" | "jacobi"`; absent, `settings.solver` decides (`multigrid`, the default, means AMG; `jacobi` keeps Jacobi); the
result reports `solver.kind` `multigrid` or `jacobi`. **Default: AMG** (faster at every measured size). A setup that fails (non-finite entry, a
coarsening that stalls above 1500 DOFs, a non-positive coarse pivot, the memory budget) or a PCG that fails falls back to Jacobi for that analysis with
a `TOP_SOLVER_FALLBACK` warning (at most 20 kept). `MeshDiscretization::new` keeps Jacobi (the API default, so every U1 test is unchanged); the job
chooses AMG.

**Jacobi against AMG** (PCG 1e-8, cold start, SIMP-like field: solid blobs in a grey 0.05..0.15 background, `p = 3`, floor 1e-9; wall time of the solve,
AMG setup = pattern + assembly + hierarchy):

| Mesh (cantilever) | DOFs   | Jacobi it / time | AMG it | AMG setup | AMG solve |
| ----------------- | ------ | ---------------- | ------ | --------- | --------- |
| C3D4 12 x 4 x 4   | 975    | 428 / 0.09 s     | 17     | 0.01 s    | 0.02 s    |
| C3D4 24 x 8 x 8   | 6 075  | 1 586 / 1.54 s   | 35     | 0.13 s    | 0.27 s    |
| C3D4 36 x 12 x 12 | 18 759 | 3 211 / 8.08 s   | 46     | 0.37 s    | 0.60 s    |
| C3D10 8 x 3 x 3   | 2 499  | 840 / 0.21 s     | 53     | 0.03 s    | 0.08 s    |
| C3D10 16 x 6 x 6  | 16 731 | 2 748 / 3.00 s   | 72     | 0.27 s    | 0.55 s    |
| C3D10 24 x 8 x 8  | 42 483 | 5 380 / 14.46 s  | 92     | 0.86 s    | 3.26 s    |

In the optimisation loop (OC, sensitivity filter, 12 iterations, warm starts, PCG 1e-10; the compliance is identical to 7 digits):

| Loop              | DOFs   | Jacobi PCG it / time | AMG PCG it / time (setup share) |
| ----------------- | ------ | -------------------- | ------------------------------- |
| C3D4 24 x 8 x 2   | 2 025  | 7 169 / 1.9 s        | 259 / 0.55 s (0.13 s)           |
| C3D4 48 x 16 x 4  | 12 495 | 16 752 / 28.6 s      | 408 / 4.0 s (1.2 s)             |
| C3D10 12 x 4 x 2  | 3 375  | 8 254 / 3.7 s        | 443 / 1.3 s (0.3 s)             |
| C3D10 24 x 8 x 2  | 12 495 | 20 059 / 24.8 s      | 498 / 5.7 s (1.7 s)             |
| C3D10 36 x 12 x 3 | 38 325 | 31 740 / 98 s        | 709 / 22.9 s                    |

AMG is 3.5x (small) to 7x (12 k DOFs) faster and the gap grows with the mesh (Jacobi iterations grow like 1/h and with the contrast, AMG's barely).
The V-cycle costs about 6 fine matrix products (about 10x a matrix-free Jacobi iteration at 40 k DOFs C3D10); the setup is 20 to 30 % of a loop.
Tuning (loop, C3D10 24 x 8 x 2): θ 0.02 / degree 3 is 498 PCG iterations, θ 0.05 / degree 3 592, θ 0.05 / degree 2 687, θ 0.1 / degree 3 466 but 2x the
setup. Left: reuse the aggregates and prolongators across iterations (recompute only the Galerkin products), f32 coarse levels.

**VC-TOP-U05 at optimisation level.** Cantilever 24 x 8 x 2 physical units, C3D10, sensitivity filter r = 1.5, 40 % volume, OC, 60 iterations, the
neighbour cap raised to 2000 so the radius is not clipped (`MeshDiscretization::with_neighbour_cap`; a job always uses 64): h = 1 (24 x 8 x 2) compliance
228.8 (grey 0.66); h = 2/3 (36 x 12 x 3) 218.4 (grey 0.64): **-4.6 %** (slow-tier test, passes at 5 %). Against h = 1/2 (48 x 16 x 4, 86 k DOFs, 4 min):
214.6 (grey 0.63): -6.2 % from h = 1 (**above 5 %**), and the two finest differ by 1.7 %. So the sequence 228 / 218 / 215 converges, but the
criterion "24 x 8 x 2 against 48 x 16 x 4 within 5 %" is **not met** (6.2 %). Why: (1) both designs stay grey (the sensitivity filter without projection
leaves the fuzzy band the filter radius makes; with density filter + projection to beta 8 the C3D10 designs are not comparable in 60 iterations: 223 against
425, an unconverged jump when beta rises, not investigated further); (2) the coarse mesh has 1.5 elements per filter radius; (3) **the 64-neighbour cap
silently shrinks the filter radius on a fine tet mesh**: the sphere of 64 tetrahedra has radius about 1.4 h on a Kuhn mesh, so at h = 1/2 the radius 1.5
becomes 0.68 (C3D4: 171 / 120 with the cap against 174 / 203 without it, 42 % against 17 % apart); the default radius (1.5 median edges) is already clipped on
the structured test meshes. A mesh-independent study needs the cap to follow the radius: recommend raising `MAX_NEIGHBOURS` to 256 (6 KB per element for
the filter and its transpose) or making it a job key; not done here (U1 behaviour, hash-pinned results).

**Measured DOF cap (C3D10, AMG, OC loop; time per analysis = one iteration):**

| DOFs  | time per iteration     | peak RSS |
| ----- | ---------------------- | -------- |
| 86 k  | about 4 s              | 0.43 GB  |
| 164 k | about 7 s              | 0.75 GB  |
| 277 k | about 10 s             | 1.27 GB  |
| 563 k | about 25 s (cold 29 s) | 2.65 GB  |

About 4.7 KB per DOF. The 200 k-DOF target of §7 (100 iterations in under 10 min) is met on 8 threads (4 cores: 12 min at 164 k). **`TOP_MESH_DOF_CAP`
is now 500 000** (about 20 s and 2.3 GB per iteration: 100 iterations in about 35 min); the AMG budget (1 GiB of matrix entries) falls back to Jacobi
beyond about 850 k DOFs anyway. The TS constant follows (500 000, parity test `tests/unit/cae/topology/meshStudy.test.ts`).

**Gravity body force (native).** A load case may carry `gravity: [gx, gy, gz]` and the job a top-level `density` ρ (`MeshProblem::density`,
`MeshLoadCase::gravity`; both refused when non-finite, and gravity without ρ > 0 is `NATIVE_JOB_INPUT`). Element `e` applies `xPhys_e ρ V_e g` at its nodes with
the consistent weights (C3D4 `V/4`; C3D10 `-V/20` at the corners, `V/5` at the mid-side nodes; they sum to 1), so `F(x) = F_fixed + Σ_e xPhys_e f_e` (the
`xPhys` of a fixed-solid or keep-in element is 1 and weighs; a keep-out element weighs 0) and `dc_e` gains `2 u_eᵀ f_e` (`Analysis::gravity`, summed
over the load cases with their weights), exactly the voxel rule of `loads.rs` / `simp.rs`. `Discretization::analyse` now takes `(scales, x_phys)` for it.
Central differences (h = 1e-5, PCG 1e-14), 48-element C3D4 / C3D10 cantilever, varied density, one fixed-solid element: worst relative error **4.7e-8 / 1.0e-7**
(without the weight term the error is 11 and 12). As on the voxel path OC assumes non-positive sensitivities, so a self-weight study needs MMA.
**What U2 must pass** to enable it: per load case `gravity` (acceleration, document units) and the top-level `density` in the same consistent unit
system as `e0` (so `ρ g V` is a force), nothing else; the result needs no new key. U2 refuses gravity on mesh studies today; lifting that refusal is U2 work.

**Voxel path unchanged.** `tests/voxel_goldens.rs` (MBB 60 x 20 MMA 203.1556703851201 in 138 iterations; `min_volume` MBB 30 x 10) passes bit for bit; every U1 test is green.

**Tests.** `tests/unstructured_amg.rs` (same solution as Jacobi in 4x fewer iterations or better on a clamp and on roller supports, uniform and with contrast,
both element types; SPD and linearity of the V-cycle; bit-identical 1 / 3 / 4 threads; unattached nodes; fallback on a failed setup and a failed solve;
job `preconditioner` key and refusal; the benchmark tables above behind `LLULL_BENCH=1`), `tests/unstructured_gravity.rs` (weights, totals, finite-difference gradient,
self-weight loop with Jacobi = AMG, job keys), and the slow-tier U05 optimisation-level test in `tests/unstructured_loop.rs` (about 100 s). The default dev-profile
`cargo test -p llull-topopt` runs about 4 s more than U1.

**Left.** (Done in U5, §15: symmetry pairing and extrusion columns on a mesh, reuse of the AMG aggregates / prolongators across
iterations.) VC-U08 on a machine with Netgen. (Done in U4, §14: the filter neighbour cap follows the radius, the TS side of gravity and the preconditioner
key, target regions.)

## 14. As built (U4)

Native filter cap (Rust, `solver/crates/llull-topopt`) and the TS follow-ups of U2 / U3 (`packages/domain-cae/src/topology`, `server/src/native`),
2026-12-01.

**Filter neighbour cap from the radius.** `filter::derived_cap(volumes, member, r) = clamp(ceil(1.5 · (4/3) π r³ / median filter-member (design-domain) element volume), 64, 1024)`
(`MIN_NEIGHBOURS`, `MAX_NEIGHBOURS`); `MeshDiscretization::new` derives it per run, `filter_cap()` reports it and `TOP_FILTER_CLIPPED` names it in its message
(rows above it still shrink their radius to the 65th neighbour). `with_neighbour_cap` is gone. **Changed hash pins: none**: no U1 / U2 / U3 pinned fixture
had a filter row above 64 neighbours (the dev and release suites, the server tests and the voxel goldens are green and bit-identical). A mesh
whose radius spans more than 64 elements (e.g. the 48 x 16 x 4 plan mesh: r 1.5, element volume 1/48 -> cap 1018) now filters at the full radius, so its
results differ from U3 with the cap at 64 (U3 only measured those with the cap raised to 2000, which gives the same figures).

**VC-TOP-U05 at optimisation level, plan pair at the default cap (C3D10, AMG, sensitivity filter r = 1.5, 40 %, OC, 60 iterations).** 24 x 8 x 2: compliance
228.807 (grey 0.663, 2151 PCG iterations); 48 x 16 x 4: 214.650 (grey 0.634, 2301): **-6.19 %. The 5 % criterion is NOT met** (§9, §11 and §13 printed 5.8 % for the same
two compliances; corrected there to 6.2 %, which is 6.6 % of the finer one). The cap is no longer the cause (no row is clipped on either mesh); what remains is the grey fuzzy band
of the sensitivity filter and 1.5 elements per radius on the coarse mesh. The slow-tier test `the_optimised_compliance_is_mesh_independent_with_amg` now runs 24 x 8 x 2, 36 x 12 x 3 and 48 x 16 x 4 at the default cap
(`filter_clipped() == 0`): 36 x 12 x 3 must stay under 5 % (4.6 %), the plan pair's pin is `< 7 %`; closing U05 needs designs that are not grey (projection that converges in 60
iterations) or a larger radius, not more cap.

**Gravity on mesh studies.** `buildTopologyMeshJob` accepts gravity and linear inertial loads: per load case `gravity` (the case's summed acceleration, analysis
length / time²; a case with only gravity is a load case) and the top-level `density` (material density in the analysis unit system, same as `e0`'s) go into the job
(`topologyMeshFiles.ts` writes them). Refusals (`TOP_SETUP_INVALID`): a gravity case with `optimizer oc` (names `optimizer mma`), a material without density, a centrifugal or
angular-rate inertial load. The native `TOP_OC_GRAVITY` warning therefore cannot occur from the TS side. Measured end to end (server test, real `llull-compute`,
C3D4 6 x 1 x 1 self-weight cantilever, MMA, 12 iterations, density filter 0.8): finite positive compliance, `solver.kind` multigrid, no warning.

**Target regions.** `meshTargetRegion.ts`: a keep-in / keep-out `target` region is the elements of the target's entity that own a boundary face (a face owned by one element
of the entity) whose three corners lie on the planar face nearest to a `facesNear` point (`planarGroup` of the voxel mapper, tolerance 1e-6 of the part's extent), or that contain
the corner node nearest to a `pointsNear` point, plus `depthLayers` layers of elements sharing a corner node with the set so far (`discretization.depthLayers`, default 1;
the function itself accepts 0 = only the face elements). `edgesNear` is refused by name (`TOP_REGION_OUTSIDE_DOMAIN`) (superseded by §16). The `TOP_REGION_OUTSIDE_DOMAIN` refusal for every
target on a mesh study is removed; descriptions and rules text updated. Test: structured 6 x 1 x 1 box, face x = 0: 2 / 8 / 14 elements at depth 0 / 1 / 2, compared with an
independent node-sharing reference.

**Preconditioner, solver kind and warnings.** The study had no `settings.solver`: added (optional, `multigrid` default = AMG | `jacobi`, set by `set_topology_settings solver`, mesh studies
only, part of `settingsHash` only when set; core `TopologySettings.solver?`). The job writes `preconditioner: amg | jacobi`. The native result's `solver.kind` and its
`TOP_SOLVER_FALLBACK` / `TOP_OC_GRAVITY` warnings are kept in the artifact (`TopologySolverInfo.kind?`, `.warnings?`, core model), so `topology_report` (`result.solver`,
`provenance.solver`) shows them and `check_topology` lists each as a warning item with a remediation.

**Deviations.** Core `model/topology.ts` got three optional fields (above); `TopologySettings.solver` is new rather than read from an existing setting. The solver setting is
not offered on voxel studies (their job does not carry it).

**Filter memory.** The filter and its transpose take up to 24 B per neighbour entry (about 24 KB per element at cap 1024). `FILTER_MEMORY_BUDGET` (2 GiB) bounds
members x cap x 24 B: the cap is lowered to fit (rows beyond it clip and `TOP_FILTER_CLIPPED` warns), and when even 64 neighbours do not fit the job refuses with
`TOP_MESH_TOO_LARGE` naming the radius. (`filter::fitted_cap`, unit-tested.)

**Review round 1.** `facesNear` on a curved face (a neighbouring facet continues at a dihedral angle under 35 degrees) is refused by name; `pointsNear` must lie within 3 median
edges of a node; `settings.solver` is validated on load (multigrid / jacobi, mesh studies only); the artifact store shape-checks `solver.kind` / `solver.warnings`; `solver.kind` is the
preconditioner of the final solves, so native reports `jacobi` after a `TOP_SOLVER_FALLBACK` (no native test forces the fallback on a mesh job).

**Left.** (Done in U5, §15: symmetry / extrusion on a mesh, AMG aggregate reuse; done in U6, §16: closing U05, straight `edgesNear`; done in §17: `facesNear` on a curved face.) VC-U08 with Netgen; a `preconditioner` option on the
voxel job.

## 15. As built (U5)

Native (`solver/crates/llull-topopt`, `unstructured/{groups.rs, mod.rs, amg/hierarchy.rs}`) and the TS follow-up (`packages/domain-cae/src/topology`, `server/src/native`), 2026-12-01.

### 15.1 Symmetry on mesh studies (D9)

**What the voxel path does, and what a mesh study does.** On the voxel path `manufacturing.symmetry` only mirrors the _derived_ geometry (`symmetrise`): the solve itself is not constrained
(TECHNICAL_SPEC §15.5 builds extrusion into the solve, not symmetry). On a mesh study symmetry is **enforced in the solve**: mirrored elements are one design variable, so the field is symmetric to the
last bit by construction and the optimiser cannot trade symmetry for compliance. `TOP_MANUFACTURING_UNSUPPORTED` is removed (codes, studies, job, tests); `studyRules` states the mesh wording.

**Pairing (`groups::build_groups`).** Each plane (`XY` mirrors z, `XZ` y, `YZ` x; sorted, de-duplicated) passes through the centre of the node bounding box of the design-domain elements (the voxel path's `symmetrise` mirrors about the centre of its GRID, which is the same box only up to the voxel snapping; the mesh path uses the exact bounding-box centre)
(design, keep-in, keep-out; fixed solid is outside, as the voxel grid is the domain's box). For every **design** element the centroid (mean of the four corner nodes, C3D10 mid-side nodes ignored) is mirrored
and the element with the nearest centroid (ties: lowest index) is looked up in a uniform hash (cell = 0.25 × median edge) within `PAIR_TOLERANCE` = 0.25 × that element's **own** median corner edge. Elements on
the plane pair with themselves. Orbits are the connected components of the pairings of all planes (union-find, root = smallest index): pairs / quads / octets for 1 / 2 / 3 planes, listed by smallest member,
members ascending, so everything is deterministic. Tested: 1 / 2 / 3 mirrored planes give groups of exactly 2 / 4 / 8 on a mirrored mesh.

**Decision (the spec asked): refuse, never tolerate.** Any design element without a partner, whose partner is not a design element (keep-in, keep-out or fixed solid mirrored onto a design element: asymmetric
regions), or that does not pair back one to one, refuses the job with **`TOP_SYMMETRY_UNPAIRED`** naming the plane, the count of each cause and three example element ids. There is no "tiny fraction" allowance:
a symmetric design on an asymmetric mesh is not symmetric, and a threshold would make the result depend on how lucky the mesher was. A Kuhn (6 tets per cube, one diagonal) mesh is NOT mirror-symmetric (the mirror
image uses the other diagonal): the tests build symmetric meshes by mirroring a half (`TetMesh::mirrored`), but **no llull command re-meshes symmetrically and llull's own meshes (Netgen, the structured tetrahedra) are generally not mirror-symmetric**, so on a real study this refusal is the usual outcome and the remediation is a voxel study (symmetry there mirrors the derived geometry) or dropping the plane. A second cause is asymmetric loads, supports or regions: `protectLoadSupport` (default true) turns the elements at loads and supports into keep-in, so a design element that mirrors onto one is refused ("not a design element"); symmetric loads / supports / regions, or `protectLoadSupport` false, avoid it. Cost: O(n) hash lookups; an element many times larger than the median (graded mesh) scans the occupied cells instead of a cube of probes.

**Enforcement (the `Discretization::groups` seam).** `DesignGroups` (free members of each orbit / column, at least two) is one variable per group, as the voxel extrusion's `DesignSpace`: the loop keeps its
full-length vectors, but (a) the optimiser variables are the groups' first members (`representatives`; MMA sees one variable per group), (b) after the filter chain `dc` and `dv` are replaced by their group
**sums** (the chain rule of `x_e = ξ_g`, so OC and MMA see the true gradient of `ξ`; averaging a group's design variables is the same field), (c) the update is broadcast to the members (`broadcast`; OC does it
identically per member because inputs are identical), (d) with the density filter the filtered field is projected `x̃ = P F x` onto group-uniform fields (`P` = volume-weighted mean per group; its transpose
`Pᵀd = w_e/W Σd` is in the chain rule; unit-tested as an idempotent projector with its adjoint), so the physical field is exactly uniform on a group even on a mesh that is mirrored only to the pairing tolerance, (e) a start
design is consolidated: a group whose members agree keeps its value **bit for bit** (a resumed run continues exactly), a non-uniform start becomes the weighted mean. Without groups every call is the plain path (the
`GroupedFilter` wrapper delegates call for call); no pinned U1-U4 result changed (list below).

**Tests (`tests/unstructured_manufacturing.rs`).** Symmetric cantilever (6 x 3 x 2 Kuhn half-mesh mirrored about z, C3D4, 576 elements, plane `XY`, 25 iterations; OC + sensitivity filter and MMA + density filter):
every element and its independently found mirror have `x`, `xPhys` equal to 1e-12 (they are equal exactly), the compliance is within 1 % of the unconstrained run (which stays symmetric on this symmetric problem) and the volume
on target. Asymmetric refusals: the plain Kuhn mesh, an upper half sheared by 0.6 edges, a keep-in on one side only (`not a design element`). Job: `symmetry: ["XY","XY"]` is read, de-duplicated, reported in
`result.json` (`manufacturing.symmetry`, `.groups`, `.groupedElements`) and the written `xPhys.f32` is symmetric.

### 15.2 Extrusion on mesh studies

`settings.extrusion` (`x | y | z`, the world axis: a mesh has no grid axes) is read by the mesh job. A tetrahedral mesh has **no exact columns**, so this is an approximation, stated in `topology_report.rules`:
the centroids of the design-domain elements are binned on the plane normal to the axis into square cells of the **median element size** `h = median (6 V_e)^{1/3}` (the cube edge of the element's volume: the edge `h` of
a Kuhn mesh, 0.89 a for a regular tetrahedron of edge a; the median corner edge is not used here: it is 1.41 h on a Kuhn mesh), the origin at the node-box corner (the centroids of an axis-aligned mesh then sit inside
cells, never on a boundary). **One design variable per occupied cell** (free members only); gradients are the sum over the column, volume-weighted mean for a non-uniform start, density filter + projector as in 15.1.
Consequences: the in-plane design resolution is one element size (a cell can merge two columns of a mesh finer than its median, split the layers of a graded one); a mesh that is not an extrusion of a planar mesh is
only approximately uniform in the physical sense (the _variables_ are exact: the field is constant on every cell). Free elements of a cell with pinned ones stay a column (the voxel rule). **A cell with both keep-in and
keep-out elements refuses the job: `TOP_EXTRUSION_COLUMN_MIXED`** (count and one example pair). Symmetry and extrusion combine (the groups are the union-find components of both relations).
Tested: 6 x 4 x 5 Kuhn cantilever extruded along z gives exactly 24 groups of 30 tetrahedra, `xPhys` bit-identical inside every group and equal for any two elements with the same (x, y) centroid, compliance not
below the free design's (OC + sensitivity, MMA + density); a keep-in over a keep-out refused along z and accepted along x.

### 15.3 AMG reuse across iterations

`AmgReuse { enabled, stale_factor }` on `MeshDiscretization::with_amg_reuse` (default **enabled, factor 2**; the job key `amgReuse: false` turns it off). The first analysis
of a run builds the hierarchy; every later one calls `Hierarchy::refresh`: per level the diagonal, the Chebyshev spectral bound (12 power iterations) and the Galerkin product `A_{l+1} = Pᵀ A_l P` are recomputed
over the **stored aggregates, tentative and smoothed prolongators**, then the coarse Cholesky. Aggregation, the tentative QR, the Jacobi smoothing of `P` and the transposes are skipped. The V-cycle stays symmetric
positive definite (fixed `P`, symmetric smoother, `A_c = PᵀAP`), so PCG is valid; the solution is the same to the PCG tolerance; results stay bit-identical for any thread count (test, 1 / 4 threads).

**Checkpoint / resume stays bit for bit (VC-TOP-U06).** A refreshed hierarchy is a pure function of the matrix of its last full build and the current matrix. `state.json` therefore carries an
`amg` key `{ buildScales, reference, stale, disabled }` (the element scales of the last full build, the per-load-case best rates, the flags; inline JSON, so the TS checkpoint store passes it through
untouched). It is the state **before the run's final reporting analysis** (`MeshDiscretization` records it at the start of every analysis), because the uninterrupted run never performs that analysis.
A resumed run builds the hierarchy at `buildScales`, then refreshes at the current scales, and so gets the bits the uninterrupted run got (tests: OC and MMA, C3D4 and C3D10, a chain of three checkpoints,
symmetry + MMA + density filter, extrusion). `amgReuse: false` rebuilds every analysis and writes no `amg` key; a malformed `amg` key (wrong length, non-finite) is `NATIVE_JOB_INPUT`.

**Staleness test (named).** The prolongators were smoothed on an early matrix and go stale as the contrast develops. After each solve with a kept hierarchy: if its convergence rate (PCG iterations per decade of residual reduction, `log10(r0 / r_end)`; a solve that gained under 1 decade is skipped: the warm start was already close) exceeds
`stale_factor` x the best rate any solve of that load case had since the last full build, the next analysis builds a new hierarchy (re-aggregates, re-smooths); a failed AMG solve also marks it stale, and
a refresh that errors (non-finite entry, non-positive coarse pivot) falls back to a full build, then Jacobi as before. Iterations per decade rather than raw counts, and the best rather than the first rate, because a warm start changes the work (the first solve of a run is cold). In the measured loops the factor 2 never fired: the drift is gradual (below), so it is a guard against jumps (a design that backtracks, a mesh that is nearly disconnected), not a drift controller;
the unit tests force it with factor 0 (builds and refreshes alternate) and 1.25 fired once in an 80-iteration C3D4 run (1815 -> 1610 PCG iterations, rebuilt: 1485).

**Measured** (release build, 4 cores, shared machine so wall times carry about +-15 %; OC, sensitivity filter r 1.5, 40 %, PCG 1e-10; "setup" = pattern + assembly + hierarchy / refresh; two samples each; compliance identical
to every printed digit, 9, between rebuilt and kept in all six rows). 12 iterations (U3 benchmark meshes):

| Loop (12 iterations) | DOFs   | PCG it rebuilt -> kept | setup rebuilt -> kept (s)   | total rebuilt -> kept (s)   |
| -------------------- | ------ | ---------------------- | --------------------------- | --------------------------- |
| C3D10 24 x 8 x 2     | 12 495 | 498 -> 500             | 1.75 -> 1.30 / 1.66 -> 1.17 | 5.83 -> 5.67 / 6.04 -> 5.57 |
| C3D10 36 x 12 x 3    | 38 325 | 702 -> 747 (+6 %)      | 4.98 -> 3.13 / 4.40 -> 2.37 | 26.5 -> 25.0 / 20.3 -> 16.3 |
| C3D4 48 x 16 x 4     | 12 495 | 404 -> 448 (+11 %)     | 1.27 -> 0.90 / 1.50 -> 0.91 | 4.90 -> 4.63 / 5.40 -> 4.29 |

The setup falls by 26 to 46 % (the Galerkin products, the assembly and the power iterations remain: they are what the spec said to keep), the extra PCG iterations eat part of it: net wall time -3 to -20 %, the gain growing with
the mesh (the setup is 20 to 30 % of a loop at 12 k DOFs, more above). Over 80 iterations the drift is **+22 % PCG iterations (C3D4 24 x 8 x 2, 2 025 DOFs) and +16 % (C3D10 12 x 4 x 2)** for a setup that is 2 to 3 times cheaper: on
meshes of a few thousand DOFs, where the setup is cheap, the net is neutral (within the noise). A lower factor than 2 would rebuild sooner (1.25 did once) at the price of the setup it saves; not tuned further. f32 coarse levels
(the other U3 "Left") are not done.

### 15.4 Codes, pins, files

New codes: `TOP_SYMMETRY_UNPAIRED`, `TOP_EXTRUSION_COLUMN_MIXED` (native `TopError` codes, kept by `topCode` in `topologySolveCommon.ts`, remediation in `codes.ts`); removed: `TOP_MANUFACTURING_UNSUPPORTED`.
Job: top-level `symmetry: ["XY" | "XZ" | "YZ"]` (mesh jobs only), `settings.extrusion` (`x|y|z`, was refused). `result.json` gains `manufacturing { symmetry, extrusion?, groups, groupedElements }` and `amg { builds, refreshes, refreshFailures }` (a refresh that errored and fell back to a build is counted).
`TopologyMeshJob.manufacturing` (core model unchanged: the study's `manufacturing` already carried both keys and is part of `inputHash`). The study descriptions (tool snapshot), `studyRules` and the mesh `kind` text say
that symmetry / extrusion are enforced.

**Pins changed deliberately: none in the voxel goldens and none in the U1-U4 numeric fixtures** (the voxel goldens are bit-identical; a job without `symmetry` / `extrusion` has no groups, and every call goes through the old code path).
Tests changed on purpose: the OC / MMA resume tests of `unstructured_job.rs` are extended (C3D10 and a chain of checkpoints, still byte equal with the default reuse); `unsupported_requests_are_refused` (extrusion no longer refused; symmetry on a Kuhn mesh is `TOP_SYMMETRY_UNPAIRED`), the TS `meshStudy` / `meshJob` tests that expected `TOP_MANUFACTURING_UNSUPPORTED`,
the tool snapshot (descriptions only). **AMG-default results moved within PCG tolerance** (kept hierarchy instead of a rebuilt one): no hash pinned them; the slow-tier U05 test and the benchmarks are re-run in the gate.

**Left.** The pairing tolerance and the cell size are not job keys; extrusion on a mesh that is not an extruded planar mesh is only approximate; symmetry planes are fixed through the domain box centre (no offset);
an automatic symmetric re-mesh is not offered; f32 coarse levels; the VC-U08 Netgen check and closing U05 at 5 % are unchanged from §14.

## 16. As built (U6)

**`edgesNear` target regions on mesh studies** (`meshEdgeRegion.ts`, used by `meshTargetRegion.ts`). A feature edge is a display-facet edge between two facets whose normals differ by more
than 35 degrees (`FEATURE_ANGLE_DEG`); collinear feature segments connected through shared endpoints form one straight edge. The edge nearest to the point is taken when it lies within 3 median
element edges; the selected elements are those with at least two corner nodes on it (a mesh edge on the feature edge), then `depthLayers` node-sharing layers as for faces. Refused by name
(`TOP_REGION_OUTSIDE_DOMAIN` through `meshRegionMasks`): no feature edge, nearest edge farther than the limit, a curved edge (a neighbouring feature segment continues it at a turning angle below
35 degrees: "straight-edge-only"), a point equally near two edges (a corner). The mesh carries no B-rep face map, so only the display facets are used. Tests: `meshTargetRegion.test.ts` (a box edge at
depth 0 / 1 / 2 against an independent reference; corner, far-point and cylinder-rim refusals).

**VC-TOP-U05 closed at optimisation level, with NON-default settings** (density filter + projection (beta every 25) + MMA; the default sensitivity / OC settings remain 6.2 %, test `the_optimised_compliance_is_mesh_independent_with_amg`). C3D10, AMG, density filter r = 1.5 with Heaviside projection (beta 1 -> 16, doubling every 25 iterations, eta 0.5), MMA, 150 iterations, 40 %:
24 x 8 x 2: compliance 123.269, grey 0.127; 48 x 16 x 4: compliance 121.142, grey 0.168: **-1.72 %**, well under 5 %. (A first 100-iteration run to beta 8: 141.678 / 139.498, -1.5 %, grey 0.275 /
0.299.) The earlier sensitivity-filter OC pair stays grey (0.63 / 0.66) and 6.2 %; the slow-tier test `the_projected_mma_design_is_mesh_independent_within_five_percent` asserts `< 5 %` and grey `< 0.2`
(about 14 min; the OC test is kept as the record of the grey case). The criterion was not loosened: the design changed (projection + MMA, as §14 prescribed).

**Left.** VC-U08 with Netgen; a `preconditioner` option on the voxel job; `edgesNear` on a curved edge (done in §17).

**U6 review round 1.** An `edgesNear` point that selects no element is refused (`no mesh edge of the part lies on the feature edge nearest to [p]`), also next to other selectors. A run is a "curved edge" only
when it is a tessellation chord (no longer than twice a smoothly turning neighbour segment): a long straight edge running tangentially into a fillet is accepted. The edge line comes from the run's extreme
endpoints, the tolerance is `max(1e-6 extent, 1e-3 median edge)`, zero-area facets are skipped, feature segments are built once per target and joined through an endpoint adjacency map. The voxel path's
`featureEdges` (mapping.ts) also takes boundary edges and any normal difference; the mesh path uses the 35 degree dihedral threshold only (not shared code).

## 17. As built (curved target regions)

**`facesNear` on a curved face** (`meshCurvedFace.ts`, called by `meshTargetRegion.ts`). A `SurfaceIndex` (facet normals, edge adjacency, zero-area facets skipped, coplanar classes) is built once per target. The nearest facet's
planar group decides the path: not smooth to a neighbour (a box face) or a FLAT face -> the planar path of §14, unchanged. A group is flat when its coplanar class has more than 2 x the AREA of every smooth
neighbouring class (areas, not box diagonals: a shared extrusion length dominates a diagonal, so deep blocks were mis-read) (a flat top beside a fillet, or a chord strip stacked in several slices, which has neighbours of the same size, are told apart this way); a flat face is never grown past. Otherwise the smooth
group is grown from the facet across facet edges whose neighbouring normals differ by less than 35 degrees (`SMOOTH_ANGLE_DEG`); a fillet or chamfer edge stops it, so a bore does not run onto its planar caps.
The display tessellation's chord error is not stored, so the match is bounded through the mesh: a boundary face of the entity's elements (owned by one element) is on the face when all three corners lie within
`CHORD_EDGES` = 0.25 median element edges of the group's facets AND its normal agrees (under 35 degrees, sign ignored) with the facet nearest to its centroid (this keeps cap faces whose corners all sit on the rim out).
A boundary face whose worst corner is between 0.25 and 0.5 median edges, with agreeing normal, is ambiguous: the region is refused (`the display tessellation is too coarse for this mesh`) rather than half selected.
Then `depthLayers` node-sharing layers are added as for planar faces. Nearest-facet queries use a uniform grid sized from the reach only (`meshGrid.ts`) with a per-facet box test.

Refused by name: a point farther than 3 median element edges from the group ("(limit"); a point equally near two faces (another facet outside the group within 1e-3 of the extent of the nearest distance, e.g. on the
rim: "equally near two faces"); a smooth group that is every facet of the part (a sphere, a torus: "whole surface of the part"; decided: such a keep-in / keep-out has no distinguishing face, so use an entity or box
region); a group that reaches a flat face ("runs tangentially into a flat face": a point on a fillet of a filleted plate); no mesh face on it ("no mesh face of the part lies on the curved face nearest to"); the too-coarse
case above. The planar path keeps its old behaviour (no reach limit, no tie refusal).

**`edgesNear` on a curved edge** (`meshEdgeRegion.ts`). When the nearest feature run is a tessellation chord (the U6 test), the edge is the chain of feature segments joined through shared endpoints at a turning angle
under 35 degrees (a circle closes on itself; the chain ends at a corner above the threshold; a long straight edge tangent to an arc is part of the chain, so a stadium outline is one edge). A point equally near a
segment outside the chain is refused ("equally near two feature edges", e.g. mid-height on a bore). Each chain segment has its own tolerance: at a joint the SHORTER of the two segments owns the chord error min(L1, L2) x turning angle / 4 (a long straight side tangent to a short arc chord has none), plus the straight-edge
margin max(1e-6 extent, 1e-3 median edge). A mesh corner is on the chain when its distance to the nearest segment is within that segment's tolerance (ratio <= 1). Elements are those with a corner PAIR on the chain that
runs within the feature angle (35 degrees) of the nearest segment (a mesh edge along the edge, not across it). The edge is REFUSED by name (`mesh nodes lie within two chord errors of the curved edge but not along it (the
display tessellation is too coarse for this mesh)`) when an element has two corners within twice the tolerance that are across the chain (a mesh layer the display tessellation cannot separate from the edge, e.g. a first
layer 0.002-0.004 off a rim shown by 37 chords: the display's own chord error is of that size) or an along pair between one and two tolerances. A layer 0.01 of the wall or more off the rim is separated and selected
exactly. No element on it: `no mesh edge of the part lies on the feature edge nearest to`. The straight-edge path and its tolerance are unchanged; a finely tessellated curve that the loose straight run would swallow is
detected through a tight run (min(tolerance, max(1e-6 extent, 1e-4 seed segment))) whose neighbour turns by at least 2e-3 rad (noise on a straight edge turns less and stays straight).

**Measured** (release build, 4 cores, shared machine so wall times carry about +-15 %; OC, sensitivity filter r 1.5, 40 %, PCG 1e-10; "setup" = pattern + assembly + hierarchy / refresh; two samples each; compliance identical
to every printed digit, 9, between rebuilt and kept in all six rows). 12 iterations (U3 benchmark meshes):

| Loop (12 iterations) | DOFs   | PCG it rebuilt -> kept | setup rebuilt -> kept (s)   | total rebuilt -> kept (s)   |
| -------------------- | ------ | ---------------------- | --------------------------- | --------------------------- |
| C3D10 24 x 8 x 2     | 12 495 | 498 -> 500             | 1.75 -> 1.30 / 1.66 -> 1.17 | 5.83 -> 5.67 / 6.04 -> 5.57 |
| C3D10 36 x 12 x 3    | 38 325 | 702 -> 747 (+6 %)      | 4.98 -> 3.13 / 4.40 -> 2.37 | 26.5 -> 25.0 / 20.3 -> 16.3 |
| C3D4 48 x 16 x 4     | 12 495 | 404 -> 448 (+11 %)     | 1.27 -> 0.90 / 1.50 -> 0.91 | 4.90 -> 4.63 / 5.40 -> 4.29 |

The setup falls by 26 to 46 % (the Galerkin products, the assembly and the power iterations remain: they are what the spec said to keep), the extra PCG iterations eat part of it: net wall time -3 to -20 %, the gain growing with
the mesh (the setup is 20 to 30 % of a loop at 12 k DOFs, more above). Over 80 iterations the drift is **+22 % PCG iterations (C3D4 24 x 8 x 2, 2 025 DOFs) and +16 % (C3D10 12 x 4 x 2)** for a setup that is 2 to 3 times cheaper: on
meshes of a few thousand DOFs, where the setup is cheap, the net is neutral (within the noise). A lower factor than 2 would rebuild sooner (1.25 did once) at the price of the setup it saves; not tuned further. f32 coarse levels
(the other U3 "Left") are not done.

### 15.4 Codes, pins, files

New codes: `TOP_SYMMETRY_UNPAIRED`, `TOP_EXTRUSION_COLUMN_MIXED` (native `TopError` codes, kept by `topCode` in `topologySolveCommon.ts`, remediation in `codes.ts`); removed: `TOP_MANUFACTURING_UNSUPPORTED`.
Job: top-level `symmetry: ["XY" | "XZ" | "YZ"]` (mesh jobs only), `settings.extrusion` (`x|y|z`, was refused). `result.json` gains `manufacturing { symmetry, extrusion?, groups, groupedElements }` and `amg { builds, refreshes, refreshFailures }` (a refresh that errored and fell back to a build is counted).
`TopologyMeshJob.manufacturing` (core model unchanged: the study's `manufacturing` already carried both keys and is part of `inputHash`). The study descriptions (tool snapshot), `studyRules` and the mesh `kind` text say
that symmetry / extrusion are enforced.

**Pins changed deliberately: none in the voxel goldens and none in the U1-U4 numeric fixtures** (the voxel goldens are bit-identical; a job without `symmetry` / `extrusion` has no groups, and every call goes through the old code path).
Tests changed on purpose: the OC / MMA resume tests of `unstructured_job.rs` are extended (C3D10 and a chain of checkpoints, still byte equal with the default reuse); `unsupported_requests_are_refused` (extrusion no longer refused; symmetry on a Kuhn mesh is `TOP_SYMMETRY_UNPAIRED`), the TS `meshStudy` / `meshJob` tests that expected `TOP_MANUFACTURING_UNSUPPORTED`,
the tool snapshot (descriptions only). **AMG-default results moved within PCG tolerance** (kept hierarchy instead of a rebuilt one): no hash pinned them; the slow-tier U05 test and the benchmarks are re-run in the gate.

**Left.** The pairing tolerance and the cell size are not job keys; extrusion on a mesh that is not an extruded planar mesh is only approximate; symmetry planes are fixed through the domain box centre (no offset);
an automatic symmetric re-mesh is not offered; f32 coarse levels; the VC-U08 Netgen check and closing U05 at 5 % are unchanged from §14.

## 16. As built (U6)

**`edgesNear` target regions on mesh studies** (`meshEdgeRegion.ts`, used by `meshTargetRegion.ts`). A feature edge is a display-facet edge between two facets whose normals differ by more
than 35 degrees (`FEATURE_ANGLE_DEG`); collinear feature segments connected through shared endpoints form one straight edge. The edge nearest to the point is taken when it lies within 3 median
element edges; the selected elements are those with at least two corner nodes on it (a mesh edge on the feature edge), then `depthLayers` node-sharing layers as for faces. Refused by name
(`TOP_REGION_OUTSIDE_DOMAIN` through `meshRegionMasks`): no feature edge, nearest edge farther than the limit, a curved edge (a neighbouring feature segment continues it at a turning angle below
35 degrees: "straight-edge-only"), a point equally near two edges (a corner). The mesh carries no B-rep face map, so only the display facets are used. Tests: `meshTargetRegion.test.ts` (a box edge at
depth 0 / 1 / 2 against an independent reference; corner, far-point and cylinder-rim refusals).

**VC-TOP-U05 closed at optimisation level, with NON-default settings** (density filter + projection (beta every 25) + MMA; the default sensitivity / OC settings remain 6.2 %, test `the_optimised_compliance_is_mesh_independent_with_amg`). C3D10, AMG, density filter r = 1.5 with Heaviside projection (beta 1 -> 16, doubling every 25 iterations, eta 0.5), MMA, 150 iterations, 40 %:
24 x 8 x 2: compliance 123.269, grey 0.127; 48 x 16 x 4: compliance 121.142, grey 0.168: **-1.72 %**, well under 5 %. (A first 100-iteration run to beta 8: 141.678 / 139.498, -1.5 %, grey 0.275 /
0.299.) The earlier sensitivity-filter OC pair stays grey (0.63 / 0.66) and 6.2 %; the slow-tier test `the_projected_mma_design_is_mesh_independent_within_five_percent` asserts `< 5 %` and grey `< 0.2`
(about 14 min; the OC test is kept as the record of the grey case). The criterion was not loosened: the design changed (projection + MMA, as §14 prescribed).

**Left.** VC-U08 with Netgen; a `preconditioner` option on the voxel job; `edgesNear` on a curved edge (done in §17).

**U6 review round 1.** An `edgesNear` point that selects no element is refused (`no mesh edge of the part lies on the feature edge nearest to [p]`), also next to other selectors. A run is a "curved edge" only
when it is a tessellation chord (no longer than twice a smoothly turning neighbour segment): a long straight edge running tangentially into a fillet is accepted. The edge line comes from the run's extreme
endpoints, the tolerance is `max(1e-6 extent, 1e-3 median edge)`, zero-area facets are skipped, feature segments are built once per target and joined through an endpoint adjacency map. The voxel path's
`featureEdges` (mapping.ts) also takes boundary edges and any normal difference; the mesh path uses the 35 degree dihedral threshold only (not shared code).

## 17. As built (curved target regions)

**`facesNear` on a curved face** (`meshCurvedFace.ts`, called by `meshTargetRegion.ts`). A `SurfaceIndex` (facet normals, edge adjacency, zero-area facets skipped, coplanar classes) is built once per target. The nearest facet's
planar group decides the path: not smooth to a neighbour (a box face) or a FLAT face -> the planar path of §14, unchanged. A group is flat when its coplanar class has more than 2 x the AREA of every smooth
neighbouring class (areas, not box diagonals: a shared extrusion length dominates a diagonal, so deep blocks were mis-read) (a flat top beside a fillet, or a chord strip stacked in several slices, which has neighbours of the same size, are told apart this way); a flat face is never grown past. Otherwise the smooth
group is grown from the facet across facet edges whose neighbouring normals differ by less than 35 degrees (`SMOOTH_ANGLE_DEG`); a fillet or chamfer edge stops it, so a bore does not run onto its planar caps.
The display tessellation's chord error is not stored, so the match is bounded through the mesh: a boundary face of the entity's elements (owned by one element) is on the face when all three corners lie within
`CHORD_EDGES` = 0.25 median element edges of the group's facets AND its normal agrees (under 35 degrees, sign ignored) with the facet nearest to its centroid (this keeps cap faces whose corners all sit on the rim out).
A boundary face whose worst corner is between 0.25 and 0.5 median edges, with agreeing normal, is ambiguous: the region is refused (`the display tessellation is too coarse for this mesh`) rather than half selected.
Then `depthLayers` node-sharing layers are added as for planar faces. Nearest-facet queries use a uniform grid sized from the reach only (`meshGrid.ts`) with a per-facet box test.

Refused by name: a point farther than 3 median element edges from the group ("(limit"); a point equally near two faces (another facet outside the group within 1e-3 of the extent of the nearest distance, e.g. on the
rim: "equally near two faces"); a smooth group that is every facet of the part (a sphere, a torus: "whole surface of the part"; decided: such a keep-in / keep-out has no distinguishing face, so use an entity or box
region); a group that reaches a flat face ("runs tangentially into a flat face": a point on a fillet of a filleted plate); no mesh face on it ("no mesh face of the part lies on the curved face nearest to"); the too-coarse
case above. The planar path keeps its old behaviour (no reach limit, no tie refusal).

**`edgesNear` on a curved edge** (`meshEdgeRegion.ts`). When the nearest feature run is a tessellation chord (the U6 test), the edge is the chain of feature segments joined through shared endpoints at a turning angle
under 35 degrees (a circle closes on itself; the chain ends at a corner above the threshold; a long straight edge tangent to an arc is part of the chain, so a stadium outline is one edge). A point equally near a
segment outside the chain is refused ("equally near two feature edges", e.g. mid-height on a bore). The tolerance comes from the chain itself, not from the median edge: the chord error is estimated as
(longer segment x turning angle / 4) at the worst joint, plus the straight-edge margin max(1e-6 extent, 1e-3 median edge). The elements are those with at least two corners within it of the chain (grid over the chain's
segments, distances memoised per node). An element with two corners between one and two times that tolerance (a display chain the mesh does not follow) refuses the edge by name (`the display tessellation is too coarse for this
mesh`), so no partial ring is returned; no element on it: `no mesh edge of the part lies on the feature edge nearest to`. The straight-edge path and its tolerance are unchanged, except that the collinear run of a straight
edge is built with min(tolerance, max(1e-6 extent, 1e-4 x the seed segment)) so that a very finely tessellated curve is not swallowed into a "straight" run.

**Measured** (`meshCurvedRegion.test.ts`; plate with a bore, radius 1, outer radius 3, thickness 1, polar mesh 4 x 24 x 2 cells = 1152 tets, median edge 0.635; the display bore is 37 chords, a count the 24 mesh sectors do not
divide, so the mesh rim nodes lie off the display vertices): bore face 96 elements at depth 0 (independent truth: three corners on r = 1; all centroids within one median edge of r = 1; all 24 angular bins hit), 504 at depth 1;
outer cylinder 96; top bore rim 24 elements (full ring at the top z); the same selections from a 12-chord and a 96-chord display; a graded mesh with its first layer 1-2 % of the wall off the rim selects only the rim elements (a first layer at 0.2-0.4 % is refused); a stadium rim with straight sides of 5 / 20 / 100 selects exactly its rim elements; blocks 2 / 4 / 10 deep give exactly the flat top; a display of
102 000 facets (500 chords x 50 slices) costs under 40 x a display of 10 000 (a ratio, not a wall clock).

**Left.** The chord bound is a mesh-relative rule, not the true tessellation tolerance (a mesh much finer than the display tessellation can be refused as too coarse). Curved faces that a seed facet cannot tell apart
(two tangent smooth faces, e.g. a cylinder tangent to a plane without an edge) are one group. The flat-face test is a size ratio (2), not a curvature measure. The mesh carries no B-rep face map.
