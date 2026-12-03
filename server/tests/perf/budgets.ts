/**
 * THE binding performance budgets of llull (docs/decisions/PERF1-performance-budgets.md §3). Wall-clock milliseconds on the reference
 * machine; `npm run perf` fails when a scenario is over its budget. A budget is only ever lowered: raising one is an owner decision
 * recorded in PERF1. `baselineMs` is what the scenario cost before the PERF1 work (null = the scenario did not exist or was not measured).
 */

/** PERF1 §1: `instant` = direct manipulation (100 ms), `responsive` = a read or a refresh (1 s), `job` = llull's own share of a long run. */
type BudgetClass = 'instant' | 'responsive' | 'job';

interface Budget {
  readonly title: string;
  readonly class: BudgetClass;
  readonly budgetMs: number;
  readonly baselineMs: number | null;
}

const budget = (klass: BudgetClass, budgetMs: number, baselineMs: number | null, title: string): Budget => ({
  title,
  class: klass,
  budgetMs,
  baselineMs,
});

export const BUDGETS = {
  'fea.mesh.record': budget('responsive', 700, 1420, 'store + summarise + record a 47k C3D10 / 68k node mesh (fea_mesh after the mesher)'),
  'fea.solve.overhead': budget('job', 2000, 5300, 'fea_solve on that mesh without the solver process: deck, FRD read, store, record'),
  'fea.query.cold': budget('responsive', 700, 2100, 'first analysis_report of a process on the solved case (CLI --doc)'),
  'fea.query.analysis_report': budget('instant', 100, 1530, 'analysis_report again in the same process (desktop backend)'),
  'fea.query.fea_result_field': budget('instant', 100, 1345, 'fea_result_field at a point, same process'),
  'fea.query.describe_analysis': budget('instant', 100, 1318, 'describe_analysis, same process'),
  'fea.query.compute_margins': budget('responsive', 200, 2177, 'compute_margins over 68k nodes, same process'),
  'fea.query.check_analysis': budget('responsive', 300, 3782, 'check_analysis, same process'),
  'fea.map.nodal68k': budget(
    'job',
    2500,
    8860,
    'mapNodalField (TypeScript, no llull-compute) of a 68k-node C3D10 field onto the same mesh',
  ),
  'dynamics.simulate.servo_arms': budget('job', 6000, 10400, 'simulate_motion 10 s, 50 bodies / 40 joints / 40 speed motors'),
  'dynamics.simulate.closed_loops': budget(
    'job',
    9000,
    15600,
    'simulate_motion 2 s, 8 slider-cranks (24 bodies, 8 closed loops) at 600 rpm',
  ),
  'dynamics.clearance.cranks3': budget('job', 7000, 29000, 'check_motion_clearance, 63 pairs x 361 samples, native distance engine'),
  'dynamics.clearance.cranks3_ts': budget(
    'job',
    20000,
    39000,
    'check_motion_clearance, 63 pairs x 361 samples, TypeScript meshBvh (no native engine)',
  ),
  'explicit.run.hex10k': budget('job', 20000, 77000, 'explicit_run, 10 240 hex8, 1 206 cycles (native llull-compute, 4 threads)'),
  'thermal.viewfactor.reciprocal3k': budget(
    'job',
    3000,
    24300,
    "compute_view_factors integration='reciprocal', closed 3 072-facet cube cavity, native llull-compute (before: the full rule)",
  ),
  'thermal.viewfactor.reciprocal3k_obstructed': budget(
    'job',
    5000,
    27900,
    "the same with obstruction and a baffle, integration='reciprocal' (before: the full rule)",
  ),
  'implicit.create.gyroid7m': budget(
    'job',
    20000,
    10170,
    'create_implicit_body, 7.3M-triangle gyroid sheet (124^3 grid, native field engine, mesh asset store)',
  ),
  'implicit.check.gyroid7m': budget('job', 4000, 5410, 'check_implicit of that body with wall and overhang limits, same process'),
  'implicit.properties.gyroid7m': budget('responsive', 1000, 1262, 'implicit_properties of that body, same process'),
  'document.command.draft20k': budget('instant', 100, null, 'draw_polyline + state hash on a 20 000-entity drawing'),
  'document.hash.mesh300k': budget('instant', 100, 780, 'state hash after a 300k-triangle mesh entity changed'),
  'document.save.incremental': budget('instant', 100, null, 'autosave text of a 20 000-entity document after one command'),
  'document.regenerate.late_edit': budget('responsive', 200, 1200, 'edit_step_params on the last of 2 000 steps'),
  'document.query.find_entities_bbox2450': budget(
    'responsive',
    200,
    1914,
    'find_entities nearPoint over 2 450 kernel-backed extrusions on the native kernel, repeated in the same process (the backend host memoizes evaluate and shapeBounds)',
  ),
  'document.export.svg20k': budget('responsive', 400, 2100, 'export_svg of 20 000 2D entities'),
  'document.export.dxf20k': budget('responsive', 600, 3600, 'export_dxf of 20 000 2D entities'),
  'mesh.import.stl1m': budget('job', 3000, 6300, 'import_mesh_file of a 1M-triangle binary STL through the mesh asset store (fileKey)'),
  // provisional, reset from a quiet machine (measured at load 5-8 only). The first-frame budget sits above the 300 ms the per-frame job path
  // took, so it guards no regression yet: it only bounds the process start.
  'render.view.native1280_first': budget(
    'responsive',
    500,
    300,
    "render_view renderer='native' 1280 x 720, 36 parts: the first frame of a host (raster process start included)",
  ),
  'render.view.native1280_warm': budget(
    'responsive',
    300,
    300,
    "render_view renderer='native' 1280 x 720, 36 parts, on the running raster process",
  ),
  'render.view.presentation1280_warm': budget(
    'responsive',
    300,
    null,
    "render_view look 'presentation' renderer='native' (CPU twin) 1280 x 720, 36 parts, 2x supersampled, on the running raster process",
  ),
  'mesh.import.obj1m': budget('job', 3000, 4400, 'import_mesh_file of a 1M-triangle OBJ through the mesh asset store (fileKey)'),
  'render.realistic.first256': budget(
    'job',
    1000,
    null,
    'render_realistic of the balls-uniform reference scene at 256 x 256, 16 samples: scene build, job files, native process start',
  ),
  'render.realistic.instances1m': budget(
    'job',
    7000,
    null,
    'add_instance_array of 1,000,000 box members + render_realistic 256 x 256, 4 samples (two-level BVH, no expansion)',
  ),
  // the guard counts the array members first (sceneGeometry arraysSurelyOverBudget) and refuses before placing any: 7 ms measured
  'render.realistic.refuse_too_large': budget(
    'instant',
    100,
    null,
    'render_realistic refusing 8,000,001 placed parts (RENDER_SCENE_TOO_LARGE)',
  ),
  'render.realistic.texture_budget': budget(
    'instant',
    100,
    null,
    'import_texture of 16 x 8192^2 PNGs (4 GiB decoded): 4 accepted, 12 refused TEXTURE_BUDGET_EXCEEDED',
  ),
  'design.eval.list100k': budget(
    'instant',
    100,
    null,
    'apply_design: a 100,000-item list (comprehension + each, summed) feeding one add_box',
  ),
  'design.eval.budget_refusal': budget(
    'responsive',
    1000,
    null,
    'apply_design of a design that needs more than the run budget (10,000,000 steps): refused DESIGN_EVAL_LIMIT',
  ),
  // Above the 1 s `responsive` ceiling: the 2 s of spec 11 §9, an owner-approved exception (2026-12-01) recorded in PERF1 §3.
  'plant.s3d.check_cold': budget(
    'responsive',
    2000,
    2300,
    'first check_s3d_export (all routes, L0-L3) of a 20 000-object plant just loaded: 5 000 members, 15 000 pipes in 2 000 lines',
  ),
  'plant.s3d.check': budget('responsive', 400, 400, 'check_s3d_export again on that document, same process'),
  // Spec S3P TECHNICAL_SPEC 9: refresh_drawings on 200 drawings, content hash only.
  'plant.drawings.refresh200': budget(
    'job',
    2000,
    null,
    'refresh_drawings of 200 volume drawings over a pump / drum scene (content hashes only, no svg)',
  ),
  'plant.drawings.create_heavy_ts': budget(
    'job',
    30000,
    152000,
    'create_volume_drawings (plan + elevation, A0) of a 25-vessel field (about 2.5M display triangles) beside a piped, supported rack, traced in TypeScript (no native binary)',
  ),
  'plant.drawings.export_heavy_ts': budget('job', 30000, 147000, 'export_volume_drawing (svg) of that drawing, traced in TypeScript'),
  'plant.drawings.create_heavy': budget(
    'job',
    6000,
    152000,
    'the same create_volume_drawings with the native hidden-line tracer (llull-compute hlr): 2.8 s measured',
  ),
  'plant.drawings.export_heavy': budget('job', 6000, 147000, 'the same export_volume_drawing with the native tracer: 2.2 s measured'),
  // S3P-PRJ-09 (TECHNICAL_SPEC S3P §9): a 100 000-object plant (50 000 members, 45 000 legacy pipes, 5 000 equipment boxes); `LLULL_SCALE_OBJECTS=1000000` reports the same paths on a million.
  'plant.scale.load': budget(
    'job',
    14000,
    null,
    'deserializeDocument of a saved 100 000-object plant (33 MB): validation and re-derivation of every display body',
  ),
  'plant.scale.todo_list': budget('job', 3000, 1100, 'todo_list on the loaded 100 000-object plant, cold (spec S3P §9: <= 3 s)'),
  'plant.scale.interference': budget(
    'job',
    10000,
    47700,
    'run_interference_check on the loaded 100 000-object plant (spec S3P §9: <= 10 s); the equipment-zone scan was 41 s at 20 000 objects before its BVH, the slab scan 6 s',
  ),
  'plant.scale.export_ifc': budget('job', 4000, 2100, 'export_ifc of 100 000 building elements (1.6 M STEP entities)'),
  'plant.scale.refresh_drawings': budget(
    'job',
    3000,
    2600,
    'refresh_drawings of 200 volume drawings on the 100 000-object plant, cold (spec S3P §9: 2 s for the 200-drawing scene; the object catalog read of 100 000 objects is 1.2 s of it)',
  ),
  'plant.scale.todo_list_drawings': budget(
    'job',
    5000,
    4500,
    'todo_list on that plant with 200 volume drawings, cold (the drawings provider reads the catalog once)',
  ),
  // S3P-FU2: update_from_electrical_reference of 8 000 cables (type, to) and 8 000 instruments (loop) against reference rows that all differ.
  'plant.electrical.reference_update_8k': budget(
    'job',
    3000,
    19000,
    'update_from_electrical_reference, 8 000 cables and 8 000 instruments, one call each',
  ),
} as const satisfies Record<string, Budget>;

export type BudgetId = keyof typeof BUDGETS;

interface MemoryBudget {
  readonly title: string;
  /** Ceiling in MiB (not scaled by the machine factor); lowered only, like the time budgets. */
  readonly budgetMiB: number;
}

/** Peak memory ceilings (PERF1 §3, RV1 §7 V4): native = peak RSS of the llull-compute job, host = growth of the Node process's max RSS. */
export const MEMORY_BUDGETS = {
  // S3P-PRJ-09: heap held by the loaded 100 000-object plant (50 000 members, 45 000 pipes, 5 000 equipment boxes): 4.8 KB per object (460 MiB), about 70 % of it the display meshes (core MeshData arrays) of the derived bodies.
  'plant.scale.heap100k': { title: 'heapUsed (after gc) held by deserializeDocument of the 100 000-object plant', budgetMiB: 600 },
  'render.realistic.instances1m.native': { title: 'llull-compute pathtrace peak RSS, 1,000,000 instances at 256 x 256', budgetMiB: 400 },
  'render.realistic.instances1m.host': { title: 'host max-RSS growth building and sending that scene', budgetMiB: 450 },
  // refused before any member is placed: 0 MiB measured
  'render.realistic.refuse_too_large.host': { title: 'host max-RSS growth while refusing 8,000,001 placed parts', budgetMiB: 64 },
} as const satisfies Record<string, MemoryBudget>;

export type MemoryBudgetId = keyof typeof MEMORY_BUDGETS;
