# Gap 06 STA — Plant structures and access: technical specification

Companion of [FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md). Laws: `.claude/rules/architecture.md` (L1–L10). Agent-first
requirements: [`../../aerospace/AGENT_FIRST.md`](../../aerospace/AGENT_FIRST.md). Validation:
[`validation/README.md`](validation/README.md).

## 1. Current state in llull (2026-10-18)

The building model lives in core: `packages/core/src/model/building.ts` holds `BimCategory`, `BuildingModel` and the
element interfaces. The `building` plugin (`packages/domain-aec/src/building/`) owns its evaluation (element →
entities), validation, IFC / DXF export, plans and takeoff. The `industrial` plugin (`packages/domain-aec/src/industrial/`,
toolset `building`) adds steel and plant commands to the same element bag.

| Capability | Where | Relevant limits for this gap |
| ---------- | ----- | ---------------------------- |
| Steel catalogue: IPE, HEA, HEB, UPN, C, SHS, RHS, CHS (incl. 48.3 × 3.2 handrail tube), L | `packages/domain-aec/src/steel/profiles.ts` (`findProfile`, `profileOutline`, kg/m, paint perimeter) | no flats (toe plate, stair stringer flat bars), no gratings, no rungs (solid round bar) |
| Steel member `add_steel_member`, `update_steel_member`; roles column, rafter, beam, brace, purlin, rail, crane | `industrial/framing/memberSteelCommands.ts`; `SteelMemberElement` | no roles for stringer, post, rung, strut, bracket; no fireproofing attribute |
| Grid framing `add_grid_columns`, `add_grid_beams` (`topOffset` e.g. minus grating thickness), `add_grid_bracing` | `industrial/framing/gridFramingCommands.ts` | a pipe rack is built by hand from these (docs/INDUSTRIAL.md "pipe-rack bent") |
| Portal-frame hall generator | `industrial/portal/*` | pattern for a one-step generator that composes members (reused for `add_pipe_rack`) |
| Steel verification `check_steel_members` (EN 1993-1-1: sections, buckling, moment frames with rigid joints, bracing, floors with `floorDeadLoad` 0.5 kN/m² "gratings" and `imposedLoad` 5 kN/m² on **slabs**) | `industrial/steelDesign/steelMembersCheck.ts`, `steelAreaLoads.ts` | gratings exist only as `add_slab` floors; no platform live load except via slabs |
| Floors / gratings modelled as slabs; `add_equipment_openings` cuts every floor / grating an equipment passes through | `building/elements/structure.ts` (`add_slab`), `industrial/equipment/equipmentOpenings.ts` | no bearing-bar direction, no span check, no grating mass |
| Concrete stair `add_stair`: waist slab, N risers default level height ÷ 175 mm, tread 280, one landing (straight / quarter / half turn), Blondel 2R + G reported (600–650 "comfortable"), headroom note | `building/elements/structure.ts` lines ≈ 410–520, `building/geometry/stairGeometry.ts`, `building/drawings/planStairs.ts`, `building/exchange/ifcStairExport.ts` (`IFCSTAIR`, `IFCSTAIRFLIGHT`) | climbs exactly one level from its base; no steel stringer stair; no railing; no rule check beyond the summary text |
| Equipment `add_equipment` with `shape: vertical_vessel / horizontal_vessel`, clearance zone, weight | `industrial/equipment/equipment.ts`, `EquipmentElement` | vessel = cylinder inscribed in `size`; no nozzles / manways (03 EQP) |
| Pipes, pipe supports, cable trays | `industrial/piping/*` | no valves (02 RTE), so no operating points |
| Clashes, incl. stairs through floors without a well | `industrial/clash/clash.ts`, `clashSlabs.ts` | new access elements must join the clash sets |
| IFC export of building / industrial elements | `building/exchange/ifcBuild.ts`, `ifcIndustrialExport.ts`, `ifcStairExport.ts` | no `IfcRailing`, no ladder (`IfcStair` LADDER), no grating plate |
| Takeoff, schedules, plan / elevation sheets, DXF | `building/quantities/*`, `building/drawings/*`, `building/exchange/dxfExport.ts` | no access lines |
| Generic sweep (the description mentions handrails) | `packages/core/src/commands/solids/sweep.ts` | a free solid, not a BIM element; not checked |

So llull has **no** grating object, platform, ladder, railing, steel stair, pipe-rack generator, access rule table,
access / reachability check, or fireproofing. Nothing in `packages/` mentions ladders, guardrails or fireproofing (grep,
2026-10-18).

## 2. Target architecture

- **New plugin `plantStructures`** in `packages/domain-aec/src/plantStructures/`, MCP toolset **`plant_structures`**,
  installed by `src/app/plugins.ts` `installDefaultPlugins()` (L10). It uses the shared building model, like
  `industrial` does. Its elements live in `BuildingModel.elements` and are evaluated by the building document
  extension through an evaluator table, so the plugin adds a branch per new category and not a `switch` in every
  caller (C6).
- **Core change, minimal and type-only:** new members of the `BimCategory` union and new element interfaces in
  `packages/core/src/model/building.ts` (the model layer already holds every building element type). There is no new
  core command and no core import of the plugin. This is the same pattern as `pipeSupport` / `tray` / `plate`.
- **Composition (L10):** generators call existing commands through `ctx.registry` / `execute`
  (`add_grid_line`, `add_steel_member`, `add_grid_bracing`, `add_slab_opening`) where an existing element type
  fits. They create new elements only for objects that have no existing type (grating, railing, ladder, steel stair,
  assembly). The whole generator is **one** mutating command, so it is one feature step and one undo (L8).
- **Assemblies and derivation guards (L8):** a platform, circular platform or pipe rack is an `assembly` element that
  stores its parameters and the ids of its parts. Parts carry `assemblyId`. A derivation guard refuses direct edits of
  a part (`CMD_DERIVED_GEOMETRY`); the agent edits the assembly (`update_platform`, `update_pipe_rack`), which
  regenerates its parts with step-scoped ids.
- **Rules as data (AF-30):** `plantStructures/rules/*.ts` are typed tables generated once from
  `validation/data/access_rules.json` (same ids, grade, clause, source). Check commands read rows by id and never use a
  literal limit. Project rulesets are a plugin `DocumentExtension` slice (`plantRules`), validated on load.
- **No kernel needed (L9):** all geometry is prisms, sweeps and annular sectors built with
  `domain-aec/src/shared/mesh.ts` (`prismMesh`, `sweepMesh`), as the industrial evaluators do today. The kernel is
  used only by the existing optional exact export paths.
- **Purity (L3):** every command returns a new document. Check commands are queries (`data`, document unchanged).

```
packages/domain-aec/src/plantStructures/
  plugin.ts                  CadPlugin { name: 'plantStructures', toolset: 'plant_structures', commands, guards, document }
  catalog.ts                 command list
  codes.ts                   STA_* error / finding codes (§7)
  rules/ruleTable.ts         AccessRule type, lookup, grade -> severity policy
  rules/iso14122.ts          rows ISO-* (generated from access_rules.json, source ids kept)
  rules/osha1910.ts          rows OSHA-*
  rules/projectRules.ts      DocumentExtension slice: project rulesets (FR-STA-13)
  grating/gratingTypes.ts    catalogue (NAAMM 19-W-4 family from bar geometry; metric types flagged unverified)
  grating/gratingSpan.ts     U / C / D closed forms, span detection on supports
  grating/gratingCommands.ts add_grating, update_grating, list_grating_types, check_grating
  railing/railingLayout.ts   posts along a polyline, corners, openings, gates, toe plate
  railing/railingCommands.ts add_railing, update_railing
  ladder/ladderLayout.ts     rungs, stiles, cage hoops / bars, landings, exit geometry
  ladder/ladderCommands.ts   add_ladder, update_ladder
  stair/steelStairLayout.ts  riser count, stringers, treads, landings
  stair/steelStairCommands.ts add_steel_stair, update_steel_stair
  platform/platformLayout.ts polygon platform framing + grating segmentation
  platform/circularPlatform.ts annular sector, brackets, segment split
  platform/platformCommands.ts add_platform, add_circular_platform, update_platform, platform_takeoff
  rack/pipeRackLayout.ts     stations, bents, tiers, struts, bracing bays
  rack/pipeRackCommands.ts   add_pipe_rack, update_pipe_rack
  fireproofing/*             set_fireproofing, fireproofing_takeoff (V1)
  access/accessGraph.ts      walking surfaces, connectors, BFS from grade
  access/accessChecks.ts     per-element rule evaluation -> findings
  access/checkAccess.ts      check_access command
  access/reachability.ts     check_reachability command
  evaluate/*.ts              element -> entities (one file per category)
  exchange/ifcAccessExport.ts IfcRailing / IfcStair LADDER / IfcPlate GRATING / IfcMember roles
```

Every file stays under 500 lines (C6). The existing `industrial` and `building` plugins are extended only at their
evaluator / IFC / takeoff dispatch tables (one registration line per category).

## 3. Data model

Additions to `packages/core/src/model/building.ts` (all optional fields, so documents without them need no migration;
the document version is unchanged):

```ts
export type BimCategory = /* existing */ | 'grating' | 'railing' | 'ladder' | 'steelStair' | 'assembly';

export type MemberRole = /* existing */ | 'stringer' | 'post' | 'strut' | 'bracket';

/** Walking surface of open-bar grating, top at level elevation + `topOffset`. */
export interface GratingElement extends LevelElementBase {
  readonly category: 'grating';
  boundary: Vec2[];                 // plan polygon (≥ 3), or an annular sector discretised by the generator
  openings?: Vec2[][];
  topOffset: number;                // document units
  gratingType: string;              // catalogue key, e.g. "19-W-4 1-1/4x3/16"
  bearingBarAngle: number;          // plan radians; bars span between supports in this direction
  supportIds: [string[], string[]]; // members it bears on, one list per side (end-to-end members share a side; resolved by add_grating)
  assemblyId?: string;
}

export interface RailingElement extends LevelElementBase {
  readonly category: 'railing';
  path: Vec3[];                     // top-of-walking-surface line, level-relative z
  height: number;                   // top of handrail above the path
  kneeRails: number;                // intermediate rails, equally spaced
  toePlate: number;                 // toe-plate height, 0 = none
  postProfile: string; railProfile: string;
  postSpacingMax: number;
  openings?: { from: number; to: number; gate: boolean }[];   // distances along the path
  role: 'guardrail' | 'handrail';
  hostId?: string;                  // platform / grating / stair it follows
  assemblyId?: string;
}

export type LadderFallProtection = 'none' | 'cage' | 'ladder_safety_system' | 'pfas';

export interface LadderElement extends LevelElementBase {
  readonly category: 'ladder';
  base: Vec3;                       // middle of the ladder at the departure level, level-relative
  facing: number;                   // plan radians: direction the climber faces
  climbHeight: number;
  clearWidth: number;
  rungPitch: number;                // resolved, uniform
  rungCount: number;
  exit: 'through' | 'side_step';
  fallProtection: LadderFallProtection;
  cage?: { startHeight: number; hoopSpacing: number; diameter: number; bars: number };
  landings?: number[];              // heights of intermediate landings / rest platforms
  railExtension: number;            // stile / grab-bar extension above the arrival level
  backClearance: number;            // rung centreline to nearest object behind (measured at creation)
  installedOn: string;              // ISO date; drives OSHA 1910.28(b)(9)
  arrivalSurfaceId?: string;        // grating / slab / platform reached
}

export interface SteelStairElement extends LevelElementBase {
  readonly category: 'steelStair';
  start: Vec3; angle: number; rise: number; width: number;
  riserCount: number; riserHeight: number; going: number;
  stringerProfile: string;
  tread: { kind: 'grating'; gratingType: string } | { kind: 'checker_plate'; thickness: number };
  landings: { afterRiser: number; length: number }[];
  railingIds: string[];
  fromSurfaceId?: string; toSurfaceId?: string;
}

export type AssemblyKind = 'platform' | 'circular_platform' | 'pipe_rack' | 'table_top';

export interface AssemblyElement extends LevelElementBase {
  readonly category: 'assembly';
  kind: AssemblyKind;
  params: Record<string, unknown>;  // the validated generator params, replayed by update_*
  partIds: string[];
  hostId?: string;                  // equipment id for a circular platform
}

export interface FireproofingSpec {          // V1, on SteelMemberElement.fireproofing?
  type: 'cementitious' | 'intumescent';
  method: 'boxed' | 'contour';
  thickness: number;                         // document units
  rating: string;                            // free label, e.g. "UL 1709 2 h", never defaulted
  fromZ: number; toZ: number;                // level-relative extent along the member
  zoneId?: string; source: string;           // where the extent came from (project document)
}
```

Plugin document slice (`DocumentExtension`, FR-STA-13):
`plantRules?: { version: string; rulesets: Record<string, AccessRuleRow[]> }`. It holds project rulesets only; the
built-in ISO / OSHA tables ship with the code and are pinned by `RULE_TABLE_VERSION` (`2026-10-18`), which every finding
reports.

## 4. Commands

All commands are in toolset `plant_structures`. Geometry params are in document units, and every description states
this (AF-04). Angles in radians carry the suffix `Deg` when the param is in degrees. Query commands return `data` and
leave the document unchanged.

| Command | Kind | Params sketch | `@affects` / `@invariant` / `@failure` |
| ------- | ---- | ------------- | -------------------------------------- |
| `list_grating_types` | query | `{ standard?: 'naamm_mbg_531', query? }` (the metric catalogue is not in the MVP, Q3) | data: rows with bar geometry, kg/m², section values per metre, `verified`, mass source (built, M2) |
| `add_grating` | mutating | `{ boundary? \| bounds?, supportedBy: 'beams' \| memberIds[], gratingType, bearingBarDirection: [x,y], topOffset?, thickness?, levelId? }` (built, M2; `thickness` must equal the bar depth) | @affects 1 grating per support bay; @invariant top = level + topOffset, panels split at supports; @failure unknown type `STA_GRATING_TYPE_UNKNOWN`, no support under an edge `STA_NO_SUPPORT_FOUND`, polygon invalid `STA_INVALID_GEOMETRY` |
| `check_grating` | query | `{ ids?, uniformLoadKPa, concentratedLoadKNPerM?, deflectionLimitMm \| deflectionRatio, spanBasis? }` (no defaults: AF-31; built, M2) | data.panels[]: spanMm, allowableUniformKPa, allowableConcentratedKNPerM, deflectionMm, utilisation, findings |
| `add_railing` | mutating | `{ path? \| hostId + edges (+ opening?), height?, kneeRails?, toePlate?, postProfile?, railProfile?, postSpacingMax?, openings?, role?, rulesets?, levelId? }` (built, M3) | @affects 1 railing + posts / rails / toe plate entities; @invariant posts at ends and corners, equal spacing ≤ max; @failure path < 2 points, opening outside the path |
| `add_ladder` | mutating | `{ base, climbHeight? \| attachTo, facing, clearWidth?, rungPitch? \| rungPitchMax?, exit?, fallProtection?, installedOn?, rulesets? }` | @affects 1 ladder (+ gate in the host railing); @invariant uniform pitch; cage / landings placed per the active rulesets; @failure no arrival surface `STA_NO_ARRIVAL_SURFACE`, pitch infeasible for every ruleset `STA_LADDER_PITCH_INFEASIBLE` (built, M4; `facing` is a plan vector, §13.6) |
| `add_steel_stair` | mutating | `{ start, angle, rise \| toSurfaceId, width?, riserMax, going, stringerProfile?, tread?, landingEvery? \| landings?, railings?: 'none' \| 'left' \| 'right' \| 'both', railingHeight?, rulesets? }` | @affects 1 steelStair + 2 stringer members + treads + railings; @invariant equal risers, n = ceil(rise / riserMax); @failure riserMax / going ≤ 0, rise > 30 m |
| `add_platform` | mutating | `{ boundary, elevation, framing?: { profile, maxSpacing } \| 'existing', gratingType, bearingBarDirection, railing?: { edges: 'all' \| number[], height, … }, imposedLoadKPa? }` | @affects 1 assembly + beams + gratings + railings; @failure overlap with another platform at the same elevation `STA_PLATFORM_OVERLAP` |
| `add_circular_platform` | mutating | `{ equipmentId, elevation, startAngleDeg, sweepDeg, gap, width, gratingType?, bracketProfile?, bracketSpacingMax?, railing?: { edges: ('outer' \| 'inner' \| 'ends')[], height, postSpacingMax, kneeRails, toePlate } }` | @affects 1 assembly + brackets (members role bracket) + grating segments + railings; @invariant ri = OD/2 + gap; follows the vessel; @failure equipment not a vertical vessel `STA_EQUIPMENT_NOT_VESSEL`, elevation outside the shell height `STA_OUTSIDE_SHELL` |
| `update_platform` | mutating | `{ assemblyId, …any generator param }` | regenerates parts with step-scoped ids |
| `platform_takeoff` | query | `{ ids? }` | data.platforms[]: areas, radii, arcs, grating mass, railing length, posts, brackets, steel kg |
| `add_pipe_rack` | mutating | `{ origin, direction, length \| stations[], bentSpacing, width \| baysAcross[], tiers[], columnProfile, tierBeamProfile, strutProfile?, struts?: 'every_tier' \| 'top' \| 'none', bracingBays?, bracingProfile?, baseFixity?, walkway?: { tier, side, width, gratingType }, gridPrefix? }` | @affects grid lines + members + 1 assembly; @invariant tier beams have rigid joints to columns (moment frames for `check_steel_members`), struts pinned; @failure bentSpacing ≤ 0 or > length `STA_RACK_SPACING`, tiers not ascending `STA_RACK_TIERS` (built M7, §13.9: no grid lines, no walkway, bracing codes `STA_RACK_BRACING`) |
| `update_pipe_rack` | mutating | `{ assemblyId, … }` | regenerate (built M7, §13.9; ids follow the member labels) |
| `check_access` | query | `{ ids?, rulesets: ('iso_14122' \| 'osha_1910' \| string)[], edgeDropThresholdMm?, edgeDropSource?, include?: ('ladders' \| 'stairs' \| 'railings' \| 'platforms' \| 'edges')[] }` | data: { verdict, findings[], byId, ruleTableVersion, reviewRequired: true, unverifiedRulesUsed[] } |
| `check_reachability` | query | `{ targets: { tag, kind, point }[] \| targetsFrom?: 'valves' \| 'instruments' (V1), operatingHeightMm: { min, max, source }, maxHorizontalReachMm, gradeIsWalkable? }` | data.targets[]: surfaceId, heightAboveSurfaceMm, reachMm, route[], ok, findings (built M8, §13.10: `targetsFrom` is `valves` only; `access_graph`, `export_access_plan` and the schedule kind `access` were added) |
| `list_access_rules` | query | `{ ruleset?, grade? }` | the active rows with source and grade |
| `set_fireproofing` (V1) | mutating | `{ memberIds \| zone: { equipmentIds, radiusMm, heightMm, source }, type, method, thicknessMm, rating }` | @affects members' `fireproofing`; @failure zone without `source` refused `STA_FIREPROOF_ZONE_UNDEFINED` |
| `fireproofing_takeoff` (V1) | query | `{ ids? }` | data: per member area m², volume m³, totals |

`update_grating { ids, gratingType }` (M2) and `update_railing { id, … }` (M3) were added because the remediation of the findings names them. `update_platform` is built in M6 as `update_access_platform` (§13.8: the steel platform commands carry the `access` infix because the civil earthworks `add_platform` already exists: `add_access_platform`, `add_circular_access_platform`, `update_access_platform`, `access_platform_takeoff`); the other `update_*` stay with their milestones (`update_ladder` and `update_steel_stair` since §13.11).

The existing commands are extended, not duplicated:

- `quantity_takeoff`: lines `grating.<type>.m2/kg/ea`, `railing.rail.m`, `railing.post.ea`, `railing.toe-plate.m`, `railing.gate.ea`, `railing.steel.kg` (keys are `<group>.<material>.<unit>`, so the spec's `railing.m` became `railing.rail.m`; built M2 / M3), `ladder.rung.ea`, `ladder.cage.m`,
  `fireproofing.m2/m3`.
- `building_schedule`: kinds `grating`, `railing` (built), `ladder`, `stair_steel`, `platform`.
- `check_steel_members`: gratings contribute `floorDeadLoad` from the type's kg/m², and `platform.imposedLoadKPa`
  replaces the slab-only floor load.
- `check_clashes`: adds the new categories.
- `add_equipment_openings`: also cuts gratings.

Example skeleton (shape only):

```ts
/**
 * @affects creates 1 ladder element (stiles, rungs, cage hoops and bars as entities on layer S-LADR) and a gate in the host railing
 * @invariant rungs equally spaced; spaces = ceil(climbHeight / pitchMax); rungCount = spaces - 1
 * @failure no arrival surface within 50 mm of base z + climbHeight -> STA_NO_ARRIVAL_SURFACE; infeasible pitch -> STA_LADDER_PITCH_INFEASIBLE
 */
export const addLadder = defineCommand({
  name: 'add_ladder',
  description: 'Add a fixed vertical ladder … units: document units; rungPitchMax default = the largest pitch every active ruleset allows (ISO 300 mm) …',
  params: z.object({ base: vec3('…'), climbHeight: z.number().positive().optional(), /* … */ }),
  run: (doc, params, ctx): CommandResult => { /* pure: resolve -> layout -> new element */ },
});
```

## 5. Algorithms

### 5.1 Ladder (VC-STA-01..03)

- Pitch: the set allowed by the active rulesets is `[max(min_i), min(max_i)]`. ISO ∩ OSHA = [254.0, 300] mm.
  `spaces = ceil(H / pMax)`, `pitch = H / spaces`. If `pitch < pMin`, the pitch is infeasible
  (`STA_LADDER_PITCH_INFEASIBLE`) and the agent must change H or a ruleset. The arrival level counts as the last
  step, so `rungs = spaces − 1`. An explicit `rungPitch` is kept and only checked.
- Fall protection, in order:
  1. ISO: `H ≥ 3000` needs `cage` or `ladder_safety_system`.
  2. OSHA: `H > 7315.2` needs `ladder_safety_system` or `pfas` when `installedOn ≥ 2018-11-19`. Before that date a cage
     warns `STA_LADDER_CAGE_RETROFIT` with the 2036-11-18 date, which is under proposed repeal [S6].
  3. A cage starts at `startHeight` (default = ISO min 2200 mm). It runs to `railExtension` above the arrival.
  4. Hoops are at ≤ `hoopSpacing`. The default 1500 mm comes from a B row, so the generator uses it as a named default
     and the check only warns on it.
- Landings: caged sections are offset and landed every ≤ 15 240 mm (OSHA 50 ft, A). Ladders with LSS / PFAS rest every
  ≤ 45 720 mm (B). The ISO flight rule is C and is not applied. Landings are generated only when the ruleset requires
  them.
- Geometry: two flat-bar stiles (new catalogue family `FL`, e.g. FL70x10), solid round rungs (new family `RD`, e.g.
  RD20), cage hoops as flat-bar arcs, and vertical bars. The exit `through` passes between the extended stiles;
  `side_step` offsets the ladder from the edge. Back clearance is measured by ray-casting from each rung centre against
  member / equipment / wall boxes, and the minimum is stored.

### 5.2 Steel stair (VC-STA-04)

- `n = ceil(rise / riserMax)`, `h = rise / n`, `treads = n − 1 − landings`, `run = treads · g + Σ landing lengths`,
  `pitch = atan(h / g)`, `blondel = 2h + g`.
- Landings are inserted after riser `k · ceil(n / (flights))` when `landingEvery` (rise) is given; the ISO 3000 mm
  flight rise is B, so it is a suggestion and a warning only.
- Stringers are members of role `stringer` from the first nosing line to the top, offset by half the width. Treads are
  grating or plate prisms between the stringers. Headroom is checked along the pitch line against slab / grating /
  member boxes above (ISO 2300 mm, B).

### 5.3 Railing (VC-STA-05)

- The path is split into straight segments; corners always get a post. For a segment of length L, posts =
  `ceil(L / sMax) + 1`, at equal spacing. Shared corner posts are counted once.
- Openings remove the rails between two end posts. `gate: true` adds a self-closing gate entity (the ladder exit).
- Knee rails are equally spaced: clear gap = `(height − toePlate − (k + 1) · railDepth) / (k + 1)` (the top rail counts: §13.5), compared with
  ISO-GRD-GAP. OSHA-GRD-MID is checked as the 19 in opening only: the "midway" position has no numeric tolerance in the rows and equal spacing places the midrail within (toe plate − rail depth) / 2 of mid-height (§13.5).
- Comparison: Bonsai centres the remainder (`floor(L / s) + 1`) [S24]. llull keeps end posts, which fabrication needs.

### 5.4 Grating span (VC-STA-06)

- Supports are members whose top flange lies within 10 mm below the grating underside and whose axis is
  perpendicular (± 5°) to the bearing bars. Members on one support line (axes within 5 mm along the bars) carry the edge together; their extents across the bars must cover the panel width within 10 mm, else the panel is refused. The span is the distance between consecutive support axes along the
  bearing-bar direction (clear span option: minus the flange width).
- Per 1 m (or 1 ft) width: `n = width / pitch`, `S = n t d² / 6`, `I = n t d³ / 12`.
  - Uniform: `U = 8 F S / L²` (per width).
  - Concentrated midspan line load: `C = 4 F S / L`.
  - Deflections: `5 w L⁴ / 384 E I` and `C L³ / 48 E I`.
  - F = 18 000 psi (124.1 MPa), E = 29 000 ksi (200 GPa) per the NAAMM steel tables (A via S20 / S21 agreement).
- Self-weight is excluded from the table U (NAAMM convention [S19]). `check_grating` adds it to the demand.
  Serrated bars use the reduced depth from the catalogue row.

### 5.5 Circular platform (VC-STA-07)

- `ri = OD / 2 + gap`, `ro = ri + width`. The sector runs from `startAngle` over `sweep`.
- Area `A = (θ / 2)(ro² − ri²)`. Outer arc `θ ro`, inner arc `θ ri`.
- Brackets: `nb = ceil(θ ro / sMax) + 1` radial cantilevers (role `bracket`) welded to clips on the shell at
  `OD / 2`. Grating segments lie between consecutive brackets. Each segment is a polygon (inner and outer arcs
  discretised at ≤ 5° chord deviation) with the bearing bars along the segment's mid-radius tangent.
- The railing follows the outer arc and, where requested, the ends.
- Associativity: the assembly stores `equipmentId`. A vessel move or resize re-derives ri, ro and the brackets.

### 5.6 Pipe rack (VC-STA-09)

- Stations are `0 … length` every `bentSpacing` (or explicit). Grid lines are `<prefix>1…` along and `<prefix>A/B…`
  across.
- Each bent has 2 (or `baysAcross + 1`) columns to the top tier and tier beams at each tier with `startJoint` /
  `endJoint: 'rigid'`.
- Struts are pinned and run per tier along both column lines. Bracing is `add_grid_bracing` in the column-line planes
  for `bracingBays`.
- Counts: bents `= length / s + 1`, columns `2 × bents`, tier beams `bents × tiers`, struts `2 × bays × tiers`.

### 5.7 Access graph and reachability (VC-STA-11)

- **Nodes.** The walking surfaces:
  - the grade (the lowest level's elevation, unbounded when `gradeIsWalkable`);
  - slabs with role floor;
  - gratings and platform assemblies, each a polygon at its top z.
- **Edges.**
  - A ladder links the surface containing its base (± 50 mm in z, plan distance ≤ 600 mm) to its arrival surface.
  - A stair links its bottom and top surfaces.
  - Two surfaces that touch in plan with |Δz| ≤ 20 mm are merged.
- **Search.** BFS from grade gives the route for every reachable surface.
- **Target.** For each target, the candidate surfaces are those whose polygon, offset by `maxHorizontalReachMm`,
  contains the target's plan point and whose z is at or below the target's z. The highest candidate is chosen, and
  `height = z_target − z_surface`.
- **Findings.** `STA_OPERATING_HEIGHT` when the height is outside `[min, max]`. `STA_REACH` when no surface is in reach.
  `STA_ACCESS_NO_EGRESS` when the surface is not connected to grade.
- **Complexity.** O(S log S + T log S) with an R-tree on the surface boxes.

### 5.8 Open edges

For every walking-surface boundary segment, the drop is the distance to the next surface below (ray at mid-edge and ends,
outward 100 mm). When the drop exceeds `edgeDropThresholdMm` and no railing, wall or adjacent surface covers the
segment (coverage ≥ 99 % of its length), the check reports `STA_EDGE_UNPROTECTED`. The threshold has no grade-A source,
so it must be given; without it the edge check is skipped with the warning `STA_EDGE_RULE_UNSET` (AF-31).

### 5.9 Fireproofing (V1, VC-STA-10)

- Boxed: area `= 2 (h + b) · L`, volume `= ((h + 2t)(b + 2t) − h b) · L`.
- Contour: area `= paint perimeter · L` (catalogue `perimeter`), volume `≈ perimeter · t · L`.
- L is the member length inside the zone. For a zone `{ equipmentIds, radius, height }` (explicit, with `source`),
  members are clipped to the union of vertical cylinders of that radius around each equipment footprint, from grade
  to `height`.

### 5.10 Rule evaluation and severities

`finding.severity = rule.grade === 'A' ? 'fail' : 'warn'` for limit breaches. B rules also add `STA_RULE_UNVERIFIED` with
the rule id, and C rows are never evaluated. A rule with `maxSeverity: 'warn'` (OSHA top rail above 45 in) is capped at
warn. Every finding carries `{ code, ruleId, ruleset, clause, severity, ids, measured: { value, unit }, limit: { min?,
max?, unit }, remediation, source }`. Comparisons use the original-unit limit converted exactly (`1 in = 25.4 mm`), with
a tolerance of 1e-6 mm.

## 6. Interop and persistence

- **Persistence:** new elements are plain JSON in `building.elements`. `validate.ts` gains per-category validators
  (finite numbers, profile known, rulesets known). Derived entities are regenerated on load (`derivedEntityIds`).
- **IFC 4 / 4.3** (`ifcAccessExport.ts`):

  | llull element | IFC entity | Predefined type / notes |
  | ------------- | ---------- | ----------------------- |
  | ladder | `IfcStair` | `.LADDER.`, aggregating `IfcMember` `.STRINGER.` stiles and `.MEMBER.` rungs (ObjectType RUNG) |
  | railing | `IfcRailing` | `.GUARDRAIL.` (platform) / `.HANDRAIL.` (stair side), posts `IfcMember` `.POST.` |
  | grating | `IfcPlate` | `.USERDEFINED.`, ObjectType GRATING, plus `Pset` with type, bearing-bar angle and kg/m² |
  | stair landing | `IfcSlab` | `.LANDING.` |
  | steel stair | `IfcStair` | type by layout, with `IfcStairFlight` `.STRAIGHT.` and stringers `IfcMember` `.STRINGER.` |
  | rack strut | `IfcMember` | `.STRUT.` |
  | platform / rack | `IfcElementAssembly` | aggregates its parts |

  All enum strings are present in `validation/data/ifc4x3_enums/*.md` [S23]. IFC 4.3 process export is shared with
  08 DAT.
- **DXF / sheets:** plan symbols are a ladder (rectangle + rungs), a stair arrow with "UP n R", a grating hatch with the
  bearing-bar direction, and the railing as a line with post ticks. Elevations cut stairs and ladders like members.
  Details (ladder elevation with cage) come in V1.
- **Hand-off:** SDNF / CIS/2 export of access steel (V2), coordinated with 08 DAT.

## 7. CLI / MCP / UI surfaces and stable codes

- CLI and MCP get the same commands (AF-01). `llull guide plant_structures` gives the minimal plan, units and the
  rule-grade policy (AF-03). `--dry-run` works on every generator (AF-42).
- UI: the tool-picker group **Industrial / access** with forms derived from the schemas, a findings list in the review
  panel, and highlighting of the offending ids. Accepting open fall-protection findings is a human gate (AF-34).

| Code | Kind | Meaning | Remediation |
| ---- | ---- | ------- | ----------- |
| `STA_GRATING_TYPE_UNKNOWN` | refusal | grating type not in the catalogue | `list_grating_types` |
| `STA_NO_SUPPORT_FOUND` | refusal | no member under a grating edge / no steel for a bracket | add beams (`add_grid_beams`) or pass `supportedBy` ids |
| `STA_INVALID_GEOMETRY` | refusal | self-intersecting / degenerate polygon or path | fix the boundary / path |
| `STA_EQUIPMENT_NOT_VESSEL` | refusal | `add_circular_platform` on a non-vertical-vessel equipment | use `add_platform` |
| `STA_OUTSIDE_SHELL` | refusal | platform elevation outside the vessel height | change `elevation` |
| `STA_NO_ARRIVAL_SURFACE` | refusal | ladder / stair top reaches no walking surface | give `climbHeight` to an existing surface or `attachTo` |
| `STA_LADDER_PITCH_INFEASIBLE` | refusal | no uniform pitch satisfies every active ruleset for this H | change H, add a landing, or drop a ruleset |
| `STA_RACK_SPACING`, `STA_RACK_TIERS` | refusal | invalid bent spacing / tier order | fix params |
| `STA_PLATFORM_OVERLAP` | refusal | two platforms overlap at the same elevation | merge or move |
| `STA_FIREPROOF_ZONE_UNDEFINED` | refusal | fireproofing zone without explicit radius / height / source | give the project envelope |
| `STA_LADDER_PITCH_OUT_OF_RANGE` | finding | pitch outside a ruleset's range | `update_ladder { rungPitch }` |
| `STA_LADDER_WIDTH` | finding | clear width below the minimum | increase `clearWidth` |
| `STA_LADDER_BACK_CLEARANCE` | finding | object behind the rungs too close | move the ladder or the object |
| `STA_LADDER_RAIL_EXTENSION` | finding | stiles / grab bars not high enough above the arrival | increase `railExtension` |
| `STA_LADDER_FALL_PROTECTION_MISSING` | finding | height requires a cage / LSS and none is set | set `fallProtection` |
| `STA_LADDER_CAGE_NOT_PRIMARY` | finding | OSHA: cage alone on a ladder > 24 ft installed from 2018-11-19 | `ladder_safety_system` or `pfas` |
| `STA_LADDER_CAGE_RETROFIT` | finding (warn) | existing caged ladder > 24 ft; retrofit date 2036-11-18 (proposed repeal) | plan the retrofit; reviewer decides |
| `STA_LADDER_CAGE_START` | finding | first hoop outside the allowed band | `cage.startHeight` |
| `STA_LADDER_CAGE_GEOMETRY` | finding (warn) | hoop spacing above, or cage diameter below, the grade B limit (added in M4) | `cage.hoopSpacing` / `cage.diameter` |
| `STA_LADDER_LANDING_INTERVAL` | finding | caged section or LSS climb longer than the allowed interval | add landings |
| `STA_STAIR_BLONDEL` | finding | 2h + g outside 600–660 mm | change `riserMax` / `going` |
| `STA_STAIR_RISER`, `STA_STAIR_TREAD`, `STA_STAIR_ANGLE`, `STA_STAIR_WIDTH` | finding | OSHA 1910.25(c) limits | change the param named in the finding |
| `STA_STAIR_HEADROOM`, `STA_STAIR_FLIGHT_RISE`, `STA_STAIR_NONUNIFORM` | finding | headroom, flight rise, unequal risers | add an opening / landing; regenerate |
| `STA_RAIL_HEIGHT_LOW`, `STA_RAIL_HEIGHT_HIGH` | finding | top rail below / above the range (high: warn only) | `update_railing { height }` |
| `STA_RAIL_GAP` | finding | clear space between rails above the limit | add knee rails |
| `STA_TOE_PLATE_MISSING` | finding | toe plate absent or too low | `toePlate` |
| `STA_EDGE_UNPROTECTED` | finding | open edge with a drop above the threshold | `add_railing { hostId, edges }` |
| `STA_EDGE_RULE_UNSET` | finding (warn) | edge check skipped: no threshold given | pass `edgeDropThresholdMm` with its source |
| `STA_PLATFORM_WIDTH`, `STA_PLATFORM_HEADROOM` | finding | walkway narrower than 600 mm / headroom below 2100 mm | widen / raise |
| `STA_GRATING_OVERSTRESS`, `STA_GRATING_DEFLECTION` | finding | demand above the allowable / deflection above the limit | deeper bars, extra beam, other type |
| `STA_GRATING_SPAN_DIRECTION` | finding | bearing bars parallel to the supports | rotate `bearingBarDirection` |
| `STA_OPERATING_HEIGHT`, `STA_REACH`, `STA_ACCESS_NO_EGRESS` | finding | reachability failures | add a platform / ladder / stair or move the target |
| `STA_RULE_UNVERIFIED` | finding (warn) | a grade-B rule was used | reviewer confirms against the standard |
| `STA_RULESET_UNKNOWN` | refusal | ruleset name not loaded | `list_access_rules` |
| `STA_UNKNOWN_ELEMENT` | refusal | an id is not a building element of the right kind (added in M1) | pass ids of the kinds the command takes |
| `STA_RAIL_OPENING` | refusal | a railing gap is outside the path, out of order, overlapping, or removes the whole railing (added in M3) | give `{ from, to, gate }` ascending inside 0..path length |
| `STA_GRATING_TYPE_UNVERIFIED` | finding (warn) | a grating type whose mass is not checked against a manufacturer table (added in M2) | a reviewer confirms mass and load tables with the manufacturer |

## 8. Performance and robustness budgets

| Operation | Budget (desktop, 2026 laptop) |
| --------- | ----------------------------- |
| `add_circular_platform` 360°, 24 brackets | < 30 ms |
| `add_pipe_rack` 300 m, 51 bents, 4 tiers (≈ 1 000 members) | < 300 ms; one feature step |
| `check_access` on 2 000 access elements + 500 surfaces | < 2 s, memory < 200 MB |
| `check_reachability` 5 000 targets, 1 000 surfaces | < 1 s (R-tree) |
| Evaluation: a railing of 100 m | ≤ 2 000 triangles per metre at default LOD; posts instanced (09 VIS) |

Robustness:

- Every generator validates geometry before building. NaN or Infinity is refused by the guard (`CMD_CORRUPT_RESULT`).
- Arcs are discretised to a chord tolerance of ≤ 1 mm or 5°.
- Results are deterministic: sorted ids, no `Date.now()`. `installedOn` defaults to the document's project date when
  absent, and the result names that default (AF-31).

## 9. Test strategy

| Layer | Tests | VCs |
| ----- | ----- | --- |
| Unit (`tests/unit/plantStructures/`) | ladder / stair / railing / grating / circular-platform / rack layouts against `expected_results.json`; rule table: every A row has a passing and a failing case; B rows only warn; C rows not loaded; `is pure` for every mutating command; failure cases per refusal code | VC-STA-01..10, 13 |
| Reachability | graph build, BFS route, no-egress variant | VC-STA-11 |
| IFC | export string contains the entity + predefined type, all present in `validation/data/ifc4x3_enums` | VC-STA-12 |
| Contract | `toToolSchemas()` snapshot gains the new tools; `describe` shows units for every numeric param (VC-AF-01) | VC-STA-13 |
| Golden | plan `plant_access_structures` (vessel + circular platform + ladder + stair + rack) id-normalised snapshot and replay equality | VC-STA-14 |
| Scenario | `scenarioPlans.test.ts` runs `validation/plans/*.json` through `build_project` and compares the `expected` rows | all |
| Server / CLI | `npm --prefix server test`: `llull run sc-sta-05… --json` exits 1 with the codes listed | VC-STA-13 |
| Production gate | extend `desmet-extraction-building` (docs/PRODUCTION_GATE.md) with steel stairs, gratings with span check and railings | — |

Coverage gate 90 / 85 / 90 / 90 applies (`packages/domain-aec/src/**`).

## 10. Delivery plan

| Milestone | Content | Depends on | Effort (engineer-weeks) |
| --------- | ------- | ---------- | ----------------------- |
| M1 | Plugin skeleton, codes, rule tables from `access_rules.json`, `list_access_rules`, `check_access` on the existing `stair` (concrete) and slabs (edges) | — | 1.0 |
| M2 | Catalogue families FL / RD, grating types, `add_grating`, `check_grating`, takeoff lines. **Built 2026-10-25** (§13.4) | M1 | 1.5 |
| M3 | `add_railing` (paths, host edges, openings, gates), evaluation, IFC railing, edge coverage in `check_access`. **Built 2026-10-25** (§13.5) | M1 | 1.5 |
| M4 | `add_ladder` (cage, LSS, landings, exits, back clearance), IFC ladder. **Built 2026-10-31** (§13.6) | M3 | 1.5 |
| M5 | `add_steel_stair` (stringers, treads, landings, railings). **Built 2026-10-31** (§13.7) | M2, M3 | 1.5 |
| M6 | `add_platform`, `add_circular_platform`, assemblies + derivation guard, `update_platform`, `platform_takeoff` | M2, M3 | 2.0 |
| M7 | `add_pipe_rack`, `update_pipe_rack`, `check_steel_members` integration. **Built 2026-11-02** (§13.9) | M6 | 1.5 |
| M8 | Access graph, `check_reachability`, plan symbols, schedules, golden plan, scenario runner. **Built 2026-11-02** (§13.10) | M4–M6 | 1.5 |
| **MVP total** | | | **≈ 12** |
| V1 | Fireproofing; equipment support structures; platform loads into `check_steel_members`; targets from 02 RTE / 08 DAT; project rulesets; associativity to 03 EQP vessels; ladder / stair details on sheets | 02, 03, 08 | ≈ 8 |
| V2 | API 650 spiral stairs; automatic access proposals; grating cut plans; SDNF / CIS/2 | 03, 08 | ≈ 6 |

Dependencies on sibling gaps:

- 03-parametric-equipment: vessel OD, height and manway / nozzle positions for platform elevation.
- 02-spec-driven-routing: valve handwheel points.
- 08-plant-data-reports-interop: tags, IFC 4.3.
- 09-plant-visualization-review: instancing of posts and rungs.
- 07-pipe-stress-flexibility: none.

## 11. Open questions

1. Buy and read ISO 14122-1..4:2016 (and the revision of part 2 in development) to promote the B rows (hoop spacing,
   flight height, toe-plate gap, post spacing, headroom) to A, and to encode ISO 14122-1 access-type selection by
   angle. Until then these only warn.
2. OSHA 2036 retrofit date: the 2026 proposed repeal may become final. The rule-table version must change when it
   does, and the owner must decide who maintains the table.
3. Grating: is a metric grating catalogue (RAL-GZ 638 / EN-based manufacturers) needed in the MVP for EU projects?
   It needs two manufacturer tables to cross-check. **Decided 2026-10-25 (owner delegated, M2): not in the MVP.** A catalogue row without a cross-checked table would be a guess, and the NAAMM rows already serve the pack's validation; `list_grating_types.standard` keeps one value (`naamm_mbg_531`) and widens when two metric manufacturer tables are in `validation/sources.md`.
4. Should the steel stair reuse `StairElement` (one stair category, a `construction` discriminant) or stay a separate
   `steelStair` category? This spec proposes separate, because plant stairs connect arbitrary elevations and the
   concrete stair is level-bound.
5. Fireproofing envelope: a project-wide default zone (API 2218 practice) or per-equipment zones only? Either way it
   must be explicit with a source.
6. Edge-protection trigger: there is no grade-A extract for the drop height (ISO 14122-3 / OSHA 1910.28(b)(1)). The
   threshold stays a required input until it is read.
7. Do ladder / stair element ids follow the existing building mark scheme (`LD1`, `SS1`), or plant tag conventions
   from 08 DAT?

## 12. References

Full list with grades in [validation/sources.md](validation/sources.md). All accessed 2026-10.

- [R1] 29 CFR 1910.23 Ladders — OSHA — https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.23
- [R2] 29 CFR 1910.25 Stairways — eCFR — https://www.ecfr.gov/current/title-29/subtitle-B/chapter-XVII/part-1910/subpart-D/section-1910.25
- [R3] 29 CFR 1910.28 / 1910.29 — OSHA — https://www.osha.gov/laws-regs/regulations/standardnumber/1910/1910.29
- [R4] OSHA standard interpretations on fixed ladders, 2021-09-28 and 2021-09-10 — https://www.osha.gov/laws-regs/standardinterpretations/2021-09-28
- [R5] ISO 14122-2:2016, ISO 14122-3:2016, ISO 14122-4:2016 — ISO catalogue — https://www.iso.org/standard/61282.html , https://www.iso.org/standard/61283.html
- [R6] ANSI/NAAMM MBG 531 / MBG 534 — NAAMM — https://www.naamm.org/division/publications/8
- [R7] Grating Pacific 19-space steel load table; Marco Specialty Steel 19-W-4 table (URLs in sources.md S20, S21)
- [R8] buildingSMART IFC 4.3 — https://github.com/buildingSMART/IFC4.3.x-development
- [R9] IfcOpenShell / Bonsai v0.8.0 railing and stair modules — https://github.com/IfcOpenShell/IfcOpenShell
- [R10] CADMATIC circular platform structural unit — https://docs.cadmatic.com/plant/
- [R11] AVEVA E3D Design, Stairs Ladders and Handrails — https://docs.aveva.com/bundle/e3d-design/page/1041135.html
- [R12] API RP 2218 (catalogue); UL 1709 (UL code-authorities page)
- [R13] AISC Engineering Journal, pipe-rack design article — https://ej.aisc.org/index.php/engj/article/download/991/990
- [R14] Roark's Formulas for Stress and Strain (simply supported beam cases) — closed forms used in §5.4

## 13. As built (M1 2026-10-23, M2 and M3 2026-10-25, M4 and M5 2026-10-31, M6, M7 and M8 2026-11-02)

Built: M8 (§13.10: the access graph, `access_graph`, `check_reachability`, platform width / headroom / egress in `check_access`, `export_access_plan`, the `access` schedule, the golden plan), M7 (§13.9: `add_pipe_rack`, `update_pipe_rack`, the pipe rack assembly on the shared assembly machinery, racks in `check_steel_members`), M6 (§13.8: `add_access_platform`, `add_circular_access_platform`, `update_access_platform`, `access_platform_takeoff`, the platform assembly and its derivation guard), M5 (§13.7: `add_steel_stair`, steel-stair rules in `check_access`, evaluation, IFC, takeoff and schedule), M4 (§13.6: `add_ladder`, ladder rules in `check_access`, evaluation, IFC ladder, takeoff and schedule), M1 (plugin skeleton, codes, rule table, `list_access_rules`, `check_access` on the concrete `stair` and on slab edges), M2 (§13.4: FL / RD bars, grating catalogue, `add_grating`, `update_grating`, `check_grating`, takeoff) and M3 (§13.5: `add_railing`, `update_railing`, evaluation, IFC for railings and gratings, railing rules and edge coverage in `check_access`). Not built:
fireproofing (V1), `targetsFrom` instruments (V1); equipment nozzles / manways since STA-FU (§13.12).

### 13.1 What exists

| Part | Where | Notes |
| ---- | ----- | ----- |
| Plugin `plantStructures`, toolset `plant_structures` | `packages/domain-aec/src/plant/structures/{plugin,catalog}.ts`, installed in `src/app/plugins.ts`, exported by `@aec/index` | D2 layout (`plant/structures/`, not `plantStructures/`). No document slice and no change to `plant/types.ts` or to core: M1 reads the building model only. `TOOLSET_NAMES` gains `plant_structures` (`@protocol/toolsets`) |
| Rule table | `rules/accessRules.json` (copy of `validation/data/access_rules.json`, 38 rows) and `rules/ruleTable.ts` | A test asserts the copy equals the pack file. `RULE_TABLE_VERSION` `2026-10-18`. Grade A and B rows are loaded (`LOADED_RULES`), the 2 grade C rows are listed but never evaluated. Limits are read by row id; `breach()` uses a 1e-6 tolerance. `OSHA-LAD-FALLPROT-HEIGHT` carries a `flag` (2036 retrofit date under proposed repeal, status unknown; plant README D10) in every listing |
| Codes | `codes.ts` | Only the codes M1 emits, each with its one-line remediation: `STA_STAIR_{BLONDEL,RISER,TREAD,ANGLE,WIDTH,FLIGHT_RISE}`, `STA_EDGE_UNPROTECTED`, `STA_EDGE_RULE_UNSET`, `STA_RULE_UNVERIFIED`, `STA_RULESET_UNKNOWN`, plus `STA_UNKNOWN_ELEMENT` (new, not in §7). Add the rest with their milestone |
| `list_access_rules` | `access/listAccessRules.ts` | `{ ruleset?, grade? }`; default A and B rows; `grade: 'C'` lists the unloaded rows; `STA_RULESET_UNKNOWN` for another ruleset name |
| `check_access` | `access/checkAccess.ts`, `stairChecks.ts`, `edgeChecks.ts`, `finding.ts` | Read-only. `{ rulesets (required), ids?, include?: ('stairs'\|'edges')[], edgeDropThresholdMm?, edgeDropSource? }`. Data: `verdict`, `findings[]`, `byId`, `edges[]`, `checked`, `skipped`, `ruleTableVersion`, `reviewRequired: true`, `unverifiedRulesUsed`, `notEvaluated` |

### 13.2 Decisions

- **Rulesets are an enum in `check_access`**: an unknown name is `CMD_INVALID_PARAMS` (VC-STA-13), not `STA_RULESET_UNKNOWN`. That code is used by `list_access_rules`, whose `ruleset` is a free string. V1 project rulesets will widen the enum.
- **Stairs**: measures come from `riserHeight`, `treadDepth`, `width` of `StairElement` (document units to mm). Flight rise = the longest flight (`landingAt` splits the risers). Evaluated: ISO Blondel, width, flight rise (B); OSHA riser, tread, angle, width. Not evaluated, reported in `notEvaluated`: `ISO-STR-HEADROOM`, `OSHA-STR-LANDING`, `OSHA-STR-UNIFORM`.
- **B rules**: a breach is severity `warn` and adds one `STA_RULE_UNVERIFIED` per rule listing every element concerned. `unverifiedRulesUsed` lists the B rows consulted, breached or not.
- **Slab edges** (§5.8): the threshold is required (`STA_EDGE_RULE_UNSET` warn otherwise, edges skipped). Edges of the boundary and of the openings are tested; the drop is the largest of three samples (both ends and mid-edge, 100 mm outward; into the opening for opening edges) from the slab top to the highest other slab top at or below it, else the lowest level elevation. A surface within 1 mm of the slab top counts as a continuation. A drop above the threshold is protected only when walls of the slab level, whose top is at least `ISO-GRD-TOP` (1100 mm, grade A) above the slab top and whose centreline lies on the edge, cover at least 99 % of its length. Railings do not exist before M3; M3 must add them to this coverage test. The finding is `PROJECT-EDGE-DROP` (ruleset `project`, severity `fail`, clause = `edgeDropSource`). Opening edges around a stair well are reported like any other (no stair-footprint protection yet).

### 13.3 Validation cases

| VC | State |
| -- | ----- |
| VC-STA-04 rule part (3 stair cases) | passing, `tests/unit/plant/structures/checkAccess.test.ts` |
| VC-STA-13 (fields, B warn + unverified, `reviewRequired`, invalid ruleset) | passing for stairs, edges, railings, gratings and ladders |
| VC-STA-02, 03 (rule rows) | the row limits and the 24 ft boundary are tested at the table level (`accessRules.test.ts`: every limit row passes at its limits and breaches just outside); the element checks are tested on the ladder since M4 (`ladder.test.ts`: every VC-STA-02 / 03 row) |
| VC-STA-05 | passing (M3): post counts 4 / 5 for 4000 / 6000 mm, the five height / knee-rail / toe-plate rows under both rulesets, `railing.test.ts`, `scenarioPlans.test.ts` (SC-STA-05 railing and edge rows) |
| VC-STA-06 | passing (M2): closed form against the published 19-W-4 table at every span of the pack, pedestrian span, 0.5176 mm; SC-STA-06 meets all five rows, `grating.test.ts`, `scenarioPlans.test.ts` |
| VC-STA-12 | railing, grating and the FL / RD profile definitions passing (`ifcAccess.test.ts`, every enum string read from `data/ifc4x3_enums`); ladder (`.LADDER.`, `.STRINGER.`, `.MEMBER.`, landing `.LANDING.`) passing in `ladder.test.ts`; steel stair (`.STRAIGHT_RUN_STAIR.` / `.TWO_STRAIGHT_RUN_STAIR.` / `.USERDEFINED.`, `IfcStairFlight` `.STRAIGHT.`, `.STRINGER.`, `.LANDING.`) passing in `steelStair.test.ts`; rack strut (`IfcMember` `.STRUT.`) and the rack `IfcElementAssembly` passing in `pipeRack.test.ts` (M7) |
| VC-STA-01 | passing (M4): the six heights of the pack, `ladder.test.ts`; SC-STA-01 and its 8000 mm variant in `scenarioPlans.test.ts` |
| VC-STA-04 | passing (M5): the three rows of the pack (17 / 24 / 11 risers, 2h+g, pitch, run, ISO / OSHA outcomes), `steelStair.test.ts`; SC-STA-02 meets all its rows in `scenarioPlans.test.ts` |
| VC-STA-09 | passing (M7): counts, lengths and the 33 716.4 kg of the pack; SC-STA-04 meets all its rows and `check_steel_members` analyses all 100 members as 11 moment frames, `pipeRack.test.ts`, `scenarioPlans.test.ts` |
| VC-STA-07, 08 | passing (M6, §13.8) |
| VC-STA-11 | passing (M8): SC-STA-07 meets every row and its no-ladder variant, `reachability.test.ts`, `scenarioPlans.test.ts` |
| VC-STA-14 | passing (M8): golden plan `plant_access_structures` (snapshot and replay equality), `tests/golden/structuresPlans.ts`; every command of the pack is pure (`is pure` per suite) |
| VC-STA-10 | not started (fireproofing, V1) |

### 13.4 M2 as built (2026-10-25): catalogue families FL / RD, gratings, takeoff

| Part | Where | Notes |
| ---- | ----- | ----- |
| Steel families `FL` (flat bar `FL<width>x<thickness>`, 12 rows 30x5 .. 150x10) and `RD` (solid round bar `RD<diameter>`, 7 rows 10 .. 40) | `steel/profiles.ts` (`ProfileShape` gains `FL`, `RD`; outline = full rectangle / 20-gon disc), `steelProfileList.ts`, `exchange/ifcIndustrialExport.ts` (IfcRectangleProfileDef / IfcCircleProfileDef), `industrial/fabrication/ncMemberPieces.ts` (DSTV codes `B`, `RU`) | Same catalogue, no parallel path: both are ordinary `add_steel_member` profiles, so steel takeoff, schedules, NC1 and IFC treat them like any section. |
| Grating catalogue | `grating/gratingTypes.ts`, `imperial.ts` | 7 NAAMM-basis rows: 19-W-4 at 1, 1-1/4, 1-1/2, 1-3/4, 2 in deep and 15-W-4 at 1-1/4, 1-1/2 in, all 3/16 in plain bars, 4 in cross bars. F = 18 000 psi and E = 29 000 ksi converted exactly (0.006894757293168 MPa/psi). Only `19-W-4 1-1/4x3/16` is `verified` (8.9 psf = 43.4536 kg/m², two manufacturers, S20 + S21); the other rows have a computed mass (bars + cross-bar share calibrated on the verified row, x1.1042) and say so in `massSource`. |
| Closed forms | `grating/gratingSpan.ts` | U = 8FS/L², C = 4FS/L, 5wL⁴/384EI, CL³/48EI per metre of width (§5.4), checked against `data/grating_19w4_load_table.json` at every span of the pack. |
| Element | `building/types.ts` `GratingElement` (category `grating`, mark `GR<n>`, layer `S-GRAT`), `evaluate/evaluateGrating.ts`, `validateAccess.ts` | One element per support bay (a prism of the convex panel polygon, bar depth deep, top at level + `topOffset`). Persisted as plain JSON, entities re-derived on load. |
| `list_grating_types`, `add_grating`, `update_grating`, `check_grating` | `grating/*.ts`, registered in `catalog.ts` | See below. |
| Takeoff / schedule | `quantities/accessTakeoff.ts`, hooked in `takeoffCompute.ts`, `scheduleBuild.ts` | `quantity_takeoff` lines `grating.<type>.m2`, `.kg`, `.ea`; `building_schedule` kind `grating`. |

Decisions (owner delegated, 2026-10-25):

- **Supports (§5.4)**: a support is a horizontal steel member (axis within 1° of horizontal) whose axis is perpendicular to the bars within 5°, whose top of steel is 0..10 mm below the grating underside (1 mm above is tolerated as model rounding; deeper bars that bury the beam top are a finding, not a silent pass), and whose axis overlaps the region across the bars. Members whose axes are within 5 mm along the bars are one support line and carry the edge together: their extents across the bars must cover the width of every panel they bound (10 mm), otherwise the command is refused with `STA_NO_SUPPORT_FOUND` naming the unsupported stretch (a beam covering a third of the width does not support the panel). The element stores every member of each side (`supportIds: [string[], string[]]`), and `check_grating` re-checks all of them: a deleted, turned or shortened member is a finding. The first and last support line must lie under the end edges (10 mm). `supportedBy: "beams"` means the members of role `beam`; named ids must all qualify or the command is refused (`STA_NO_SUPPORT_FOUND` lists them).
- **Regions are convex** (all turns the same way and the turning angles add up to one revolution, so a pentagram is refused too). A concave region is refused (`STA_INVALID_GEOMETRY`: split it into rectangles). Half-plane clipping of a convex polygon at the support lines is exact; a concave one can split into disconnected pieces. Openings in a grating (equipment cut-outs) wait for M6 with `add_equipment_openings`; the element has no `openings` field until then.
- **`thickness` is not a free input.** The catalogue decides the depth; a given value must equal the bar depth or the command is refused.
- **`check_grating` demand includes the self weight, reported apart.** `deflectionMm` is the deflection under the applied load alone (the VC-STA-06 row: 0.5176 mm at 914.4 mm and 4.788 kPa); `totalDeflectionMm`, `stressUtilisation`, `deflectionUtilisation` and the findings use applied + self weight. This refines §5.4's "adds it to the demand" so the reference row stays comparable. The concentrated case is checked alone with the self weight through M/Mcap = P/C + w/U (exact for simply supported spans). The span is re-measured from the members now in the model (centre to centre; `spanBasis: "clear"` subtracts the half top-flange widths), so an edit of a beam shows up as `STA_NO_SUPPORT_FOUND` or `STA_GRATING_SPAN_DIRECTION` findings. A clear span of zero or less (flanges wider than the gap) is a `STA_INVALID_GEOMETRY` finding, not a set of allowables. No default load or limit (AF-31): exactly one of `deflectionLimitMm` / `deflectionRatio`, else a no-op.
- **Findings** reuse the `check_access` finding shape. Strength and bearing findings are grade A (`naamm_mbg_531`), the deflection limit is the caller's (`ruleset: project`), `STA_GRATING_TYPE_UNVERIFIED` is a grade B warn. `reviewRequired` is always true.
- **Not extended in M2** (no consumer yet): `check_steel_members` floor load from grating kg/m² (built since: §13.11), plan symbols and DXF hatch (M8), `add_equipment_openings` cutting gratings (M6). Serrated bars are not in the catalogue.

### 13.5 M3 as built (2026-10-25): railings

| Part | Where | Notes |
| ---- | ----- | ----- |
| Element | `building/types.ts` `RailingElement` (category `railing`, mark `RL<n>`, layer `S-RAIL`), `railing/railingLayout.ts`, `evaluate/evaluateRailing.ts` | Posts, top rail, each knee-rail level, toe plate and gates are merged meshes (one entity per part: `<id>:posts`, `:top-rail`, `:knee-rail-<n>`, `:toe-plate`, `:gates`), so a 100 m railing is 5 entities, not 300. |
| `add_railing`, `update_railing` | `railing/addRailing.ts`, `updateRailing.ts`, `railingValidate.ts`, `railingPath.ts`, `railingDefaults.ts`, `railingMeasure.ts` | Path or host (`hostId` of a slab or grating, `edges` "all" or indices, `opening` = slab opening index); gaps with optional gates. |
| Rules | `access/railingChecks.ts`, `edgeChecks.ts` | Guard-rail height (ISO-GRD-TOP, OSHA-GRD-TOP), clear space (ISO-GRD-GAP, OSHA-GRD-MID), toe plate (ISO-TOE-HEIGHT, OSHA-TOE-HEIGHT). |
| IFC | `exchange/ifcAccessExport.ts`, dispatched from `ifcBuild.ts` | `IfcRailing` `.GUARDRAIL.` / `.HANDRAIL.` carrying the rails, toe plate and gate leaves, aggregating one `IfcMember` `.POST.` per post; gratings as `IfcPlate` `.USERDEFINED.` with ObjectType `GRATING` and `Pset_llullGrating`. |
| Takeoff / schedule | `quantities/accessTakeoff.ts` | `railing.rail.m`, `railing.post.ea`, `railing.toe-plate.m`, `railing.gate.ea`, `railing.steel.kg`; `building_schedule` kind `railing`. |

Decisions (owner delegated, 2026-10-25):

- **Defaults come from the rule rows, never from literals, and are named in `data.defaults`.** With both rulesets (the default): height = the highest nominal-or-minimum top-rail row (ISO 1100 mm; OSHA nominal 1066.8), toe plate = the highest minimum (100 mm), knee rails = the fewest that keep the clear space within the smallest limit (ISO-GRD-GAP 500, OSHA-GRD-MID 482.6): one, giving 451.7 mm. `postSpacingMax` defaults to 1500 mm and says that ISO-GRD-POST-SPACING is grade C (a default, not a gate). Posts and rails default to `CHS48.3x3.2`. A `handrail` has no rule rows: its height is required, it gets no knee rails or toe plate unless asked, and `check_access` lists it under `notEvaluated`.
- **Clear space counts the top rail** (deviation from §5.3): gap = (height − toe − (k+1)·d) / (k+1) with d the rail depth, which is the space a person or object actually sees between two rails; §5.3 subtracted only k rails and was 24 mm optimistic. `check_access` compares it with both ISO-GRD-GAP (A) and OSHA-GRD-MID (B, so a warn plus `STA_RULE_UNVERIFIED`). Example: 1200 mm with one knee rail and a 100 mm toe plate is 501.7 mm and fails ISO; VC-STA-05's 1200 mm row needs two knee rails.
- **Severity of OSHA-GRD-TOP is per side.** `maxSeverity: warn` caps only the over-limit side (above 1143 mm, `STA_RAIL_HEIGHT_HIGH` warn); below 990.6 mm is `STA_RAIL_HEIGHT_LOW` fail. `severityOf(rule, side)` takes the breached side; without it the cap applies, as before.
- **Posts** at both ends, every path vertex and both ends of every gap, equal spacing ≤ `postSpacingMax` inside each interval (VC-STA-05: 4000 mm at 1500 → 4 posts at 1333.33; 6000 → 5). A closed path (all edges of a host) has no double post at the start. Path length is the 3D length, so a sloped path spaces its posts along the slope.
- **Hosted railings** store the generated path (a snapshot) and `host { hostId, ring, edges }`. They move with the host (`move_building_element` carries them; moving one alone is refused), are deleted with it, and keep their path when the host is edited: re-deriving from the host is FR-STA-14 (SHOULD), planned with the assemblies of M6. `edges` selects ring edges (edge i = point i → i + 1); one railing per run of consecutive edges (cyclic), one closed railing for "all".
- **Edge coverage (§5.8, completes the M1 note).** A railing protects a slab or grating edge when its role is `guardrail`, its top reaches the strictest top-rail minimum of the requested rulesets (1100 mm for `iso_14122`, 990.6 mm for `osha_1910`), its path stands within 50 mm of the surface top and within 150 mm of the edge line, over the guarded part of the path: gaps without a gate do not count, gates do (self-closing). Coverage still needs 99 % of the edge, summed with walls. The wall rule now uses the same height (it was always the ISO row; for an OSHA-only run a 990.6 mm wall now counts). A railing below the minimum does not protect: the edge is reported together with `STA_RAIL_HEIGHT_LOW`, and the remediation of both names `update_railing { height }`.
- **Gratings are walking surfaces for the edge check** (and lower surfaces for the drop), so a platform of panels is checked like a slab; edges shared by two panels are continuations. `EdgeReport.slabId` became `surfaceId`; `data.checked` gained `gratings` and `railings`; `include` gained `"railings"`.
- **Out of M3**: `role: handrail` is only a stored role until M5 (stair railings), railing posts as instanced geometry (09 VIS), `assemblyId` (M6).
- **Outside the lane, one compile fix**: adding categories to `BimCategory` broke the exhaustive label table of the element list (`src/ui/panels/building/describeElement.ts`, 6 lines: `Grating`, `Railing` and their one-line descriptors). No UI behaviour was added; the viewport renders the evaluated mesh entities like any element.

Tests: 71 new (`tests/unit/plant/structures/{grating,railing,ifcAccess,scenarioPlans}.test.ts`, `tests/unit/building/barProfiles.test.ts`) plus the `check_access` expectations of M1 updated for `surfaceId` and the new `checked` fields.
- **Review fixes (M2 / M3)**: load validation of a railing runs the unit-free part of the add_railing validation (path points, integer 0..10 knee rails, non-negative toe plate, ascending gaps inside the path, known profiles); the fit of the rails needs the document unit and stays a command-time check. A guard-rail whose profile left the catalogue is a `STA_INVALID_GEOMETRY` fail finding in `check_access`. OSHA-GRD-MID is evaluated as the 19 in opening only and listed under `notEvaluated` for its position. The IFC grating property `BearingBarAngle` is in radians (the project plane-angle unit); a grating whose type left the catalogue is not exported. The refusal to move a hosted railing names its slab or grating host.


### 13.6 M4 as built (2026-10-31): fixed ladders

| Part | Where | Notes |
| ---- | ----- | ----- |
| Element | `building/types.ts` `LadderElement` (category `ladder`, mark `LD<n>`, layer `S-LADR`), `ladder/ladderLayout.ts`, `evaluate/evaluateLadder.ts` | Merged meshes, one entity per part: `stiles`, `rungs`, `cage-hoops`, `cage-bars`, `landings` (at most 5 entities). Sections are named constants: stiles FL70x10, rungs RD20, hoops FL50x5, cage bars RD12, landing plate 6 mm thick, 600 mm deep. |
| `add_ladder` | `ladder/addLadder.ts` (+ `ladderDefaults`, `ladderSurface`, `ladderClearance`, `ladderGate`, `ladderMeasure`) | Registered in `catalog.ts`; toolset `plant_structures`. |
| Rules | `access/ladderChecks.ts`, wired into `checkAccess.ts` (`include` gains `"ladders"`, `data.checked.ladders`) | Pitch (ISO-LAD-PITCH, OSHA-LAD-RUNG-PITCH), width, back clearance, stile extension, fall protection (ISO from 3000 mm, OSHA above 7315.2 mm with the 2018-11-19 rule), cage start / hoop / diameter, landing interval (cage 15 240 mm grade A, LSS / PFAS rest 45 720 mm grade B). |
| IFC | `exchange/ifcLadderExport.ts`, dispatched from `ifcBuild.ts` | `IfcStair` `.LADDER.` (cage hoops and bars as its own body) aggregating 2 `IfcMember` `.STRINGER.`, one `IfcMember` `.MEMBER.` with ObjectType `RUNG` per rung and one `IfcSlab` `.LANDING.` per landing; `Pset_llullLadder`. |
| Takeoff / schedule | `quantities/accessTakeoff.ts` | `ladder.rung.ea`, `ladder.cage.m` (first hoop to stile top), `ladder.landing.ea`, `ladder.steel.kg`; `building_schedule` kind `ladder`. |
| Codes | `codes.ts` | `STA_NO_ARRIVAL_SURFACE`, `STA_LADDER_PITCH_INFEASIBLE` (refusals); `STA_LADDER_{PITCH_OUT_OF_RANGE,WIDTH,BACK_CLEARANCE,RAIL_EXTENSION,FALL_PROTECTION_MISSING,CAGE_NOT_PRIMARY,CAGE_RETROFIT,CAGE_START,LANDING_INTERVAL}` and the new `STA_LADDER_CAGE_GEOMETRY` (hoop spacing and cage diameter, both grade B) |

Decisions (owner delegated, quality first):

- **Arrival surface (§5.7)**: a slab or grating panel whose top is within 50 mm of base z + climbHeight and whose plan is within 600 mm of the base (nearest first). `attachTo` computes the height from that surface top and applies the same plan reach. A platform assembly arrives with M6. The departure surface is not verified (the ladder may stand on grade).
- **Pitch**: `spaces = ceil(H / pMax - 1e-9)`, `pitch = H / spaces`, `rungCount = spaces - 1`; `pMax` defaults to the smallest ruleset maximum (300 mm with both) and the pitch must reach the largest minimum (254 mm), else `STA_LADDER_PITCH_INFEASIBLE` (for example H = 500 mm). An explicit `rungPitch` is kept (exclusive with `rungPitchMax`): rungs at k x pitch, `rungCount = ceil(H / pitch) - 1`, so the last step to the arrival can be shorter; `check_access` judges it. More than 500 rungs is refused as a unit mistake.
- **Defaults are named in `data.defaults`**: clearWidth = largest minimum (406.4 mm with both), railExtension = largest minimum (1100 mm; ISO-LAD-STILE-EXT is grade B), fallProtection = `ladder_safety_system` above 24 ft for an OSHA ladder installed from 2018-11-19, else `cage` where ISO (from 3000 mm) or OSHA (existing cage) allows one, else `none`; cage start 2200 mm, hoops at most 1500 mm, 650 mm inside diameter (ISO 14122-4 rows), 5 bars (no rule: a named default); landings only with `osha_1910`, in equal sections within 15 240 mm (cage) or 45 720 mm (LSS / PFAS).
- **`installedOn` is optional** (deviation: §3 has it required and §8 defaults it to the project date, but `ProjectInfo.date` is free text and usually empty). Absent means unknown and is checked as installed after 2018-11-19, the strict reading of 1910.28(b)(9); the result says so. An invalid date is refused.
- **ISO fall protection** accepts a cage or a ladder safety system (as in §5.1); `pfas` satisfies OSHA only. `STA_LADDER_CAGE_RETROFIT` is a warning on the grade A row, with the 2036-11-18 date and the repeal flag in the finding source.
- **Back clearance** (§5.1): rays along the facing direction from the rung centreline at the middle and at both stiles, against the plan footprints (walls, columns, steel members as strips of their larger section dimension, equipment, other slabs and gratings) whose height range contains a rung; the arrival surface is not an obstacle. Stored once at creation and capped at 2000 mm (a ladder with nothing nearer stores 2000); since §13.11 `check_access` re-measures it against the model as it is (the stored value stays the creation record, used by the takeoff). Circular columns and vessels use inscribed polygons.
- **Exit**: `through` cuts a gap with a self-closing gate (width = clearWidth + 2 stile thicknesses + post diameter, centred on the ladder) in the guard-rail of the arrival level that the facing ray meets within 600 mm; a railing already gated there is reported `existing`, a gap that does not fit or crosses another gap is reported `skipped` with the reason (the ladder is still added). `side_step` cuts nothing. `data.gate` says which. The two exits differ only in this; the geometry is the same (deviation: §5.1 described an offset ladder).
- **Cage geometry**: a 240 degree arc behind the climber (hoops as flat-bar segments every 5 degrees, bars across the arc), from the first hoop to the stile top; cage sections are not offset at landings. Landings are plates 600 mm deep on the climber side, without a railing (add one with `add_railing`).
- **Not in M4**: `update_ladder` (built since: §13.11), plan symbols and DXF (M8), the ISO flight rule (grade C), a ladder following its platform (FR-STA-14, M6). Landings are stored as heights only.
- **Outside the lane**: `src/ui/panels/building/describeElement.ts` (exhaustive element labels, as in M3: 4 lines). Existing tool text changed: `check_access` (description, `include` enum gains `ladders`, `ids` description) and `building_schedule` (description, `kind` enum gains `ladder`).
- **Plans**: SC-STA-01 and SC-STA-05 start the ladder on the Grade level (`levelId: $grade`) because the base z is level-relative; the SC-STA-01 variant also raises the platform level to 8000 so that an arrival surface exists. Both plans run in full in `scenarioPlans.test.ts`; `blockedPlanCommands.json` lost their `add_ladder` entries (SC-STA-07 still waits for `add_circular_platform` and `check_reachability`).

### 13.7 M5 as built (2026-10-31): steel stringer stairs

| Part | Where | Notes |
| ---- | ----- | ----- |
| Element | `building/types.ts` `SteelStairElement` (category `steelStair`, mark `SS<n>`, layer `S-STAR`), `stair/steelStairLayout.ts`, `stair/steelStairMeasure.ts`, `evaluate/evaluateSteelStair.ts` | Merged meshes, one entity per part: `stringers`, `treads`, `landings` (at most 3 entities). |
| `add_steel_stair` | `stair/addSteelStair.ts`, registered in `catalog.ts` | Toolset `plant_structures`. |
| Rules | `access/stairChecks.ts` (`checkSteelStair`), wired into `checkAccess.ts` (`include: "stairs"` covers both stair kinds, `data.checked.stairs` counts both) | Same rows as the concrete stair: ISO Blondel / width / flight rise (B), OSHA riser / tread / angle / width. Flight rise = the longest flight between landings. |
| IFC | `exchange/ifcSteelStairExport.ts` | `IfcStair` (`.STRAIGHT_RUN_STAIR.`, one landing `.TWO_STRAIGHT_RUN_STAIR.`, more `.USERDEFINED.` with ObjectType) aggregating one `IfcStairFlight` `.STRAIGHT.` per flight (the treads as its body), the `IfcMember` `.STRINGER.` pieces and the `IfcSlab` `.LANDING.` plates; `Pset_llullSteelStair`. Hand-rails export as the usual `IfcRailing` `.HANDRAIL.`. |
| Takeoff / schedule | `quantities/accessTakeoff.ts` | `steelStair.stringer.m`, `steelStair.tread.ea`, `steelStair.landing.ea`, `steelStair.steel.kg` (the group is the category name); `building_schedule` kind `stair_steel`. Hand-rails are railing lines. |
| Persistence | `validateAccess.ts` | start, catalogue stringer profile, integer riser count >= 2, tread (catalogue grating or plate with thickness), landings ascending leaving flights of 2+ risers; a hand-rail host may be a steel stair. |

Decisions (owner delegated, quality first):

- **Geometry (§5.2)**: riser i stands at s_i (s_1 = 0), its tread top is i x h and spans s_i .. s_(i+1); a landing after riser k lengthens that span to the landing length. n = ceil(rise / riserMax - 1e-9), h = rise / n, treads = n - 1 - landings, run = s_n = treads x going + landing lengths. The clear `width` is between the stringer webs; the stringers (any catalogue section, default UPN200) stand outside it. Treads and landings are plates between them: grating prisms one bar deep or checker plate of the given thickness.
- **Stringers** run first to last nosing of each flight, dropped by half the section depth, so a flight needs 2+ risers (a landing leaving fewer is refused). No base plates, end cuts or landing beams (deviation: the spec's "2 stringer members" are two per flight inside the stair element, not `add_steel_member` members with a new role `stringer`: they would add elements that `check_steel_members` and the derivation guards do not need yet).
- **Hand-rails** (`railings` none / left / right / both, default none): one `railing` element of role `handrail` per side along the nosing line, hosted on the stair (`host { hostId: stair, ring: 'boundary', edges: [0] }` left, `[1]` right of the climb direction), so they move with the stair and are deleted with it; moving one alone is refused. Height is the highest top-rail row of the rulesets (1100 mm with both), knee rails the fewest within the smallest gap limit, no toe plate; all named in `data.defaults`. `check_access` lists hand-rails as not evaluated (no hand-rail rule rows). Deviation: the spec's `railingIds` field is not stored; the rails are found by their host.
- **Defaults** (named in `data.defaults`, no literal limits except the named section / tread defaults): width = the largest of ISO-STR-WIDTH preferred (800 mm) and OSHA-STR-WIDTH (558.8 mm) among the rulesets; tread grating 19-W-4 1-1/4x3/16; landing length = max(width, OSHA-STR-LANDING 762 mm with osha_1910). `riserMax` and `going` are required (no rule fixes them for both rulesets). `angle` is in radians.
- **Top surface**: `toSurfaceId` (slab or grating) computes the rise and needs the top end of the stair within 600 mm of the surface in plan (`STA_NO_ARRIVAL_SURFACE`); with an explicit `rise` the nearest surface within 50 mm / 600 mm is only recorded as `arrivalSurfaceId`.
- **byId**: `data.byId.<id>.findings` holds indices into `data.findings` (as for every element); the pack's SC-STA-02 rows that read `byId.$st2.findings[code=...]` now read `data.findings[code=...]` (plan edited, status line updated).
- **Not in M5**: `update_steel_stair` (built since: §13.11), headroom over the pitch line (built since: §13.11), landing depth (`OSHA-STR-LANDING`), plan symbol and DXF (M8), a stair following its platform (M6), `check_steel_members` loads, quarter-turn / half-turn steel stairs.
- **Outside the lane**: `src/ui/panels/building/describeElement.ts` (exhaustive element labels, 5 lines). No UI behaviour was added. Existing tool text changed: `check_access` (description, `ids` and `include` descriptions) and `building_schedule` (description, `kind` enum gains `stair_steel`). The remediation texts of the `STA_STAIR_*` codes name the steel-stair params as well.

### 13.8 M6 as built (2026-11-02): platforms (assemblies), circular platforms, derivation guard

| Part | Where | Notes |
| ---- | ----- | ----- |
| Element | `building/types.ts` `AssemblyElement` (category `assembly`, mark `AS<n>`, kinds `platform`, `circular_platform` and (M7) `pipe_rack`), `assemblyId?` on `SteelMemberElement`, `GratingElement`, `RailingElement`, member role `bracket` (mark `BK<n>`) | The assembly has no entity; its parts are the members (`beam` / `bracket`), grating panels and guard-rails it generated. `generation` counts regenerations. |
| Commands | `platform/addAccessPlatform.ts`, `addCircularAccessPlatform.ts`, `updateAccessPlatform.ts`, `accessPlatformTakeoff.ts`, registered in `catalog.ts` (toolset `plant_structures`) | `add_access_platform`, `add_circular_access_platform`, `update_access_platform`, `access_platform_takeoff` (see the decisions on names). |
| Generation | `platform/platformBuild.ts` (deck), `circularBuild.ts` (sector), `platformGeometry.ts`, `platformParts.ts` (ids kept across regeneration), `platformSpec.ts` (resolved parameters, zod), `platformRegenerate.ts` | One command = one feature step = one undo. Ids are the building's counters (`member-3`, `grating-2` ...), so replay re-mints identical ids. |
| Guard | `platform/platformGuard.ts`, `plugin.ts` `guards` | While the assembly is unchanged in a result, an edited, replaced or deleted part is refused with `CMD_DERIVED_GEOMETRY` naming `update_access_platform`. Deleting the assembly (or the vessel) takes the parts along. |
| Edge protection | `access/edgeChecks.ts` | See the decisions: shell closes a gap, railing runs cut into 250 mm pieces, end samples inset. `check_access { ids: [assemblyId] }` stands for the gratings and railings of the platform. |
| IFC | `exchange/ifcPlatformExport.ts`, `building/exchange/ifcBuild.ts` | `IfcElementAssembly` `.ACCESSPLATFORM.` (no geometry) aggregating the parts, which are no longer contained in the storey a second time. |
| Takeoff / schedule | `platform/platformMeasure.ts`, `quantities/accessTakeoff.ts` | `access_platform_takeoff`; `quantity_takeoff` line `platform.<kind>.ea`; `building_schedule` kind `platform`. |
| Persistence | `validateAccess.ts` | kind, resolved parameters (parsed with the zod spec), part ids that point back with `assemblyId`, positive generation. |

Decisions (owner delegated, quality first):

- **Names.** The civil earthworks command `add_platform` already exists and command names are global, so the steel ones are `add_access_platform`, `add_circular_access_platform`, `update_access_platform` (one command for both kinds: a field of the other kind is refused) and `access_platform_takeoff`. The spec rows for `add_platform`, `add_circular_platform`, `update_platform` and `platform_takeoff` (§4) mean these; the pack plans SC-STA-03 and SC-STA-07 were edited to the new names.
- **Deck framing.** `add_access_platform` takes a convex `boundary` / `bounds`, the bar direction and `framing`: `{ profile?, maxSpacing? }` generates secondary beams across the bars (n = ceil(extent / maxSpacing) bays, a beam at each of the n + 1 stations, so one under each end edge; defaults IPE200 and 1000 mm, named in `data.defaults`) with the top of steel exactly at the grating underside; `"existing"` bears the panels on the beams already in the model (what `add_grating` does). Panels are split at the beams with the M2 code (`splitPanels`). A beam reaches across the strips on both sides of it, so a trapezoid deck is carried over its whole width. Primary beams, columns and base plates are not generated (the beam ends are the user's to carry).
- **Railing.** `railing { edges?, height?, kneeRails?, toePlate?, postProfile?, railProfile?, postSpacingMax?, openings?, rulesets? }`; unset values come from the access rules exactly as in `add_railing` (height 1100 mm, toe plate 100 mm, knee rails to hold the smallest clear-space limit, posts 1500 mm), each named in `data.defaults`. Deck edges are boundary edge indices (`"all"` = one closed railing); `openings` (a gap or gated gap along the path) need exactly one railing run (`STA_RAIL_OPENING` otherwise). VC-STA-08: a 6000 x 3000 deck with an 800 mm gated opening has 17.2 m of rail.
- **Circular platform (§5.5).** ri = OD / 2 + gap (gap defaults to 50 mm), ro = ri + width; the vessel must be a `vertical_vessel` equipment (`STA_EQUIPMENT_NOT_VESSEL`) and `0 < elevation <= height`, level-relative (`STA_OUTSIDE_SHELL`). nb = ceil(sweep x ro / bracketSpacingMax) + 1 brackets (a full ring shares the first and last), UPN160 radial cantilevers from the shell to ro; one grating segment per bay (outer arc forwards then inner arc back, chords of at most 5 deg), its bars along the tangent at mid-angle. Without `bracketSpacingMax` the step is 8 deg: each bracket is then within 4 deg of perpendicular to the bars of its panels, which `check_grating` accepts (its rule is 5 deg and 10 mm of end cover, and the arc bulge of a wedge panel uses up part of the 10 mm). A larger spacing (the pack's 1500 mm gives 30 deg steps and 15 deg of skew) is allowed and `check_grating` then reports `STA_GRATING_SPAN_DIRECTION` for the skewed panels, which is true; `data.notes` states the skew when the add runs. A full ring has no ends railing (ignored).
- **True arc quantities.** `access_platform_takeoff` reports the sector as the closed form: `gratingAreaM2 = theta/2 (ro2 - ri2)`, `gratingMassKg` from it, `outerArcM` / `innerArcM`, `railingLengthM` along the true arcs (outer + inner + two radial ends, less openings), `outerRailPosts`, `bracketCount`, `innerRadiusMm` / `outerRadiusMm` (VC-STA-07, all within the pack's tolerances). `panelAreaM2` is the area of the chord polygons the platform is modelled with (0.13 % lower at 5 deg chords). The building takeoff (`quantity_takeoff` `grating.<type>.m2`) counts the modelled polygons.
- **Associativity (FR-STA-14).** The assembly stores the vessel as the parts were derived from it (`params.vessel`: centre, diameter, height). `access_platform_takeoff` re-derives the platform in memory and reports `stale: true` with the reason when the vessel moved or was resized or the beams under an `existing` deck changed; `update_access_platform { assemblyId }` with no field re-derives it (ids kept, parts added or removed as the new radius needs). Following is automatic where this lane owns the command and explicit elsewhere: `move_building_element` of the vessel re-derives the hosted platform in the same result (ids and marks kept; refused with the reason when the platform cannot follow). A vessel edit through the plant-equipment commands (`update_equipment` ...) does not touch the platform (those commands are outside this lane), so `check_access` reports `STA_PLATFORM_STALE` (fail, grade A, the same staleness test as the takeoff, with the reason in `source`) for every platform that no longer matches its vessel or beams: it never stays green, and `update_access_platform { assemblyId }` clears it.
- **Guard escape.** A part may change or disappear only in a result where the assembly's `generation` increased (a regeneration) or the assembly is deleted with its parts; editing the assembly mark together with a part, or deleting the assembly while parts survive, is refused.
- **Part ids survive regeneration.** `update_access_platform` gives the previous members, panels and railings (in creation order, per kind) their ids and marks again, mints new ones for extra parts and drops the surplus, so references (a ladder `arrivalSurfaceId`, the railing a ladder gate was cut in) stay valid. The assembly's `generation` rises by one, which is also what lets the guard tell a regeneration (assembly changed) from an edit of a part (assembly unchanged).
- **Overlap (`STA_PLATFORM_OVERLAP`).** Two platforms whose grating panels share area at the same walking-surface height (1 mm) refuse; platforms that only touch along an edge, or sit at another height, do not. The test is exact polygon overlap (edges crossing, or an interior point inside), on the stored 4-decimal outlines.
- **Edge protection for a platform.** (1) A gap between a walking surface and a vertical vessel shell that reaches the guard height above the surface is treated like the space between two rails when it is no wider than the largest guard-rail opening of the requested rulesets (ISO-GRD-GAP 500 mm, OSHA-GRD-MID 482.6 mm): the inner edge of SC-STA-03 (150 mm) is protected, 600 mm is not. (2) Railing runs are cut into pieces of at most 250 mm before the offset test, so a railing made of chords of an arc covers the chord edges of the grating. (3) The drop is sampled every 250 mm along an edge (at most 200 samples), the first and last inset by 5 mm instead of at the exact ends, so the end samples of two neighbouring sector panels stay inside each other and a gap left by a neighbouring slab in the middle of an edge is found (a regression test pins a 20..40 % gap). (4) The shell must stand at the surface: its base (level elevation) at or below the surface top and its top at least the guard height above it. Limit of the rule: the opening is the strictest ISO-GRD-GAP / OSHA-GRD-MID value, so a gap of 483..500 mm is closed with `iso_14122` alone and open with `osha_1910`; it is a guard-rail analogy, not a graded shell-gap rule, and a reviewer confirms it. Existing results are unchanged (the M2..M5 suites pass).
- **Ladder and stair.** `add_ladder attachTo` and `add_steel_stair toSurfaceId` accept a platform assembly id (the panel nearest to the base, or the one the stair top reaches, is the arrival surface). A through-exit ladder never edits a platform's railing (it is derived): it uses an existing gated opening, else reports `gate.status: "skipped"` with the exact `update_access_platform { railing: { openings } }` to run.
- **Other changes outside the lane** (needed by the element and the guard, small): `building/types.ts`, `building/model.ts` (`hostOf` for parts and for a circular platform's vessel; `withDependents` closes transitively, so deleting a vessel deletes its platform and the parts), `building/validate.ts`, `building/elements/elements.ts` (move refuses an assembly and its parts and makes a moved vessel's platform follow; `copy_level_elements` skips platform parts and says so: a platform is not copyable, add it on the target level), `building/evaluate/{entities,evaluateElements}.ts`, `building/exchange/{ifcBuild,ifcIndustrialExport}.ts`, `building/quantities/{scheduleBuild,takeoff}.ts`, `industrial/common/memberSupport.ts` and `industrial/evaluate.ts` (role `bracket`: the `add_steel_member` role enum gains it), `src/ui/panels/building/describeElement.ts` (label and one `case`), `docs/FEATURES.md` (regenerated), the tool-schema snapshot (four new tools; changed text of `add_ladder`, `add_steel_stair`, `check_access`, `building_schedule`, `add_steel_member`, `update_steel_member`), `blockedPlanCommands.json`.
- **Not in M6**: `imposedLoadKPa` and the platform loads into `check_steel_members` (built since: §13.11), support columns and primary beams, the platform width / headroom findings `STA_PLATFORM_WIDTH` / `STA_PLATFORM_HEADROOM` (the rows `ISO-PLT-WIDTH` / `ISO-PLT-HEADROOM` are loaded but not evaluated until M8, §13.10), the `include: "platforms"` filter of `check_access` (a platform id stands for its parts), `STA_ACCESS_NO_EGRESS` (the last row of SC-STA-03, `deferred` in the plan until M8; met since, §13.10), automatic follow of a vessel edit through the plant-equipment commands (reported as `STA_PLATFORM_STALE`; `update_access_platform` re-derives), a wedge-panel mode for `check_grating` (its perpendicular-support rule is a rectangular-panel rule; wide brackets are reported as skewed), plan symbols and DXF (M8), automatic gate openings for a ladder in a platform railing.

### 13.9 M7 as built (2026-11-02): pipe racks and the check_steel_members integration

| Part | Where | Notes |
| ---- | ----- | ----- |
| Element | `building/types.ts` `AssemblyKind` gains `pipe_rack` (the assembly of M6; its parts are `member` elements with `assemblyId`) | No new category. Columns (mark `SC<n>`), tier beams and struts (`SB<n>`, role `beam`), braces (`BR<n>`). A tier beam is the beam with rigid joints, a strut the pinned one (`rack/rackMeasure.ts` `rackMemberKind`): no new member role. |
| Commands | `rack/addPipeRack.ts`, `updatePipeRack.ts`, registered in `catalog.ts` (toolset `plant_structures`) | `add_pipe_rack`, `update_pipe_rack`. |
| Generation | `rack/rackSpec.ts` (stored zod spec), `rackParams.ts` (fields, defaults), `rackLayout.ts` (pure geometry, validation, caps), `rackBuild.ts`, `rackCommit.ts`, `rackMeasure.ts` | One command = one feature step = one undo; ids are the building counters, so replay re-mints identical ids. |
| Shared assembly machinery | `assembly/assemblyParts.ts` (slots, `placeMemberRuns`), `assemblyGuard.ts`, `definition.ts` (`sameAssembly`), `building/assemblyHandlers.ts` | The M6 platform helpers were generalised (files moved: `platform/platformParts` to `assembly/assemblyParts`, `platformGuard` to `assembly/assemblyGuard`, `platformDefinition` to `assembly/definition`; `railingRunsProblem` moved to `platform/platformRailing`). |
| Registry (M6 review suggestion) | `building/assemblyHandlers.ts`; `plugin.ts` `onInstall` registers `platformHandler` and `rackHandler` | `building/elements/elements.ts` no longer imports the structures plugin: `move_building_element` calls `followAssemblyHosts`, `check_access` and `check_steel_members` call `assemblyStaleReason`. A kind without a handler cannot follow a host (the move is refused) and reports itself as unhandled. |
| `check_steel_members` | `industrial/steelDesign/steelRackReport.ts`, `steelLineLoads.ts`, `steelSupportLoads.ts` | `data.racks[]` { assemblyId, mark, levelId, members, analysed, notAnalysed, failing, maxUtilisation, maxUtilisationMark, pipeLoadKn, steelMassKg, stale, staleReason }; `data.loads.lines[].bearers` (the weight each pipe or tray delivers to each steel member). |
| Stale rack | `check_access` `STA_RACK_STALE` (fail, grade A), `check_steel_members` (`racks[].stale`, `data.ok` false, summary and `warnings`) | Same test as the platform: a fresh derivation from the stored parameters differs from the members in the model. `update_pipe_rack { assemblyId }` with no field clears it. |
| IFC | `exchange/ifcPlatformExport.ts`, `building/exchange/ifcIndustrialExport.ts` | `IfcElementAssembly` `.USERDEFINED.` with ObjectType `PIPE_RACK` and `Pset_llullPipeRack`, aggregating the members; struts are `IfcMember` `.STRUT.`, columns `IfcColumn`, tier beams `IfcBeam`, braces `.BRACE.`. |
| Takeoff / schedule | `quantities/accessTakeoff.ts` | `quantity_takeoff` line `platform.pipe_rack.ea` (the members are ordinary steel lines); `building_schedule` kind `platform` lists racks too (members, steel kg). `access_platform_takeoff` and `update_access_platform` refuse a rack. |

Decisions (owner delegated, quality first):

- **Pipe loads were already integrated.** The load path of `check_steel_members` (pipes and trays crossing a beam with the underside at its top of steel, `add_pipe_support` supports, plant runs through `runPipes`, the standard or `spec.wallMm` wall of `pipeWeightPerMetre`) loads rack members like any other steel. M7 makes the rack the place where this is visible: `tiers` are TOP-OF-STEEL elevations, so a pipe whose underside is at a tier rests on the tier beams (a test with a DN100 line over 11 beams: `pipeLoadKn` = 60 m x kN/m, exact), and `data.racks[].pipeLoadKn` sums what each rack carries. A pipe 100 mm above the beams rests on nothing and stays a warning. The `spec.wallMm` consumer itself is covered by the PSC-M3 tests.
- **Origin and sides.** The origin is the first bent on the first column line; the rack extends to the left of `direction` (stored as a unit vector). Columns run from the level elevation to the highest tier; their roll puts the depth across the rack (roll pi/2 for a rack along X, the pipe-rack bent of INDUSTRIAL.md).
- **Bays.** `bentSpacing` is the largest bay: n = ceil(length / bentSpacing) equal bays (60 m at 6 m: 11 bents; 10 m at 3 m: 4 bays of 2.5 m). Explicit `stations` (ascending, from the origin) replace length + bentSpacing; `width` (two lines) or `baysAcross` (a tier beam per bay, rigid at both ends) replace each other. Struts `every_tier` (default), `top` or `none` run between consecutive bents on every column line at the tier's top of steel; `strutProfile` defaults to the tier beam profile (named in `data.defaults`).
- **Bracing.** `bracingBays` are 1-based (bay k between bent k and k + 1); every column-line plane of the bay gets one X per storey (grade to the first tier, then between tiers) with nodes at the column axis on the chord axis (grade at z = 0). It needs a `bracingProfile` and struts other than `none` (the chords of a braced panel for `check_steel_members`), else `STA_RACK_BRACING`. With `struts: top` the lower panels have no chord at their top: not refused, a reviewer decides.
- **No grid lines.** §4 said the generator makes grid lines. It does not: grid elements are shared and unlevelled, and `add_grid_columns` / `add_grid_beams` would fill every crossing with the building grid. Bents and column lines are named in the member notes with `gridPrefix` (`PRA3` = line A, bent 3; `PR3 T1` tier beam; `PRA T1 B2` strut; `PRA B1 P1 D1` brace) and in `data.stations` / `data.columnLineOffsets`.
- **Ids follow the labels.** A regeneration gives each member the id and mark of the previous member of the same role with the same note (bent / line / tier label), then fills the rest in creation order: adding a bent keeps every existing id, and a profile change keeps all. (The platform slots of M6 have no notes and stay positional.)
- **Caps and validity ranges.** At most 201 bents, 9 column lines, 12 tiers and 5000 members (the unit-mistake guard: `STA_RACK_SPACING` / `STA_RACK_TIERS` / `STA_INVALID_GEOMETRY`); bays and widths must exceed the larger column dimension; tiers strictly ascending, the lowest above the beam depth, consecutive ones more than the beam depth apart; `bentSpacing <= length`.
- **Racks not parallel to X or Y** are built, but `check_steel_members` analyses frames and bracing only in X / Y vertical planes: their members are `not analysed` (reason in the rows) and `add_pipe_rack` says so in `data.notes`.
- **Generic building commands.** `move_building_element` of the rack or any member is refused (the message names `update_pipe_rack`); `copy_level_elements` skips the members and reports it; `delete_level { deleteElements: true }` and `delete_building_element` of the assembly take the whole rack along; a part edit or delete is `CMD_DERIVED_GEOMETRY`. The building slice seed (`tests/helpers/pluginSliceSeeds.ts`) holds a braced rack, so the slice fuzz, hostile-input and lifecycle suites run over one.
- **Data size.** The add result carries the counts, lengths and mass and `partCount`, not the 3 x N id lists of the platform commands (`affected` and the assembly hold the ids): a 100-member answer stays within the 4000 characters `build_project` keeps for a mutating step.
- **Other changes outside the lane** (small): `building/elements/elements.ts` (registry, texts), `building/exchange/ifcBuild.ts` and `ifcIndustrialExport.ts` (strut type), `building/quantities/takeoff.ts` (schedule text), `docs/FEATURES.md` (regenerated), the tool-schema snapshot (two new tools; changed text of `building_schedule`, `check_access`, `check_steel_members`), `blockedPlanCommands.json` (SC-STA-04 left), the SC-STA-04 rows (the unevaluable `members[*].analysed` row became `data.racks[0].*`).
- **Not in M7**: the walkway option of §4 (grating + railing on one tier: use `add_access_platform` over the rack), the platform loads in `check_steel_members` (built since: §13.11), foundations, different widths or sections per bent, member end trimming (lengths are axis lengths).

### 13.10 M8 as built (2026-11-02): access graph, reachability, plan symbols, schedule

| Part                             | Where                                                                                                                                                                              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Access graph                     | `access/graph/{types,regions,surfaces,connectors,accessGraph,search}.ts`                                                                                                           | Pure, bounded, total. Nodes: `grade`, floor slabs (role `floor` only), loose grating panels, one node per platform / circular platform assembly (all its panels). Edges: ladders, steel stairs, concrete stairs (`ladder` / `stair` kinds, with clear width and rise) and touching surfaces (`adjacent`). Breadth-first routes from grade; edge-disjoint route count (unit-capacity augmenting paths).                                               |
| `access_graph`                   | `access/graph/accessGraphCommand.ts`                                                                                                                                               | Query: surfaces (mark, kind, level, top, area, connected, hops, route), connectors, ladders / stairs that meet no surface (`dangling` with the reason), `unreachable`. `surfaceIds` filters the list.                                                                                                                                                                                                                                                |
| `check_reachability`             | `access/reach/{checkReachability,evaluateTarget,valveTargets}.ts`                                                                                                                  | `{ targets?: { tag, kind, point }[], targetsFrom?: ['valves'], operatingHeightMm: { min, max, source }, maxHorizontalReachMm, gradeIsWalkable? }`. Data: `verdict`, `targets[]` (`surfaceId`, `heightAboveSurfaceMm`, `reachMm`, `connected`, `route`, `legs`, `candidates`, `ok`, `findings`), `findings`, `operatingHeight` (band and source echoed), `graph`, `unreachableSurfaces`, `sourceSkippedRuns`, `notEvaluated`, `reviewRequired: true`. |
| Platform rules in `check_access` | `access/platformChecks.ts`, wired in `checkAccess.ts` (`include` gains `"platforms"`, params `egressRoutesRequired`, `egressSource`; `data.platforms[]`, `data.checked.platforms`) | `STA_PLATFORM_WIDTH` (ISO-PLT-WIDTH 600 mm, A), `STA_PLATFORM_HEADROOM` (ISO-PLT-HEADROOM 2100 mm, A), `STA_ACCESS_NO_EGRESS`.                                                                                                                                                                                                                                                                                                                       |
| Plan symbols                     | `symbols/{planSymbols,planOutput,hatch,exportAccessPlan}.ts`                                                                                                                       | `export_access_plan { levelId?, formats?: ('svg'\|'dxf')[] }` -> `data.files[]` { name, format, content, sha256 } like `export_piping_ga`, `counts`, extent.                                                                                                                                                                                                                                                                                         |
| Schedule                         | `quantities/accessSchedule.ts`, hooked in `scheduleBuild.ts`                                                                                                                       | `building_schedule { kind: 'access' }`: one row per walking surface with level, top, area, legs, route (marks) and independent routes (up to 2); `NO ROUTE` without a ladder or stair.                                                                                                                                                                                                                                                               |
| Golden plan                      | `tests/golden/structuresPlans.ts`                                                                                                                                                  | `plant_access_structures`: vessel, half-round platform, caged ladder, deck with a steel stair, short pipe rack, then the graph, reachability, `check_access`, plan and schedule. Id-normalised snapshot and replay equality.                                                                                                                                                                                                                         |
| Codes                            | `codes.ts`                                                                                                                                                                         | New: `STA_NO_GRADE`, `STA_ACCESS_GRAPH_LIMIT`, `STA_TARGETS_INVALID`, `STA_TARGET_DUPLICATE` (refusals), `STA_TARGET_UNLOCATED` (warn), `STA_NOTHING_TO_DRAW` (refusal), and the existing `STA_OPERATING_HEIGHT`, `STA_REACH`, `STA_ACCESS_NO_EGRESS`, `STA_PLATFORM_WIDTH`, `STA_PLATFORM_HEADROOM` now emitted. `STA_UNKNOWN_ELEMENT` also covers an unknown level / surface id.                                                                   |

Decisions (owner delegated, quality first):

- **The graph (§5.7).** Grade is the elevation of the lowest level (a model without a level is `STA_NO_GRADE`; a basement level is therefore grade; the level and its elevation are reported as `gradeLevelId` / `gradeElevationMm` by `access_graph`, `check_reachability` and the `check_access` platform report, and choosing another grade level is open). A connector end meets a surface whose top is within 50 mm of the end and whose plan is within 600 mm; the nearest wins, grade first on a tie (a ladder standing on a slab on grade departs from `grade`). Two surfaces whose tops differ by at most 20 mm and whose outlines are within 10 mm are linked by an `adjacent` edge (the spec merged them; an edge keeps the route readable and the independent-route count correct), and a surface whose top is within 20 mm of grade stands on grade. Concrete stairs are included (start and the last flight's top; their foot is the level elevation, so a slab with a negative `offset` beyond 50 mm is not found). A ladder or stair that meets no surface at an end, or the same surface at both, is listed under `dangling` with the reason: never silent, never an edge. Slabs with openings keep their holes for the plan distance of a target.
- **Racks are not walking surfaces.** The M7 rack has no walkway (§13.9); a platform built over a rack is an ordinary platform. Rack members (and every member, column, wall and equipment above a deck) are headroom obstructions.
- **Bounded and total.** Caps checked before anything is allocated, refused with `STA_ACCESS_GRAPH_LIMIT`: 5000 slabs plus grating panels, 5000 ladders plus stairs, 400 000 exact outline contact tests, 5000 targets. Contact candidates come from an x-sweep over the node boxes with a height filter first. In `check_access` an over-the-cap model (or no grade) is a warning finding for the platforms ("could not be judged"), never a pass. Target evaluation is O(targets x surfaces) with a box prefilter instead of the R-tree of §5.7 (5000 targets on a few hundred surfaces are cheap; an R-tree is the next step beyond the 1000-surface budget).
- **Target selection (deviation from §5.7).** Candidates: surfaces at or below the point within `maxHorizontalReachMm` in plan (and grade when `gradeIsWalkable`, default true, which controls only whether grade may serve as an operating surface; routes always start there). The reported surface is the best by (1) inside the band and connected to grade, (2) inside the band, (3) connected, (4) any, the highest within a rank. §5.7 took the highest candidate; that is wrong for a valve reachable from grade and also above an unconnected mezzanine. SC-STA-07 and its variant are met by both rules. Points are absolute document-unit coordinates (z = elevation); the band, the reach and every length of the answer are millimetres.
- **No default for the band or the reach** (AF-31); the band's `source` is echoed in the answer and in every `STA_OPERATING_HEIGHT` finding. Findings are ruleset `project`, grade A, severity `fail` (a project-given limit binds), except `STA_TARGET_UNLOCATED` (warn).
- **Valve targets (`targetsFrom: ['valves']`).** The handwheel centre of every valve inline component of every routed run: centre + stem direction x catalogue stem height (the point `insert_inline_component` reports as `handwheelCentre`), tag = the component tag else its inline id. A valve whose row has no stem height is a target without a point: `STA_TARGET_UNLOCATED`, `ok: false`, verdict at least `warn`. A run that does not derive is named in `sourceSkippedRuns` (code of the failure). Millimetre documents only (`STA_TARGETS_INVALID` otherwise, as for the clash bodies). A tag used twice, explicit or from the model, is refused (`STA_TARGET_DUPLICATE`, the message names the valve inline ids): the tag selects the target.
- **Egress is also a `check_access` finding.** SC-STA-03 reads `data.findings[code=STA_ACCESS_NO_EGRESS]` on `check_access`, so the platform route lives in both commands from the same graph. `egressRoutesRequired` (1..4, default 1) asks for that many edge-disjoint routes to grade (a ladder plus a stair; two ladders on one platform; a second means of egress = 2); no graded rule gives the number, so it is a caller input with an `egressSource`, echoed in the finding. The default only requires a route.
- **Width.** A deck platform is judged on the minimum width of its (convex) outline, a circular platform on its radial width (`ro - ri`), against ISO-PLT-WIDTH (600 mm, grade A). It is the deck width between its edges: posts, toe plates and hand-rails are not deducted. Only with `iso_14122` (the row has no OSHA counterpart); under `osha_1910` alone `check_access` lists ISO-PLT-WIDTH and ISO-PLT-HEADROOM under `notEvaluated` ("judged only under iso_14122").
- **Headroom.** The clear height over the deck is the lowest underside above the deck top inside its plan: other slabs, gratings and platforms (top minus bar / slab depth), walls, columns, steel members (axis plus or minus half the larger section dimension, conservative) and equipment, excluding the platform's own parts and anything that starts at or below the deck (a column through the deck is a plan obstruction, not headroom). Ducts, ladders and stairs are not obstructions in the model and the answer says so (`notEvaluated`); pipes and cable trays are since §13.11. A deck with nothing above has `headroomMm: null` (nothing modelled), not a pass by a default height. Slab openings above are not subtracted (conservative).
- **Plan symbols (§6).** Model space in millimetres, +y up, whatever the document units, the same primitive list as SVG and DXF R12: platforms and gratings (S-PLAT / S-GRAT outlines, hatch along the bearing bars at 100 mm, at most 60 lines per panel, label "AS1 EL +3000"), ladders (S-LADR rectangle clear width x 300 mm with dividers, cage circle, facing arrow, "LD1 H=6000"), steel stairs (S-STAR outline, tread lines, landings, arrow, "SS1 UP 17 R"), railings (S-RAIL line along the guarded stretches with a 120 mm square at each post, gates on S-GATE). Concrete stairs keep the building plan symbol. Sizes are named drawing constants, not rules. `confirmExportControlled` applies as for the other exports.
- **Plans edited.** SC-STA-07 gave both `climbHeight` and `attachTo` to `add_ladder` (the command takes exactly one): `climbHeight` was dropped. SC-STA-03's deferred row became an expected row. `blockedPlanCommands.json` lost the SC-STA-07 entry.
- **Existing tests touched.** The platform edge-protection tests of `circularPlatform`, `platformReview` and the `checked` shape of `checkAccess` now name `include` without `platforms` (they test edges; the egress check has its own suites). A pre-existing `prefer-const` lint error in `pipeRack.test.ts` was fixed.
- **Other changes outside the lane** (small): `building/quantities/{scheduleBuild,takeoff}.ts` (schedule kind `access`), `ladder/ladderClearance.ts` (`obstacleOf` exported), `docs/FEATURES.md` (regenerated), the tool-schema snapshot (three new tools; changed text of `check_access` and `building_schedule`).
- **Not in M8**: targets from equipment (03 EQP nozzles / manways) and instruments (04 PID tags have no 3D position): `targetsFrom` accepts `valves` only; guard-rails as barriers between touching surfaces (a rail with no gap between two decks does not cut the route); a `gradeLevelId`; ducts as headroom obstructions (pipes and trays since: §13.11); clear width along stairs and ladders (stair headroom is built since: §13.11); a 3D reach envelope; the R-tree beyond 1000 surfaces; racks with walkways.

### 13.11 STA follow-ups (2026-11-04)

- **`check_clashes` bodies (item 1).** `plant/structures/clash/structuresClashBodies.ts` is a clash source registered in `onInstall` (`industrial/clash/clashSources`, the same extension point as the pipe runs; the only other edit is the tool description). Bodies, all `kind: solid` and all named by their element id (a report reads "hard LD1 × SB1"): ladder stiles (flat-bar section, roll as drawn), rungs (circumscribing square), cage bars and hoops (a hoop is chords of 6 x 5 degrees = 30 degrees: the 240 degree arc is 8 boxes), landing plates; steel stair stringers (section web x depth) and treads / landings (plates of the tread thickness); grating panels (depth of the bars); railing posts, rails and toe plates. A convex plate is one box when it is a rectangle in its own frame and otherwise at most 8 strips along its first axis, each boxed by its own extent (a wedge does not claim the notch of its bounding box). Pipe insulation envelopes need nothing more: an access body against an `envelope` body is an `insulation` clash (14.45 mm of top rail into the 50 mm insulation of a DN80 line in the tests).
  - Decisions: railing gates are not bodies (a gate swings, and the ladder that needs one passes through it); an element never clashes with the surface it leaves from or arrives on (slab or panel, with the members, panels and railings of that surface's assembly and the supports of a panel), with the railings hosted on it, or with the parts of its own assembly; the foot surface of a ladder / stair is found like an arrival surface (300 mm in plan, 50 mm in height); bodies are not filtered by level (as for pipes).
  - Hand-rails of a stair share the links of the stair (its arrival surface, that surface's assembly and railings), so a platform railed on all edges with a stair arriving on it reports no clash; a platform edge guard that really blocks the stair exit is not distinguished from that by the model.
  - Not done: the cage as a swept envelope for the climber (only the hardware is a body), plate holes (equipment openings in a panel are not subtracted: `add_equipment_openings` is the way), clearance bodies (no ladder front-clearance row is loaded).

- **Stair headroom (item 2).** `access/stairHeadroom.ts`, wired into `check_access` for steel stairs (`STA_STAIR_HEADROOM`, row `ISO-STR-HEADROOM`: ISO 14122-3 free height 2300 mm, grade B, so a breach is a `warn` plus the `STA_RULE_UNVERIFIED` companion; ISO only, the row has no OSHA counterpart: under `osha_1910` alone it is listed under `notEvaluated`). The pitch line joins the nosings (riser i at station s_i, height i x riser; flat over a landing). The stair plan (clear width x run from the first to the last riser) is sampled every 50 mm along and across; at each sample the vertical line above the pitch line is intersected exactly with every obstruction box and the least gap to an underside is the headroom (so the error on an obstruction edge is at most one sample step times the pitch slope, about 31 mm for 3000 / 180 / 280, towards a larger clearance). Obstructions: building solids through `elementBoxes` (steel, columns, walls, beams, equipment, building pipes and trays, concrete stairs), the clash bodies (spec-driven pipe runs WITH their insulation envelopes, and the other ladders, stairs, panels and railings), and slabs outside their openings. Not obstructions: the stair, its hand-rails, the surface it leaves from or arrives on with that surface's assembly (`accessLinks`, shared with the clash bodies), anything that ends at or below the pitch line. An obstruction through the stair reads 0. `data.stairHeadroom[]` = `{ stairId, headroomMm | null, obstructionId }` (null = nothing modelled above: never a pass by default height); a finding carries `location: "under <id>"`. A concrete stair keeps the row under `notEvaluated` (its slab headroom is a `check_clashes` check).
- **Live ladder back clearance (item 2).** `ladder/ladderClearance.ts` `liveBackClearance` runs the creation-time ray test against the current model (arrival surface excluded); `check_access` no longer lists `ladder-back-clearance` under `notEvaluated`. Pipes and cable trays (building elements and spec-driven runs, the latter with their insulation envelope: the envelope can reach a rung that the bare pipe misses) are objects behind the rungs, at creation too (`ladder/boxFootprint.ts`: convex plan hull of the box, z range). `add_ladder` therefore stores a smaller value than before when a pipe is behind it.
  - Not done: clear width along stairs and ladders (an obstruction narrowing the walkway needs a walking-height band that no loaded row gives), a ladder front-climbing-space row (not loaded), headroom of concrete stairs over their pitch line (`check_clashes` reports the slab).
- **`update_ladder`, `update_steel_stair` (item 3).** In-place edits (`ladder/updateLadder.ts`, `stair/updateSteelStair.ts`, registered in the catalog, toolset `plant_structures`): the id, mark, level, position, climb height / rise and arrival surface stay; the entities are regenerated by `commitBuilding`, the order of the building does not change, and the hand-rails hosted on a stair keep their ids and fields and are re-laid along the new nosing line.
  - `update_ladder { id, clearWidth?, rungPitch? | rungPitchMax?, exit?, fallProtection?, cage?, landings?, railExtension?, installedOn?, rulesets? }`: pitch as in `add_ladder` (`rungPitchMax` plans H / ceil(H / max) inside the ruleset band, infeasible = `STA_LADDER_PITCH_INFEASIBLE`); `fallProtection: "cage"` takes the ISO cage defaults for what is not given and keeps what the ladder had; any other protection drops the cage; cage options without a cage are refused; the back clearance is re-measured; with `exit: "through"` (given, or kept with a new `clearWidth`) the gated gap of the railing in front is cut or reused (`data.gate`, same statuses as `add_ladder`; a platform railing is read-only and the reason names `update_access_platform`). An existing gap is never closed or narrowed (`update_railing` does that).
  - `update_steel_stair { id, riserMax?, going?, width?, stringerProfile?, tread?, landings? | landingEvery?, landingLength? }`: the riser count is ceil(rise / riserMax) with equal risers; `landings` / `landingEvery` replace the landings, `landingLength` alone re-lengths them; a landing past the last riser or a flight under 2 risers is refused with the reason; the top must stay within 600 mm in plan of the arrival surface (`STA_NO_ARRIVAL_SURFACE` otherwise, so a longer or shorter run never leaves the stair hanging in the air). Not editable (delete and add): start, angle, rise, level, the side of a hand-rail, `railings`.
  - The remediation texts of the ladder and stair findings now name these commands.
- **Grating and platform loads in `check_steel_members` (item 4, FR-STA-15).** Every grating panel is a load surface next to the floor slabs (`industrial/steelDesign/steelAreaLoads.ts`, the only edit outside the structures folder besides the optional field `GratingElement.imposedLoadKPa`): the panel polygon is rastered like a slab, each cell bears on the nearest beam whose top of steel lies in the band under the panel (underside = top minus the bar depth, -60 / +20 mm). Dead load = the catalogue `massKgM2` x 9.80665 / 1000 kN/m² (NOT `floorDeadLoad`, which stays the slab finish allowance), imposed = the panel's `imposedLoadKPa` when set, else the `imposedLoad` of the check (default 5 kN/m², the named process-plant floor value of the existing parameter); no imposed load under equipment footprints, as on slabs; equipment standing on a panel is carried through it. `data.loads.floors[]` lists panels with `kind: "grating"` (`slabId` is the element id of the surface) and the `imposedKnM2` used; a panel with no beam under it is a warning like a slab. Hand check: 9.972 m² of 19-W-4 panels at +5 kPa add 1.5 x 5 x 9.972 = 74.79 kN to the ULS beam reactions.
  - Fields: `add_grating { imposedLoadKPa? }`, `update_grating { ids, gratingType?, imposedLoadKPa? }` (at least one), `add_access_platform`, `add_circular_access_platform` and `update_access_platform { imposedLoadKPa? }` (stored in the assembly parameters, copied to every generated panel, so a platform edit that changes only the load re-derives without making it stale). Not editable per panel of a platform (derived parts). There is no "clear back to default" value: set it to the default.
  - Behaviour change: before this, a platform's or a grating's weight and live load reached no beam in `check_steel_members`; a model with gratings now loads its beams (a utilisation can rise, a warning for a panel without a beam can appear).
  - Not done: a different deck load for the walkway of a pipe rack (no rack grating exists, §13.9), point / concentrated loads on gratings (the 1.4 kN OSHA / 300 lb point load), railing loads (OSHA 200 lb top-rail load: the posts are not analysed members), the check that the grating itself carries the load (`check_grating` does, at its own kPa).
- **Pipes and trays over a platform (item 5, part).** `ISO-PLT-HEADROOM` now counts pipes and cable trays as obstructions (`access/obstructions.ts pipeBoxes`): building pipes / trays and spec-driven runs WITH their insulation envelopes, by the same rule as the other obstacles (the underside must be above the deck top and the plan footprint, the hull of the projected box, must overlap the deck outline; the lowest box point is used, so a sloped pipe is a conservative lower bound). A pipe under or beside the deck is not an obstruction. Numbers: DN80 line at z = 3000 with 50 mm insulation, deck top at 1000: 2905.55 - 1000 = 1905.55 mm (fails 2100), the bare pipe would read 1955.55.
  - Left: ducts (no duct element has a box), ladders and stairs above a deck, the clear width reduced by posts or pipes at walking height.
- **Left of STA-FU (item 5 not done; nozzle / manway targets, guard-rail barriers and the wedge-panel check built since: §13.12).** `check_reachability` `targetsFrom` equipment nozzles / manways (03 EQP) and instruments; guard-rails as barriers between touching surfaces; a wedge-panel mode of `check_grating`; automatic follow of a vessel edit (`STA_PLATFORM_STALE` is still reported, `update_access_platform` re-derives); stair / ladder headroom against concrete stairs; clear width along stairs and ladders; a ladder front-climbing-space row; golden plan for the follow-ups (the unit suites `accessClash`, `stairHeadroom`, `ladderLiveClearance`, `updateLadderStair`, `gratingLoads`, `platformPipeHeadroom` carry the hand numbers).
- **Review fixes.** `imposedLoadKPa` of a grating must be a finite number >= 0 on load (`validateAccess.ts`; the platform spec schema already says min 0). The stair headroom adds the plan edges of every obstruction that meets the stair (and a point 0.01 mm either side) to the 50 mm stations, so a narrow bar or line between two stations is never missed. `check_access` builds the obstruction boxes, slabs and hosted-railing map once for all steel stairs. `update_ladder` reports in `data.gate` / the summary when `exit: "through"` has no arrival surface (status `skipped`) and when a change to `side_step` leaves a gated gap in its railing.

### 13.12 As built: STA-FU (second pass, 2026-11-06)

Items 1 to 4 and the pipes-over-platform part of item 5 were built in §13.11 (verified still in code before this pass: clash bodies, stair headroom, live ladder back clearance, `update_ladder`, `update_steel_stair`, grating loads in `check_steel_members`, `imposedLoadKPa`). This pass closes part of the "Left of STA-FU" list.

Built:

- **`check_reachability` `targetsFrom: ['nozzles', 'manways']`** (`access/reach/equipmentTargets.ts`). The flange face centre of every equipment nozzle (03 EQP `equipmentPorts`, the same point `equipment_ports` and the routing use), tag = port id `<equipment mark>:<nozzle mark>`. A nozzle whose `service` contains the word "manway" or "manways" (case-insensitive, not inside a longer word, not after "non-" / "non "; the equipment model has no separate manway kind) is kind `manway` and belongs to `manways`; every other nozzle is kind `equipment_nozzle` and belongs to `nozzles`, so asking for both never duplicates a tag. Any document unit (points are converted to mm; the valve source still needs mm). Equipment without nozzles gives no target. A tag clash with an explicit target is `STA_TARGET_DUPLICATE`. Tests: `reachabilityEquipment.test.ts` (heights from the flange z, `STA_OPERATING_HEIGHT` above the band, no route = `STA_ACCESS_NO_EGRESS`, metres).
- **Guard-rails as barriers between touching surfaces** (`access/graph/barriers.ts`, wired in `accessGraph.ts`). An `adjacent` edge between two surfaces is dropped when a `guardrail` railing covers the whole shared boundary: the outline of one surface is sampled every 50 mm (every length/2000 beyond 100 m) where it lies within 10 mm of the other, and every sample must have its foot point on a guarded stretch (25 mm slack at the ends) and lie within 150 mm in plan of it, the stretch standing on one of the two tops (50 mm). 150 mm is the set-back that edge protection already accepts between a rail and the edge line; a rail set back further does not separate (stated in the `access_graph` / `check_reachability` descriptions). A gap of 100 mm or more is always detected on outlines up to 100 m (it holds a sample 25 mm from both rail ends); a narrower one may be missed. All openings of the railing are cut out, gated ones too (a gate is passable), so a gap or a gate keeps the surfaces connected, and so does a railing on half of the boundary or a hand-rail. Two surfaces that only overlap (no shared boundary samples) are never separated. Grade contacts are not cut. `check_reachability` `notEvaluated` no longer says that guard-rails are ignored; it says a railing's height is not judged there. Tests: `railingBarrier.test.ts`.
- **Wedge panels in `check_grating`** (`grating/gratingSupports.ts` `spanRange`, `checkGrating.ts`). `SupportLine.slope` (ds/dp, required, 0 for a perpendicular support) records how a support converges with its neighbour. When the two supports of a panel converge (the radial brackets of a circular platform) the panel is judged on its WIDEST span, at the side edge farthest from the convergence; `spanMinMm` and `wedge` are reported next to `spanMm`. A curved outer edge is read at its bulge, which overstates the longest bar by 1/cos of the half wedge angle (0.23 % for 7.8 degrees), on the safe side. Parallel supports are unchanged (`wedge: false`, `spanMinMm == spanMm`). The 5 degree perpendicularity rule is not relaxed, so a wide-angle wedge (30 degree bays) is still reported as `STA_GRATING_SPAN_DIRECTION`. Hand numbers (OD 3000, ri 1650, ro 2650, 23 bays of 7.826 degrees): 225.2 mm at ri, 361.7 mm (to 362.6 mm at the bulge) at ro. Tests: `gratingWedge.test.ts`.
- **Golden plan** `plant_access_structures_followups` (`tests/golden/structuresPlans.ts`): nozzle and manway targets, `update_ladder`, `update_steel_stair`, a guard-rail between two decks, `access_graph`, `check_clashes`, `check_grating`, `check_access` (stair headroom), `check_reachability`; id-normalised snapshot and replay equality.

Left, with the reason:

- **`STA_PLATFORM_STALE` automatic follow of a vessel edit.** A platform is re-derived only by its own command. Following an equipment edit needs a post-command hook (an equipment command would have to re-derive the platforms that hang on it); `CadPlugin` has `guards` and `onInstall` but no after-command extension, and a core change was out of this lane's scope. `STA_PLATFORM_STALE` is still reported and `update_access_platform` re-derives. A hook in core is the proper fix.
- **Clear width along stairs, ladders and platforms (posts or pipes at walking height).** No loaded rule row gives the walking-height band and the width to hold, and AF-31 forbids inventing it; it needs a project input (`walkingBandMm`, source) before building.
- **Quarter / half-turn stairs.** `add_steel_stair` is a straight run with intermediate landings; turns need a plan-shape model for the landing, the stringer joint and the hand-rail path (new element geometry, IFC and clash bodies), too large for this pass and not half-built.
- **A nozzle kind field.** A manway is recognised by its free-text `service`; a `kind: manway` on the nozzle record (03 EQP) would replace the text rule.
- **Instruments as reach targets** (04 PID tags have no 3D position), **headroom of stairs / ladders over a concrete stair**, **ladder front climbing space row** (not loaded), **ducts as obstructions** (no duct box): unchanged from §13.10 and §13.11.

### 13.13 As built: STA-FU2 (2026-11-21): quarter / half-turn steel stairs, nozzle `kind: manway`

- **Turning landings.** `SteelStairLanding` (and the `landings[]` of `add_steel_stair` / `update_steel_stair`) takes `turn?: quarter_left | quarter_right | half_left | half_right`; absent = straight (no key stored, straight stairs are byte-identical to before). `steelStairLayout.ts` gives every flight its own plan frame (`StairFrame`: origin, angle, path-station shift) and the layout returns `frames`, `riserFrames`, `regions` (plan rectangles: one for a straight stair, else one per flight run and per turn landing) and `end`. Stations stay PATH stations (a landing counts its `length`), so `runMm` and the pitch line work as before.
  - Quarter turn: the landing is `width x length` (length >= width, refused otherwise with `STA_INVALID_GEOMETRY`, path `landings`, also when `update_steel_stair { width }` would break it); the next flight leaves through the side edge, flush with the far end of the landing, climbing 90 degrees left / right.
  - Half turn: the landing spans both flights (`2 x width + 4 stringer webs`); the return flight starts at the near edge, beside the first, climbing 180 degrees.
  - Hand-rails (`handrailPath`): the rail of a side follows the landing to the same-side rail of the next flight (one corner at a quarter turn, two at a half turn); `update_steel_stair` re-lays them.
  - `arrivalOf` / `update_steel_stair` judge the arrival surface at the real end of the stair (`stairEnd`), the access graph connector uses it as the top; headroom (`ISO-STR-HEADROOM`) samples each region in its own frame (the half-turn landing over its full width); the plan symbol draws one outline per region and the arrow along the last flight; IFC: one turning landing exports `QUARTER_TURN_STAIR` / `HALF_TURN_STAIR`, several landings with a turn `USERDEFINED`; takeoff, clash bodies and evaluation read the plates and stringers and need nothing else. Load validation rejects an unknown `turn`.
  - Rule: `OSHA-STR-LANDING` (grade B) is now judged on the quarter / half-turn landings of steel stairs only (landing length along the climb, `STA_STAIR_LANDING`, counted as evaluated and in `unverifiedRulesUsed` only when a checked stair has a turn); straight landings and concrete stairs stay under `notEvaluated`. The landing width equals the stair width by construction.
- **Nozzle `kind`.** `NozzleRecord.kind?: 'nozzle' | 'manway'` (`add_nozzle` / `update_nozzle` `kind`; kept by pump revisions; exposed on `ConnectionPort.kind`; validated on load: `kind must be one of nozzle, manway`). `check_reachability` `targetsFrom: ['manways']` reads the field; the service-text rule is kept only for records without a `kind` (legacy files), and a record with a `kind` is never judged by its service.
- **Ducts: skipped.** No duct entity exists in the model (the only `duct` hits are IFC name tables), so there is nothing to add to the obstruction set; revisit when an HVAC duct element exists.
- **Left:** `STA_PLATFORM_STALE` auto-follow (needs a core after-command hook), clear width (no rule source, AF-31), instruments as reach targets (04 PID tags have no 3D position), winder / spiral stairs, a turn at an auto-generated `landingEvery` landing (give `landings` explicitly), stringer joint detail at the turn (stringers are separate runs per flight, no knuckle plate), `check_steel_members` loads on the landing.

### 13.14 As built: STA-FU2b (2026-11-21): turns on `landingEvery` landings, stringer knuckles, landing loads

- **`landingTurn`** (`add_steel_stair`, `update_steel_stair`; needs `landingEvery`): one turn (`quarter_left | quarter_right | half_left | half_right`) for every generated landing, or an array with one entry per landing from the bottom (`'straight'` = no turn, no key stored). Landings are still `ceil(rise / landingEvery) - 1` at equal risers; the default landing length `max(width, 762 mm with osha_1910)` is already >= width, and an explicit `landingLength` below the width is refused with the same `STA_INVALID_GEOMETRY` (`landings`) as `landings[].turn`. Refused by name (`STA_INVALID_GEOMETRY`, path `landingTurn`): an array whose length is not the landing count, a single turn when `landingEvery` gives one flight, `landingTurn` without `landingEvery`; with explicit `landings` the existing "not both" refusal stands (put `turn` on each landing). The helper is `everyLandings` (`stair/steelStairPhases.ts`), shared by both commands.
- **Stringer knuckles.** `layoutSteelStair` returns `knuckles` / `knuckleFlights`: at each turning landing the stringer of each side continues from the end of the flight stringer, horizontally at the flight end height (`k x h - drop`), round the landing, then up one vertical leg of one riser h to the start of the same-side stringer of the next flight (`(k + 1) x h - drop`, no gap in z) (same corner rule as the hand-rail: one corner at a quarter turn; at a half turn the inner pair is joined across the well, 3 stringer webs, the outer one goes round the far edge, both far-edge points at web / 2 past it; the inner chain of a quarter turn ends at its corner, 4.25 mm short of the next stringer, so nothing doubles back). Hand numbers (width 800, UPN200, landing 1000 after riser 9): quarter turn 2004.25 + 2h = 2357.19 mm, half turn 3676.5 + 2h = 4029.44 mm of knuckle (five and six runs). Straight landings have none (stairs without turns are unchanged). Stringer mass / `quantity_takeoff` (`steelStair.steel.kg`, `stringer.m`), the evaluated stringers mesh, the IFC `STRINGER` members and the clash bodies (flight of the run before the turn) read the runs.
- **`check_steel_members` `stairLandingLoad: { imposedKPa, source }`.** The repo has no live-load row for stair landings (the access rules only carry geometry), so the value and its source are caller input. With it, each landing plate of every steel stair is a load surface (`data.loads.floors[]`, `kind: "landing"`, id `<stair id>:landing-<n>`): dead load = the tread type kg/m² (grating catalogue, or plate thickness x 7850) x 9.80665 / 1000, imposed = `imposedKPa` (not reduced under equipment: a landing is a walking surface), bearing on the beams at the landing underside (-bar depth -60 / +20 mm) whose plan extent meets the plate grown by the stringer depth, by the same 45 degree rule as gratings; no beam there -> a warning, not carried. A blank `source` or a negative `imposedKPa` is refused by name (no-op). Without the parameter landings are not loaded and a warning names `stairLandingLoad` for each stair with landings (no live load is assumed). The stringers and treads of the flights are not carried to the beams.
- **`update_steel_stair` `landingEvery` without `landingTurn`** keeps each previous turn when the regenerated landing count is unchanged; with another count the turns are dropped and named in the summary and `data.changed`.
- **Skipped (as in 13.13):** `STA_PLATFORM_STALE` auto-follow (core after-command hook), clear width (no rule source), instruments as reach targets (no 3D position for PID tags), winder / spiral stairs.

### 13.15 As built: STA-FU2c (2026-11-21): flight loads to the beams, winder and spiral stairs

- **Flight stringer + tread load carried to the beams** (`industrial/steelDesign/steelStairFlightLoads.ts`, called by `analyseSteelStructure` after the area loads). Only with `check_steel_members { stairLandingLoad: { imposedKPa, source } }`: the live load is the same caller input as the landings (no stair live-load row exists in `validation/sources.md`; the S7 row is geometry only), so the summary / tool description say it is caller input and without it flights are not loaded (`data.loads.stairFlights` is `[]`; the landing warning already names the parameter). Per flight: dead = tread kg/m² x tread plan area (grating catalogue or plate x 7850) + stringer mass/m x (both flight stringers + the knuckle runs of that flight) x 9.80665 / 1000; imposed = `imposedKPa` x tread plan area (landings are loaded separately as surfaces, not twice). Each flight is two simply supported stringers, so the foot and the top of the flight take half each, split between the two stringers: a point load (`addPointLoad`, direct) at each of the four stringer ends on the nearest beam in plan (grown by the stringer depth) whose top of steel is in the -tread thickness / +20 mm band under the surface the end rests on (top of riser `first - 1` at the foot, `last` at the top). `data.loads.stairFlights[]`: `flightId` (`<stair id>:flight-<n>`), areas, dead / imposed, carried dead / imposed, `endsOnBeams`, `unsupportedEnds`; a warning for each end with no beam, except the foot of the first flight (it may stand on grade). Test (`stairFlightLoads.test.ts`) hand calculation: width 800, h = 3000 / 17, flight 1 = 8 treads, flight 2 = 7, UPN200 stringers (2240 / 8h and 1960 / 7h), grating 19-W-4: dead / imposed per flight, half carried (top of flight 1 and foot of flight 2 on the landing beams), ULS beam reactions rise by 1.35 x dead + 1.5 x imposed of the carried half plus the landing.
- **Winder and spiral stairs** are a new element category `radialStair` (`building/types.ts`, `form: 'winder' | 'spiral'`) with two commands in `plant/structures/radial/`. The resolved geometry is stored (`plates[]` = every tread `{ corners, top }`, `runs[]` = section runs of `profile`), so there is no regeneration and no update command (delete and add again). Wired: evaluation (treads + sections meshes, layer S-STAR), IFC (`IfcStair` QUARTER_WINDING_STAIR / SPIRAL_STAIR aggregating one IfcStairFlight WINDER / SPIRAL and IfcMember STRINGER / POST), `quantity_takeoff` (`radialStair.tread.ea`, `radialStair.steel.kg`), document-load validation, move / shift, element list label.
  - `add_winder_stair { start, angle?, rise, riserMax, going, straightTreads, winders (>= 2), turn, width?, walklineOffset?, stringerProfile?, tread?, rulesets?, levelId? }`: n = ceil(rise / riserMax) equal risers; treads = n - 1 = `straightTreads` + `winders` + the rest (second flight, at least 1, else `STA_INVALID_GEOMETRY` path `straightTreads`). The winders turn 90 degrees round the inner corner of a width x width square (each 90 / winders degrees, clipped to the square); the second flight leaves through the side edge. Width default = the existing ISO preferred / OSHA minimum (recorded in `data.defaults`). Stringers: both sides of each straight flight and a sloped outer-edge run round the corner (6 runs); the inner corner has no stringer joint. Hand numbers (test): 800 / 17 risers / 3 + 3 + 10 treads: wedge areas 184 752, 270 496, 184 752 mm2, tread area 3.552 m2, top at [1240, 3200]; walkline 300 mm -> going 157.08 mm.
  - `add_spiral_stair { start, angle?, rise, riserMax, outerRadius, treadAngle (rad, 0 < a <= pi), turn, columnProfile (a CHS, required), tread?, levelId? }`: n - 1 sector treads of `treadAngle` from the column surface (CHS outside radius) to `outerRadius`, tread i tops at i x h, column over the whole rise; no overlap between treads is modelled, arcs are tessellated at 10 degrees. Reports `totalTurnDeg`, `risePerTurnMm`, `outerArcMm`.
  - **Rules: none checked, by design.** `validation/sources.md` S7 (OSHA 1910.25) and the ISO 14122-3 rows state going / rise / width for straight stairs; no row gives winder going, walkline position, spiral tread width, or headroom between turns. Both commands therefore refuse only geometric impossibilities (`STA_INVALID_GEOMETRY`: no tread left for the second flight, walkline wider than the stair, outer radius inside the column, non-CHS / unknown column, rise > 30 m, > 200 risers, twin, unknown level) and return `data.rules = { evaluated: false, reason }`; the summary says the same. `check_access` does not take `radialStair` ids (named refusal, unchanged). A cited winder / spiral rule row would add the check.
- **Not built (left):** `STA_PLATFORM_STALE` auto-follow. Design question for the owner: a platform's stairs / railings should follow a platform regeneration, but follow-up edits across elements need a core after-command hook (run after `execute` commits a step, with the affected ids, allowed to append further commands to the same step). Open points: does the hook run inside the step (so replay stays one-step-per-user-command and ids stay step-scoped) or as its own step; how a plugin declares which categories it follows (a `CadPlugin.afterCommand(doc, result)` field vs a derivation guard extension); and cycle protection. No hook was added. Also left: clear width (no rule source, AF-31), instruments as reach targets (04 PID tags have no 3D position), radial stairs in `check_access`, headroom, plan symbols, clash bodies, `check_steel_members` flight loads and hand-rails for `radialStair`, an inner-corner stringer joint on winders, `update_*` commands for `radialStair`, and flight loads on stairs whose supporting beams are modelled as other categories.
- **Tests:** `tests/unit/plant/structures/stairFlightLoads.test.ts` (5), `radialStairs.test.ts` (11), `stairLandingLoads.test.ts` updated (the ULS-gain test now includes the flights); contract snapshot (+2 tools), `docs/FEATURES.md`.

#### 13.15.1 Review fixes (2026-11-21)

- **BCF / IfcGuid:** `elementSeeds.ts` has `radialStairSeeds` (`[]` for an unknown profile or tread thickness <= 0; else the stair id, `:flight-1` and `:section-<i>` for each run whose sweep frame exists) and its switch is exhaustive (`never` check, no `default`). `bcfIfcGuidSchemas.test.ts` builds a winder and a spiral in its completeness fixture.
- **Load validation:** `riserCount` must be an integer in 2..200 (`MAX_RADIAL_RISERS`), `plates.length === riserCount - 1`, a spiral `sector` (new optional field: inner / outer radius, tread angle) must be sane. One winder and one spiral are in the building slice seed (`pluginSliceSeeds.ts`) for the slice fuzz.
- **Flight loads:** the beam band under a stringer end uses the thickness of the surface it rests on (slab thickness / grating bar depth of the surface found under the foot of the first flight or the top of the last flight; the tread for landing ends); the foot of the first flight is excused only at the lowest level elevation or with no slab / grating under it; a stringer end equidistant from several beams splits its load among them (1e-6 tie, as the area loads). Tests: slab arrival, tie, metre document, quarter-turn knuckle mass, elevated foot warning.
- **radialStair coverage:** exact analytic spiral tread area (`sector`) for quantities and kg; `building_schedule` kind `stair_radial`; clash bodies (tread strips + sections); default material class `galvanized_steel` (the map is typed over `BimCategory`); move test. Audit of every other category switch / Record (layers, marks, validate, evaluate, IFC, seeds, shift, material class): all carry `radialStair`. Left (as before): plan symbols, access graph / `check_access`, headroom, hand-rails, flight loads for radial stairs.

### 13.16 STA-FU2c follow-up (2026-11-21): branch coverage of `radialMeasure`

Branch coverage of `radial/radialMeasure.ts` was 75 %: the only unreached branch was a section profile missing from the catalogue (a loaded file). It is reachable, so it is tested, not removed (`radialStairs.test.ts`: no section mass, tread mass alone is the steel mass). Now 4/4 branches.

### 13.17 As built: STA-FU2c (second part, 2026-11-29): `update_radial_stair`, plan symbols of winder / spiral stairs

- **`update_radial_stair { id, start?, angle?, rise?, riserMax?, turn?, tread?, going?, straightTreads?, winders?, width?, walklineOffset?, stringerProfile?, outerRadius?, treadAngle?, columnProfile? }`** (`radial/updateRadialStair.ts`). One command for both forms: the given fields replace the stored inputs and the stair is re-resolved by the very generator the add commands use (`radial/radialResolve.ts`: `resolveWinder` / `resolveSpiral`, extracted from `add_winder_stair` / `add_spiral_stair`, which now call them), then committed through `commitRadial` with the existing element: id, mark and level are kept, the treads / sections entities regenerate (same `radialStair-<n>`, `:treads`, `:sections` ids), the step is replayable and the input document is not touched. `riserMax` defaults to the stored riser height (a smaller `rise` keeps the same riser size, a larger one adds risers); width of a winder defaults to the stored width. A field of the other form (winder-only `going`, `straightTreads`, `winders`, `width`, `walklineOffset`, `stringerProfile` on a spiral, or `outerRadius`, `treadAngle`, `columnProfile` on a winder) is refused by name (`STA_INVALID_GEOMETRY`, the field as path); unknown id / other category `STA_UNKNOWN_ELEMENT`; every add-time refusal (no straight tread left, walkline wider than the stair, non-CHS column, radius inside the column, unknown grating) applies unchanged; no field given is a no-op. Result data = the add result plus `changed[]`.
  - **Stored inputs.** The plates keep no `going`, `straightTreads`, `winders` or `walklineOffset`, so `RadialStairElement.winder?: { going, straightTreads, winders, walklineOffset? }` is stored by `add_winder_stair` (and re-stored on update); a spiral re-derives from `sector` + `profile`. A winder written by the first STA-FU2c commit has no `winder`: update refuses it by name (delete and add again). Load validation checks the field (`winder must be { going > 0, straightTreads >= 1, winders >= 2, walklineOffset > 0 } of a winder stair`).
  - Still no rule is checked; the walkline going is reported, never judged (no cited row, as §13.15).
- **Plan symbols.** `planSymbols` (`export_access_plan`, SVG / DXF) draws every `radialStair` on layer S-STAR: one closed outline per tread (the wedge and sector edges are the radial tread lines), the walk line (an open polyline through the tread centroids) with a two-line arrowhead at the top tread, and the label `RS1 UP 17 R` (S-TEXT) at the first tread. The symbol is read from the stored plates at export time, not a stored 2D entity set, so it follows an update with nothing to re-derive (L8 holds). A radial stair counts in `counts.stairs`. Not drawn, as for the straight stair: a cut line (no cut-line symbol exists for straight stairs either).
- **Left:** the inner-corner stringer joint on winders, `check_access` for radial stairs (no rule source), hand-rails, headroom, flight loads for radial stairs, `STA_PLATFORM_STALE` auto-follow, clear width, instruments as reach targets.
- **Tests:** `tests/unit/plant/structures/radialStairUpdatePlan.test.ts` (11); contract snapshot (+1 tool), `docs/FEATURES.md`, protocol bindings regenerated.
- **Review follow-ups (2026-11-29):** the walk line is drawn only with 2+ treads; `update_radial_stair` refuses a move onto another radial stair of the same form / start / angle / rise (the twin rule of the add commands, excluding itself); load validation also requires `straightTreads + winders < plates` and `walklineOffset <= width` (a targeted `winders = plates.length` mutation is in the plugin slice fuzz); `export_access_plan` names `stairs` as straight + winder + spiral.
