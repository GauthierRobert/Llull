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
| D4  | **Matrix-free element-by-element operator with cached element matrices**: unit-E element stiffness `k0_e` computed once (C3D4 closed form, C3D10 4-point Gauss, both f64), stored packed-symmetric in f32 (C3D4 78 values, C3D10 465) with the f64 mat-vec accumulating; SIMP scale `E(xPhys_e)` applied per element in the mat-vec. Element order = mesh order; node colouring for the scatter is not used: the CPU twin scatters per thread into private buffers summed in fixed order (deterministic).                                                                |
| D5  | **Solver**: PCG, relative residual 1e-10 (same as TR-TOP-04), Jacobi preconditioner in U1; smoothed-aggregation AMG preconditioner in U3 (geometric multigrid does not apply). Warm start from the previous iteration's displacement (the voxel path's rule).                                                                                                                                                                                                                                                                                                            |
| D6  | **Density filter on centroids**: cone weights `w_ij = max(0, r −                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | c_i − c_j | )`, volume weighted `x̃_i = Σ w_ij v_j x_j / Σ w_ij v_j`(Bourdin / Bruns–Tortorelli form for non-uniform elements); neighbour lists from a uniform hash grid of cell size r, built once, sorted by element index (deterministic sums). Sensitivity filter: the same weights with the Sigmund 2001 form divided by`max(1e-3, x_i)`. Radius in document length units; default = 1.5 × the median element edge (named, `defaulted: true`). |
| D7  | **Volume is volume-weighted**: `V(x) = Σ v_e xPhys_e / Σ v_e` over the active design elements; OC bisection and MMA rows use it. A keep-in element is fixed at 1, a keep-out at `xmin` and both leave the design vector (they still count in `V`, as on the voxel path).                                                                                                                                                                                                                                                                                                 |
| D8  | **Regions on elements**: an element is keep-in / keep-out when its centroid is inside the region (box, entity via the kernel tessellation ray-parity test of TR-TOP-02, target = elements with a face in the 05 face set plus `depthLayers` element layers, default 1). Loads / supports are the 05 sets as they are (protectLoadSupport marks the elements touching them keep-in, the voxel rule).                                                                                                                                                                      |
| D9  | **Manufacturing in U1**: symmetry and extrusion refused on a mesh study (`TOP_MANUFACTURING_UNSUPPORTED`); `minMemberSize` maps to the filter radius as on the voxel path. Symmetry by mirrored-element pairing (nearest mirrored centroid within 0.25 × the local edge, else refused) and extrusion by column binning are U3.                                                                                                                                                                                                                                           |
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
| `set_topology_settings`              | refuses `manufacturing.symmetry` / `extrusion` on a mesh study (`TOP_MANUFACTURING_UNSUPPORTED`, U1).                                                                                                                                                                                                                                                                                       |
| `topology_solve` ✱                   | builds `job.json` with `discretization: "mesh"`, the element blocks of the design domain + the non-design blocks (fixed solid, D7), node coordinates in the analysis length unit, 05 load / support sets resolved to DOFs.                                                                                                                                                                  |
| `topology_report` / `check_topology` | report the mesh variant of `grid`; new check items below.                                                                                                                                                                                                                                                                                                                                   |

## 5. Native job contract (`llull-compute topopt`, `discretization: "mesh"`)

Inputs beside today's keys: `nodes` (f64 file `nodes.f64`, x y z per node), `elements` (`elements.u32`, 4 or 10 indices per element), `elementType`,
`designMask` (u8 per element: 0 fixed-solid, 1 design, 2 keep-in, 3 keep-out), loads as `{ dof, value }` lists per load case (face pressure and
gravity integrated by the host on the 05 faces / elements with the element shape functions, so the native side only sees nodal forces),
supports as fixed DOF lists. Outputs: today's `result.json` + `x.f32` / `xPhys.f32` per element. Refusals (`report.json` `refusal`): inverted or
zero-volume element (`NATIVE_JOB_INPUT` naming the element), element type not 4 / 10 nodes, DOF count above the cap.

## 6. Error and check codes (additions to §7.1)

| Code                            | Severity | When                                                                                                    | Remediation                                         |
| ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `TOP_MESH_MISSING`              | error    | mesh study on an analysis without a mesh / hash not in the store                                        | `fea_mesh`, then create the study                   |
| `TOP_MESH_UNSUPPORTED`          | error    | element types other than C3D4 / C3D10 in the design domain                                              | mesh the domain with tets or use a voxel study      |
| `TOP_MESH_STALE`                | error    | the study's mesh is not the analysis's current mesh                                                     | `set_topology_settings` → re-create on the new mesh |
| `TOP_MESH_TOO_LARGE`            | error    | DOFs above the mesh cap (§7)                                                                            | coarser mesh, voxel study                           |
| `TOP_MANUFACTURING_UNSUPPORTED` | error    | symmetry / extrusion on a mesh study (U1)                                                               | voxel study, or wait for U3                         |
| `TOP_MESH_GRADED`               | warning  | max / min element volume > 1000 in the design domain (filter radius spans ≪ 1 element in the fine zone) | raise the radius or grade less                      |

## 7. Budgets (provisional until measured, the voxel rule)

Cap on DOFs: 1.5e6 (C3D4) / 1.5e6 (C3D10) on the CPU twin, named `TOP_MESH_DOF_CAP`, set from the U1 measurement (target: 200 k-DOF C3D10
bracket, 100 iterations under 10 min on 8 threads). Element-matrix cache memory ≤ 1 GB at the cap (C3D10: 465 × 4 B × elements). Filter neighbour
lists capped at 64 neighbours per element (beyond: the radius is reduced locally and `TOP_FILTER_CLIPPED` warns with the count).

## 8. Validation (VC-TOP-U\*)

| Id         | Check                                                                                                                                                                                                                            | Runs without ccx / Netgen                  |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| VC-TOP-U01 | Patch tests: C3D4 and C3D10 element stiffness reproduce a linear displacement field exactly (1e-12) and have six rigid-body zero eigenvalues.                                                                                    | yes (cargo test)                           |
| VC-TOP-U02 | Uniform density (x = 1) cantilever on a structured tet mesh (each hex split into 6 tets): tip deflection converges to Euler–Bernoulli + Timoshenko shear correction as h → 0 (C3D10 within 1 % at 4 elements through the depth). | yes                                        |
| VC-TOP-U03 | Sensitivities: dc/dx and dV/dx against central finite differences on a 50-element mesh (1e-6 relative), both filters.                                                                                                            | yes                                        |
| VC-TOP-U04 | Cross-check with the voxel path: 3D MBB / cantilever on the structured tet mesh of the voxel grid (6 tets per voxel) — final compliance within 5 % and volume-weighted IoU ≥ 0.85 of the thresholded fields.                     | yes                                        |
| VC-TOP-U05 | Mesh independence: same cantilever at two mesh sizes, compliance within 5 %.                                                                                                                                                     | yes                                        |
| VC-TOP-U06 | Determinism: two runs and 1 / 4 / 8 threads produce bit-identical `xPhys` and compliance; resume from a checkpoint is bit for bit (§15.6).                                                                                       | yes                                        |
| VC-TOP-U07 | Curved domain: a quarter-ring bracket meshed by `field_to_tets`; derived iso-surface is closed (watertight edge test) and lies within one element of the boundary on keep-in faces.                                              | yes                                        |
| VC-TOP-U08 | End to end with a Netgen mesh (fea_mesh → study → solve → record → report → suggest_rebuild).                                                                                                                                    | no: Netgen (server test, skips without it) |

## 9. Delivery

| M   | Content                                                                                                                                                                                                                                       | Cloud-buildable    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| U1  | `Discretization` trait in `llull-topopt` (voxel path unchanged bit for bit: MBB 60 × 20 MMA 203.1556703851201 / 138 it), C3D4 / C3D10 `ke`, EbE operator, Jacobi PCG, filter, job op, VC-U01..U06                                             | yes                |
| U2  | Core model + persistence (§3), command changes (§4), host transport (§5, loads integrated host side), record / report / check codes (§6), derived marching-tet iso-surface, VC-U07; `suggest_rebuild` / `compare_to_topology` on mesh studies | yes (VC-U08 skips) |
| U3  | SA-AMG preconditioner, symmetry pairing + extrusion columns, measured cap (§7), VC-U08 on a machine with Netgen                                                                                                                               | AMG yes; VC-U08 no |

## 10. Open questions

1. Nodal design variables (D2) give smoother boundaries but need a node-to-element projection in the sensitivity chain: V2, after U1 numbers.
2. Whether `fea_mesh` should offer a "design mesh" refinement control (finer in the design domain, coarser in fixed parts): 05 change, not here.
