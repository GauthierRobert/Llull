# Systems 02 ELC — Electrical containment and cabling: technical specification

Companions: [FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md) (`FR-ELC-nn`) · [validation/README.md](validation/README.md) (`VC-ELC-nn`) ·
Decision [SYS1](../../decisions/SYS1-generic-building-services.md) · Shared pieces: [../03-services-coordination/TECHNICAL_SPEC.md](../03-services-coordination/TECHNICAL_SPEC.md).

## 1. Baseline

`add_cable_tray` (building, `CableTrayElement`: points, width, side height, free-text system; in clash and takeoff) is the only
electrical object. Reusable: the linear-route kernel (TR-HVC-01), spec store mechanics, equipment ports, spaces (pack 03),
supports (pack 03), the raceway findings sketched in gap 12 (superseded by this pack).

## 2. Architecture

Plugin `electrical` (toolset `electrical`) in `packages/domain-aec/src/systems/electrical/`, slice `doc.systems.electrical`.

```
systems/electrical/
  model.ts        ElectricalSlice, ContainmentRun, Partition, Cable, CablePath
  spec/           containment spec schema (types, sizes, fittings, load class), import / approve
  route/          route_containment (shared/linearRoute), tiers, barriers, drops, convert_cable_tray
  graph/          containmentGraph.ts (segments, nodes, capacities, classes), routeCables.ts (Dijkstra, deterministic ties)
  checks/         fill.ts (per rule set), separation.ts, bendRadius.ts, pulling.ts, spanLoad.ts, sizing.ts, exChecks.ts
  sizing/         voltageDrop.ts (IEC Annex G, NEC CM), derating.ts, adiabatic.ts, loopImpedance.ts
  schedules/      cableSchedule.ts, pullingSheet.ts, containmentSchedule.ts
  exchange/       ifcElectrical.ts
  plugin.ts
```

### 2.1 Technical requirements

| Id        | Requirement                                                                                                                                                                                                                                                         | FRs         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| TR-ELC-01 | Containment runs use the shared linear-route kernel (TR-HVC-01) with a rectangular or round section; fittings resolved from the spec by turn angle, plane (horizontal / vertical inside / outside) and size change; tiers are runs offset by the pitch.          | 01, 02      |
| TR-ELC-02 | **Partitions**: a run with `barriers` has `n + 1` partitions with widths; each partition is a separate graph edge with its own class and fill.                                                                                                                       | 02, 03, 06  |
| TR-ELC-03 | **Containment graph**: nodes at fittings, run ends, drop points and equipment ports; edges = partitions of segments (length, section, bend radius at the node, class, load class, span); built on demand from the slice (no stored graph, L8).                    | 05          |
| TR-ELC-04 | **Cable routing**: Dijkstra on length over edges whose class accepts the cable (separation matrix); ties broken by edge id; via constraints; result stored as the cable's path (edge ids) and re-validated on load; a containment edit re-routes affected cables or flags `ELC_ROUTE_BROKEN`. | 05          |
| TR-ELC-05 | **Fill** functions per rule-set kind: `conduit_area_percent(n)`, `tray_nec_392_22`, `uk_cable_factor`, `tia_569`, `project_percent`; each returns the value, the limit, the rule id and the governing cables.                                                    | 06          |
| TR-ELC-06 | **Pulling** walks the path in both directions: straight T += w f W L, bend T ×= e^{w f θ}; w from the cable arrangement (cradled 1 + 4/3 (d / (D − d))², triangular 1 / √(1 − (d / (D − d))²)); SP = T / R at each bend; max tension = factor × conductor area. | 08          |
| TR-ELC-07 | **Sizing checks**: Iz = It Ca Cg with Cg from the number of circuits sharing the most loaded segment (rule-set table) unless overridden; voltage drop u = b (ρ1 L cosφ / S + λ L sinφ) IB with L = routed length; S_min = √(I² t) / k; Zs_max = Cmin U0 / Ia. | 10          |
| TR-ELC-08 | **Span load**: Σ cable weight per metre on the segment × g against the working load at the actual support span (from pack 03 supports, else the spec's rated span).                                                                                                | 09          |
| TR-ELC-09 | All limits come from the design basis rule sets (SYS-4); no numeric limit literal in the plugin (contract test, as TR-HVC-11).                                                                                                                                     | 06–12       |
| TR-ELC-10 | IFC mapping (FR-ELC-14): segments, fittings, cables as `IfcCableSegment` with `IfcRelAssignsToGroup` to the system and `IfcRelConnectsElements` / containment association to the carriers they run in.                                                          | 14          |

## 3. Data model (`doc.systems.electrical`)

```ts
interface ElectricalSlice {
  specs: Record<string, ContainmentSpec>;
  runs: Record<string, ContainmentRun>;      // { id, specId, type, section, frame, from, legs, tierOf?, barriers?: number[], classes: SegregationClass[] }
  cables: Record<string, Cable>;             // { id, tag, type, cores, sizeMm2, odMm, kgPerM, bendFactor, class, from: CableEnd, to: CableEnd, via?: string[], circuitRef?, sizing?: SizingInputs }
  paths: Record<string, string[]>;           // cable id -> edge ids (derived by route_cables, stored for stability, re-validated on load)
  pulls: Record<string, PullDefinition>;     // { id, cableIds, from, to, frictionCoefficient, arrangement }
}
type SegregationClass = 'hv' | 'mv' | 'lv_power' | 'control' | 'instrumentation' | 'intrinsically_safe' | 'data' | 'fibre' | 'fire_safety' | 'emergency';
```

## 4. Commands (toolset `electrical`; all unbuilt)

| Command                                     | Main params                                                                                  | Result / refusals                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `import_containment_spec` / `approve_containment_spec` | spec JSON / reason                                                                 | spec id; `ELC_SPEC_INVALID`                                                                               |
| `route_containment`                         | `specId`, `type`, `size`, `class` or `barriers + classes`, `from`, `legs` / `via`, `tiers?`  | run id; fittings; `ELC_NO_FITTING`                                                                        |
| `convert_cable_tray`                        | `elementIds` or `all`, `specId`                                                              | legacy trays become runs (ids kept in a map); `ELC_CONVERT_NO_SIZE`                                       |
| `import_cable_list` / `add_cable`           | file / rows / one cable                                                                      | cable ids; `ELC_CABLE_END_UNKNOWN`, `ELC_CABLE_DATA_MISSING`                                               |
| `route_cables`                              | `cableIds?` / `all`, `via?`                                                                   | per cable: path, routed length; `ELC_UNROUTABLE` with the blocking rule                                   |
| `cable_schedule` (ro)                       | `allowanceMm?`                                                                               | rows: tag, from, to, class, routed length, schedule length, via runs                                      |
| `pulling_sheet` (ro)                        | `pullId` or `cableIds`, `direction both`                                                      | tension trace, SP per bend, jam ratio, max tension; `ELC_PULL_TENSION`, `ELC_SIDEWALL`, `ELC_JAM_RATIO`    |
| `cable_sizing_check` (ro)                   | `cableIds?`, inputs (It or table id, Ca basis, IB, In, cosφ, U0, I²t, Ia)                    | Iz, voltage drop %, S_min, Zs_max, pass / fail per check                                                   |
| `check_electrical` (ro)                     | `scope?`                                                                                      | findings §6                                                                                              |
| `electrical_takeoff` (ro)                   | —                                                                                            | containment by type / size, fittings, covers, barriers, cable lengths                                     |

## 5. Algorithms

Formulas, constants and their sources are in `validation/data/rulesets/*.json` and `derive_expected.py` (IEC 60364-5-52 Annex G,
IEC 60364-4-43 k values, B.52.14 / B.52.17 rows, NEC Ch.9 Tables 1 / 4 / 5, NEC 392.22(A), IET On-Site Guide factors, TIA-569,
NEC 300.34, capstan pulling with weight correction, NEMA VE 1 classes). Code reads the same JSON rule sets.

## 6. Finding codes

`ELC_TRAY_FILL`, `ELC_CONDUIT_FILL`, `ELC_TRUNKING_FACTOR`, `ELC_SEPARATION`, `ELC_IS_SEPARATION`, `ELC_BEND_RADIUS`,
`ELC_CONDUIT_BENDS`, `ELC_PULL_TENSION`, `ELC_SIDEWALL`, `ELC_JAM_RATIO`, `ELC_SPAN_LOAD`, `ELC_DERATED_CAPACITY`,
`ELC_VOLTAGE_DROP`, `ELC_ADIABATIC`, `ELC_LOOP_IMPEDANCE`, `ELC_UNROUTED`, `ELC_ROUTE_BROKEN`, `ELC_OPEN_END`,
`ELC_EX_ROUTE` (route through a hazardous space without Ex attributes), `ELC_SPEC_UNVERIFIED`. Each carries the rule-set id and
value used.

## 7. Budgets

`route_cables` 2 000 cables × 5 000 edges ≤ 5 s (native `llull-compute route` graph search if missed, RS1 pattern);
`check_electrical` on that model ≤ 2 s.

## 8. Milestones

| Milestone | Content                                                                    | FRs             | Effort |
| --------- | -------------------------------------------------------------------------- | --------------- | ------ |
| ELC-M1    | specs, `route_containment` (fittings, tiers, barriers), `convert_cable_tray` | 01–03           | 2 wk   |
| ELC-M2    | cables, graph, `route_cables`, schedules, fill, separation, bend radius     | 04–07, 11, 12   | 2.5 wk |
| ELC-M3    | pulling, span load, sizing checks, takeoff, IFC                             | 08–10, 13, 14   | 2 wk   |
| ELC-M4    | buried routes, marine transits, units                                       | 15–17           | 1.5 wk |

## 9. Test map

| Test file (to build)                                    | VCs                        |
| ------------------------------------------------------- | -------------------------- |
| `tests/unit/systems/electrical/sizing.test.ts`           | VC-ELC-01..04, 10, 14      |
| `tests/unit/systems/electrical/fill.test.ts`             | VC-ELC-05, 09, 11, 12      |
| `tests/unit/systems/electrical/pulling.test.ts`          | VC-ELC-06..08, 13, 16      |
| `tests/unit/systems/electrical/separationLoad.test.ts`   | VC-ELC-15, 17              |
| `tests/unit/systems/electrical/contextPlans.test.ts`     | VC-ELC-18, 19              |
| `tests/unit/systems/electrical/ifc.test.ts`              | VC-ELC-20                  |
| `tests/unit/systems/genericContexts.test.ts` (**built**) | VC-ELC-21                  |
