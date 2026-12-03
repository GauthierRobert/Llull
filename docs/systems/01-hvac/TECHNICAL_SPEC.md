# Systems 01 HVC — Air distribution: technical specification

Companions: [FUNCTIONAL_SPEC.md](FUNCTIONAL_SPEC.md) (`FR-HVC-nn`) · [validation/README.md](validation/README.md) (`VC-HVC-nn`) ·
Decision [SYS1](../../decisions/SYS1-generic-building-services.md) · Shared pieces: [../03-services-coordination/TECHNICAL_SPEC.md](../03-services-coordination/TECHNICAL_SPEC.md)
(design basis, spaces, supports, penetrations, coordinates).

## 1. Baseline

llull has no duct object. Reusable: the compass-leg routing and stretch of 02 RTE (`plant/piping/route*.ts`), the spec store
with revision / approval / diff (`plant/spec/*`), equipment ports (`plant/equipment`), building rooms (`add_room`), clash
bodies and BVH, IFC writer (`building/exchange`), Colebrook iteration (`industrial/piping/pipeFlow.ts`).

## 2. Architecture

Plugin `hvac` (toolset `hvac`) in `packages/domain-aec/src/systems/hvac/`, slice `doc.systems.hvac` (SYS-1, SYS-2).

```
systems/
  shared/       linearRoute.ts (TR-HVC-01, factored from plant/piping), friction.ts (Colebrook + Altshul-Tsal), ruleSets.ts (TR-SVC-02)
  hvac/
    model.ts        HvacSlice, DuctRun, DuctPart, Component, Terminal, System
    spec/           spec schema, import, approval (reuses plant/spec store mechanics through a generic SpecStore<T>)
    route/          route_duct, branch, insert component (calls shared/linearRoute)
    flow/           airProperties.ts, equivalentDiameter.ts, friction.ts, fittingLoss.ts, network.ts (flow summation, index run)
    sizing/         equalFriction.ts, velocity.ts, transportVelocity.ts, staticRegain.ts
    airflow/        bases.ts: ashrae621, en16798, airChanges, sensible, itLoad, extractRates, capture (one function per rule)
    checks/         checkHvac.ts (rule codes §6), roomBalance.ts
    exchange/       ifcHvac.ts (registered with export_ifc through the building exchange hook)
    plugin.ts
```

### 2.1 Technical requirements

| Id        | Requirement                                                                                                                                                                                                                                                                 | FRs        |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| TR-HVC-01 | **Shared linear-route kernel** `systems/shared/linearRoute.ts`: legs, slopes, via points, ports, turn detection, stretch on port move; frame-aware (level / absolute / ship, SYS-3). Piping is migrated onto it with byte-equal 02 RTE plans and golden snapshots.         | 03         |
| TR-HVC-02 | **Cross-section model** `{ shape: 'round'; d } | { shape: 'rect'; w; h } | { shape: 'flat_oval'; major; minor } | { shape: 'flex'; d }` with area, perimeter, hydraulic diameter Dh = 4A/P and equivalent diameter De (Huebscher / Heyt–Diaz). Friction uses Dh and the real velocity Q/A; size equivalence uses De. | 01, 06, 07 |
| TR-HVC-03 | **Air state** per system: temperature, altitude (p from the ASHRAE barometric formula), ρ = p / (R T), μ (Sutherland), ν = μ / ρ; all flow functions take the state (no density correction factors).                                                                                   | 07         |
| TR-HVC-04 | **Network**: runs form a tree per system (loops refused `HVC_LOOP`); terminal flows sum to the source; each part has an inlet / outlet flow; paths terminal → source; index run = max path Δp; balancing Δp per path = index − path.                                          | 05–08      |
| TR-HVC-05 | **Loss models** per part: duct (Darcy), fitting (C × pv of the reference section, C from the spec row with source), component (C, Δp at a rated flow scaled by (Q/Qr)², or a curve), terminal (Δp at flow). A missing C is `HVC_LOSS_UNKNOWN`, never 0.                     | 04, 07     |
| TR-HVC-06 | **Sizing** per run: comfort methods round **up** to the spec list (equal friction: bisection on D, gradient monotone; velocity: D = √(4Q / πVmax)); transport methods round **down** (D ≤ √(4Q / πVmin)); rectangular: smallest spec w × h with De ≥ D_round and w/h ≤ aspect limit. | 06         |
| TR-HVC-07 | **Airflow bases** are pure functions keyed by rule-set id; each returns flow, the basis name and the rule-set values used (traceability, AF-11).                                                                                                                         | 05         |
| TR-HVC-08 | **Room balance**: Σ supply − Σ extract − transfer per space; sign and a cascade check against the space's required relation (rule set); indicative Δp only through a leakage-area model (`ELA`) when given, otherwise the sign.                                                | 11         |
| TR-HVC-09 | **Leakage**: duct surface area per system (perimeter × length + fittings), f = c p^0.65 with p = the system's test or design pressure.                                                                                                                                 | 10         |
| TR-HVC-10 | **Fan**: curve as (Q, Δp) table, monotone cubic interpolation; operating point = intersection with K Q² (bisection); affinity laws; SFP = P / Q.                                                                                                                        | 09         |
| TR-HVC-11 | Every limit and default is read from the active design basis (SYS-4); a contract test greps the plugin for numeric literals used as limits (allowlist: physical constants).                                                                                                | 12, 16     |
| TR-HVC-12 | IFC mapping (FR-HVC-14) and clash bodies (ducts with insulation, components with access envelopes as the `maintenance` aspect, pack 03 TR-SVC-08).                                                                                                                  | 12, 14     |

## 3. Data model (`doc.systems.hvac`)

```ts
interface HvacSlice {
  specs: Record<string, HvacSpec>;
  systems: Record<string, HvacSystem>;          // { id, name, type, air: { temperatureC, altitudeM? }, serves: spaceIds[], fanId? }
  runs: Record<string, DuctRun>;                // { id, systemId, specId, frame, section | 'auto', from: PortRef, to?: PortRef, legs, insulation? }
  components: Record<string, HvacComponent>;    // { id, runId, at, type, loss: LossModel, fireRating?, smokeClass?, filterClass? }
  terminals: Record<string, AirTerminal>;       // { id, systemId, spaceId?, port, type, designFlowM3s, flowBasis, loss }
  sizing: Record<string, SizingRecord>;         // last size_ducts result per system (method, target, per-run sizes) — re-applied on replay
}
type LossModel = { kind: 'coefficient'; c: number; source: string } | { kind: 'rated'; dpPa: number; atM3s: number } | { kind: 'curve'; points: [number, number][] };
```

Derived (re-derived on load, L8): duct parts, fittings, cut lengths, insulation shells, clash bodies, flows per part.

## 4. Commands (toolset `hvac`; all unbuilt)

| Command                      | Main params                                                                                                     | Result / refusals                                                                                     |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `import_hvac_spec` / `create_hvac_spec` / `approve_hvac_spec` | spec JSON / fields / reason                                                    | spec id; `HVC_SPEC_INVALID` (paths)                                                                    |
| `create_hvac_system`         | `name`, `type`, `air { temperatureC, altitudeM? }`, `serves[]`                                                   | system id                                                                                             |
| `hvac_airflow_from_spaces`   | `systemId`, `basis` (rule id), basis inputs (category, ach, ΔT, people density override …)                      | per space / terminal: flow + basis trace; `HVC_SPACE_DATA_MISSING`                                    |
| `add_air_terminal`           | `spaceId` or `at`, `systemId`, `type`, `designFlowM3s` or `fromBasis`                                            | terminal id + port                                                                                    |
| `route_duct`                 | `systemId`, `specId`, `section` or `"auto"`, `from`, `legs[]` / `via[]`, `to?`, `frame?`                         | run id; fittings; `HVC_NO_FITTING`, `HVC_PORT_MISMATCH`, `HVC_SIZE_NOT_IN_SPEC`                       |
| `insert_duct_component`      | `runId`, `at`, `type`, `loss`, ratings                                                                            | component id                                                                                          |
| `size_ducts`                 | `systemId`, `method equal_friction | velocity | static_regain | transport_velocity`, targets from the basis or explicit | per run: flow, exact, selected, gradient, velocity; `HVC_LOOP`, `HVC_NO_FLOW`                    |
| `hvac_pressure_drop` (ro)    | `systemId`                                                                                                        | paths, index run, ESP, balancing Δp per path                                                          |
| `hvac_fan_point` (ro)        | `systemId`, `curve`, `speedRatio?`                                                                               | operating point, power, SFP                                                                           |
| `hvac_leakage` (ro)          | `systemId`, `class`, `testPressurePa`                                                                             | area, leakage l/s, % of flow                                                                          |
| `hvac_room_balance` (ro)     | `spaceIds?`                                                                                                       | supply / extract / transfer per space, sign, cascade findings                                          |
| `check_hvac` (ro)            | `systemId?`                                                                                                       | findings §6                                                                                           |
| `hvac_takeoff` (ro)          | `systemId?`                                                                                                       | sheet area by gauge, lengths, fittings, components, insulation, hangers                               |
| `jet_fan_count` (ro)         | `requiredThrustN`, `fanThrustN`, `installationFactor`                                                            | count = ⌈T / (t k)⌉                                                                                    |
| `convert_*` (none)           | —                                                                                                                 | no legacy duct object exists                                                                          |

`set_design_basis`, `define_space`, supports, penetrations and coordinates are pack 03 SVC commands used here.

## 5. Algorithms

- Friction: Altshul–Tsal f' = 0.11 (ε / Dh + 68 / Re)^0.25, f = f' if f' ≥ 0.018 else 0.85 f' + 0.0028; Colebrook (iterated,
  `systems/shared/friction.ts`) is the reference (|f_AT / f_CW − 1| ≤ 1.6 %, VC-HVC-02). Δp / L = f / Dh × ρ V² / 2.
- Equivalent diameters: Huebscher De = 1.30 (ab)^0.625 / (a + b)^0.25; Heyt–Diaz De = 1.55 A^0.625 / P^0.25.
- Leakage: f = c p^0.65 (c by class A–D: 0.027 / 0.009 / 0.003 / 0.001 l/(s m² Pa^0.65)); SMACNA F = CL P^0.65.
- Airflow: ASHRAE 62.1 Vbz = Rp Pz + Ra Az, Voz = Vbz / Ez; EN 16798-1 q = n qp + A qB; ach Q = V n / 3600;
  sensible Q = P / (ρ cp ΔT); data centre cfm = 3.16 W / ΔT °F.
- Altitude: p = 101.325 (1 − 2.25577·10⁻⁵ Z)^5.2559 kPa; ρ = p / (287.055 T).
- Fan: affinity Q ∝ n, Δp ∝ n², P ∝ n³; operating point by bisection on Δp_fan(Q) − K Q².
- Powers via `pow` (C1); all functions pure, unit-tested against `validation/data/expected_closed_forms.json`.

## 6. Finding codes

| Code                       | Severity | Meaning                                                                   |
| -------------------------- | -------- | ------------------------------------------------------------------------- |
| `HVC_VELOCITY_HIGH`        | warning  | velocity above the rule-set limit for the part class and context          |
| `HVC_TRANSPORT_VELOCITY`   | error    | LEV / grease segment below its minimum transport velocity                 |
| `HVC_ASPECT_RATIO`         | warning  | rectangular aspect above the spec limit (default rule 4:1)                |
| `HVC_OPEN_END`             | error    | a duct port connected to nothing                                          |
| `HVC_UNSIZED`              | warning  | a run still `auto` after sizing                                           |
| `HVC_LOSS_UNKNOWN`         | error    | a part without a loss model                                               |
| `HVC_FIRE_DAMPER_MISSING`  | error    | a duct crosses a fire-compartment boundary (space purpose `fire_compartment`) without a fire / fire-smoke damper |
| `HVC_ACCESS_SPACING`       | warning  | access openings farther apart than the rule set (research §7, grade B)    |
| `HVC_NOISE_SCREEN`         | info     | regenerated noise screening above the space's NR target (grade B method)  |
| `HVC_PRESSURE_CASCADE`     | error    | room pressure sign / magnitude against the space requirement              |
| `HVC_SPEC_UNVERIFIED`      | warning  | draft spec or loss values without source                                  |

## 7. Exchange

IFC4: `IfcDuctSegment` (RIGIDSEGMENT / FLEXIBLESEGMENT), `IfcDuctFitting` (BEND, CONNECTOR, ENTRY, EXIT, JUNCTION, OBSTRUCTION,
TRANSITION), `IfcDamper` (BALANCINGDAMPER, CONTROLDAMPER, FIREDAMPER, FIRESMOKEDAMPER, SMOKEDAMPER, BLASTDAMPER, GRAVITYDAMPER,
BACKDRAFTDAMPER …), `IfcAirTerminal`, `IfcAirTerminalBox`, `IfcFan`, `IfcFilter`, `IfcDuctSilencer`, `IfcUnitaryEquipment`,
`IfcDistributionSystem` with ventilation / air-conditioning type and Pset_DistributionSystemTypeVentilation; ports
`IfcDistributionPort` FlowDirection SOURCE / SINK nested by `IfcRelNests` and connected SOURCE → SINK (gap 08 D7).

## 8. Budgets

`size_ducts` + `hvac_pressure_drop` on a 5 000-part system ≤ 1 s; `check_hvac` on 50 000 parts ≤ 2 s (PERF1 corpus).

## 9. Milestones

| Milestone | Content                                                                                 | FRs                    | Effort |
| --------- | --------------------------------------------------------------------------------------- | ---------------------- | ------ |
| HVC-M1    | linear-route kernel extraction (piping byte-equal), cross-sections, spec, systems, `route_duct`, fittings | 01–03, TR-01/02 | 2.5 wk |
| HVC-M2    | flow engine, airflow bases, sizing (equal friction, velocity, transport), pressure drop, leakage | 05–07, 10        | 2 wk   |
| HVC-M3    | components / terminals, checks, takeoff, IFC                                             | 04, 12–14              | 2 wk   |
| HVC-M4    | balancing, fan point, room balance / cascades, jet fans, units                           | 08, 09, 11, 15, 16     | 1.5 wk |

## 10. Test map

| Test file (to build)                                   | VCs                   |
| ------------------------------------------------------ | --------------------- |
| `tests/unit/systems/hvac/flow.test.ts`                  | VC-HVC-01, 02, 12     |
| `tests/unit/systems/hvac/sizing.test.ts`                | VC-HVC-03, 10, 11     |
| `tests/unit/systems/hvac/pressureDrop.test.ts`          | VC-HVC-04, 13         |
| `tests/unit/systems/hvac/airflowBases.test.ts`          | VC-HVC-05..09         |
| `tests/unit/systems/hvac/takeoffIfc.test.ts`            | VC-HVC-14, 18         |
| `tests/unit/systems/hvac/contextPlans.test.ts`          | VC-HVC-16, 17 (plans) |
| `tests/unit/systems/genericContexts.test.ts` (**built**) | VC-HVC-19             |

## 11. As built (gap 12 S3P-M4, HVC-M1 and parts of HVC-M2 / M3, 2026-12-02)

Plugin `hvac` (toolset `hvac`) in `packages/domain-aec/src/systems/hvac/`, slice `doc.systems.hvac`; equipment service ports in plugin `servicePorts`
(`systems/ports/`, slice `doc.systems.ports`, command `add_equipment_port`); friction in `systems/shared/friction.ts`. No core change.

| Area | Built | Tests |
| ---- | ----- | ----- |
| Spec | `import_hvac_spec`, `create_hvac_spec`, `approve_hvac_spec`: shapes, round / rect / flat-oval size lists, gauges, roughness, aspect and velocity limits (with source), fitting rows `elbow`, `elbow90`, `elbow45`, `tee`, `takeoff`, `transition`, `end_cap` with radiusFactor and loss coefficient + source (never defaulted) | `commands.test.ts` |
| Systems, air | `create_hvac_system` (supply / return / exhaust / outdoor; temperature, altitude: barometric pressure, ideal-gas density, Sutherland viscosity; standard air 1.204 kg/m3, 1.516e-5 m2/s when neither is given); `route_duct` creates a supply system on first use | `flow.test.ts` (VC-HVC-12) |
| Route | `route_duct` from an HVAC port, a point or a run (`atMm` interior = tee / take-off branch, = run length = in-line continuation with a transition row when the section changes), `to` a port; spec elbow at every turn (radius = radiusFactor x the duct dimension in the turn plane, mitred without one); size `auto` or a spec size; derived bodies per segment, elbow, component, terminal | `commands.test.ts` |
| Components, terminals | `insert_duct_component` (dampers, silencer, VAV, filter, coil; loss as coefficient or rated drop scaled by (Q/Qr)^2), `add_air_terminal` (end or side take-off, design flow, drop at design flow) | `commands.test.ts` |
| Flow, sizing, drop | network tree per system (runs start on a port, a point or an earlier run: no loop can form), terminal flows summed upstream; `size_ducts` equal friction (bisection on the Altshul-Tsal gradient, round up), velocity (round up), transport velocity (round down); rect / flat oval by De (equal friction) or area (velocity) within the aspect limit; one size per run for its inlet flow; `hvac_pressure_drop` per path (friction per flow interval on corner-to-corner lengths, elbow / tee / takeoff / transition C x pv, components, terminals), index path only when every path is complete (else the largest known sum, balancing null), balancing; a tee / take-off row may refer C to the branch velocity (`velocityReference`); sizing refuses when a grown elbow would swallow a component, side terminal or branch | `sizingPressure.test.ts` (VC-S3P-03, 04, VC-HVC-10), `../reviewFixes.test.ts` |
| Checks, takeoff | `check_hvac`: HVC_OPEN_END (also a duct no longer on its port after the unit moved), HVC_UNSIZED, HVC_VELOCITY_HIGH, HVC_ASPECT_RATIO, HVC_LOSS_UNKNOWN, HVC_SPEC_UNVERIFIED, HVC_RUN_BROKEN, HVC_NO_FLOW (counts.byCode lists every code); `hvac_takeoff` sheet area by gauge, length by size, counts; To Do provider `check_hvac` | `checkTakeoffIfc.test.ts` (VC-S3P-05, VC-HVC-14) |
| Exchange, clash | IFC4 IfcDuctSegment (RIGIDSEGMENT), IfcDuctFitting (BEND, JUNCTION, TRANSITION), IfcDamper (BALANCING / FIRE / SMOKE / FIRESMOKE), IfcDuctSilencer, IfcAirTerminalBox, IfcFilter, IfcCoil, IfcAirTerminal with an IfcDistributionPort (SINK supply, SOURCE extract) by IfcRelNests, IfcDistributionSystem per system; clash bodies per segment, elbow chord and component, connected to the start equipment and the parent body at a junction | `checkTakeoffIfc.test.ts` |

| Insulation, lining | spec `coverings` rows `{ id, kind: insulation or lining, material, thicknessMm, roughnessMm? (lining), source? }` (import / create_hvac_spec); a run holds `insulationId` / `liningId` (`route_duct` params, `set_duct_covering` on runIds / a system, `clear`). A lining shrinks the FREE section by its thickness on every side: velocity, Altshul-Tsal friction (lining roughness when the row has one, else the spec roughness), pressure drop, `check_hvac` velocity and `size_ducts` (the sheet size is chosen so its free section meets the target; spec sizes stay sheet sizes) use it; a row the spec lacks or a lining that fills the duct is `HVC_COVERING_INVALID` (a run whose spec edit breaks it is marked broken; load validation rejects it). Insulation grows the outer envelope: `envelope` clash bodies per segment and elbow chord (the `insulation` aspect; `physical` stays the sheet), `hvac_takeoff` `coverings[]` by type with `totalInsulationM2` / `totalLiningM2` (sheet perimeter x corner-to-corner length), IFC4 `IfcCovering` (INSULATION; lining USERDEFINED / LINING) per duct segment and fitting by `IfcRelCoversBldgElements`, material + thickness as `IfcMaterialLayerSet` and `Pset_llullHvacCovering`; a covering without source is `HVC_SPEC_UNVERIFIED` | `covering.test.ts` |
| Airflow from spaces | `hvac_airflow_from_spaces`: bases `air_changes` (Q = V n / 3600), `ashrae_62_1` (Vbz = Rp Pz + Ra Az, Voz = Vbz / Ez), `en_16798_1` (q = n qp + A qB), `sensible_load` (P / (rho cp dT), system air density, cp 1006 J/(kg K) unless given), `it_load` (cfm = 3.16 W / dT degF); spaces of `define_space` (box / prism area x height) and rooms of `add_room` (plan area x level height or `roomHeightMm`); EVERY rate is an explicit param (people by count, density or per space; loads per space), each result lists the basis and the values used; `assign: true` (with `systemId`) stores the requirement `doc.systems.hvac.requirements["<systemId>/<spaceId>"]` and sets the design flow of the system terminals whose `spaceId` is the space, equally or by `shares` weights (all terminals of the space); requirements are re-derived by the plugin `reconcile` when the space geometry or system air changes (flows only: re-run `size_ducts`), and replay re-runs the command; `HVC_SPACE_DATA_MISSING` (unknown space, no volume, missing basis input, named), `HVC_AIRFLOW_INVALID` | `airflow.test.ts` (VC-HVC-06, 07, 08, 11) |
| Fans | `insert_duct_component` type `fan` with `fan { curve, powerCurve?, efficiency?, source? }` (no path loss, IFC `IfcFan`); `hvac_fan_point`: curve (>= 3 points, flow strictly increasing, pressure not increasing) by Fritsch-Carlson monotone cubic, system curve K Q^2 from the index path drop at the design flow (+ `externalStaticPa`), crossing by bisection, `speedRatio` by the affinity laws, shaft power from a power curve or an efficiency, SFP = P / Q; `HVC_PATH_INCOMPLETE`, `HVC_FAN_INVALID`, `HVC_FAN_NO_POINT`; `jet_fan_count` = ceil(T / (t k)) | `fan.test.ts` (VC-HVC-13, 15) |

Not built (HVC-M2..M4): static regain, leakage, room balance / cascades, jet-fan placement spacing, fire-damper crossing check, design-basis rule sets read at
run time (limits come from the spec or the command), flexible ducts, splitting a routed run, straight-through tee losses (only branch coefficients are modelled),
the context plans SC-HVC-01..08 beyond their registered steps (the design-basis, leakage, room-balance and ship-frame steps are not).


### S3P-FU2 follow-up (HVAC, 2026-12-03)

`split_duct_run { runId, atMm }` (Insert Split) cuts a routed run in two on a straight stretch: the first run keeps id, start and start connection and ends at the cut; a new
run (`duct-<step>.<k>`) continues in line (`from: { run, atMm: cut }`) with the remaining legs, the end port, and the components, terminals and branch runs downstream
(positions re-based). `divide_duct_run` (Division) splits the same way and gives the downstream run another size, shape and / or spec; the transition is the existing
in-line one (spec `transition` row of the upstream shape: HVC_NO_FITTING without; loss and `hvac_takeoff` count it). Refusals: HVC_SPLIT_INVALID (outside the run, on a corner or
inside an elbow's tangents, a half that does not derive), HVC_SPLIT_BLOCKED (inside a component, exactly on a branch or terminal). Elbow radius: a run may carry
`elbowRadiusFactor` (`route_duct` param, `set_duct_elbow_radius`, omitted = back to the spec row), replacing the spec row `radiusFactor` for its turns (the loss coefficient stays
the row's); load validation uses the same bound (`ELBOW_RADIUS_FACTOR_MAX`). Tests `tests/unit/systems/hvac/splitDivision.test.ts`.
