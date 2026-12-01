# Systems 02 ELC — Electrical containment and cabling for every context: functional specification

Gap id: **ELC** · Status: specification (no implementation) · Written 2026-11-30 · Decision: [SYS1](../../decisions/SYS1-generic-building-services.md) ·
Companions: [TECHNICAL_SPEC.md](TECHNICAL_SPEC.md) · [validation/README.md](validation/README.md) · Research: [../research/electrical.md](../research/electrical.md)
· Origin: gap 12 S3P FR-S3P-06..09 (plant parity), widened by the owner to every context.

## 1. Summary

One electrical module for **containment** (cable ladder, tray, wire-mesh basket, trunking, conduit, busbar trunking, underfloor
ducting, duct banks and trenches), **cables** (power, control, instrumentation, data, fibre, fire-safety) routed through that
containment, and the **checks** every context needs (fill, segregation, bend radius, pulling tension, load per span, voltage drop,
derated capacity, short-circuit withstand). It serves offices and homes (conduit, trunking, basket), hospitals (safety-service
routes, medical IT), data centres (dense ladders and baskets, TIA-569 fill, busway), factories (heavy ladders, VFD cable
separation), tunnels and rail (wall ladders, troughs, circuit integrity), solar farms and substations (duct banks, trenches),
ships and offshore (IEC 60092 / 61892 trays, transits) and process plants (cableways with segregation by signal type,
intrinsically safe separation, Smart 3D parity).

The containment geometry, the cable graph and the check engine are the same everywhere. **Regional rule sets** (NEC / NFPA 70,
IEC 60364 / BS 7671, TIA-569 / EN 50174, IEC 60092 / DNV) decide fill, separation, bend and sizing limits (SYS1 SYS-4).

Wire harnesses of machines, vehicles and aircraft (bundles on nail boards) are a different domain (research §6, EPLAN Harness)
and are out of scope (SYS1 O4).

## 2. Contexts

| Context                 | Containment                                                    | Governing rule sets                          | Fill rule                                       | Segregation rule                                                  | Special checks                                                      |
| ----------------------- | -------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------- |
| `office`, `residential`, `education`, `retail` | conduit, trunking (skirting / dado), basket, underfloor, busbar risers | IEC 60364 / HD 60364 / BS 7671 / NF C 15-100; NEC | NEC Ch.9 53/31/40 %; UK cable factor ≤ conduit / trunking factor (45 %) | voltage bands (IEC 60449 / BS 7671 528.1); EN 50174-2 A = S × P | voltage drop 3 / 5 %, Zs, conduit bends ≤ 360°                        |
| `healthcare`            | as above + medical IT and safety-service routes                | IEC 60364-7-710, BS 5839-1, EN 50200         | as above                                        | essential / safety services on separate routes; fire alarm separated | circuit integrity of safety circuits, LSZH cables                    |
| `data_centre`           | overhead ladder / basket, fibre duct, busway, legacy underfloor | TIA-942 / 569, BICSI 002, EN 50600, EN 50174-2 | TIA-569: 25 % at installation, 50 % max, 150 mm max depth | power and data on separate tiers; A = S × P                        | tray weight per span, fibre bend radius                              |
| `industrial_hall`       | ladder, heavy tray (NEMA VE 1 / IEC 61537), busway, conduit drops | IEC 60364, NEC 392, IEC 60204-1             | NEC 392.22 / project %                          | power vs control / instrumentation (EMC), VFD motor cables apart   | grouping derating, SWL vs span, motor-start voltage drop             |
| `tunnel_rail`           | wall ladders, troughs, catenary (IFC4.3)                        | EN 50575 CPR (B2ca), IEC 60331 / EN 50200    | project %                                       | fire-safety circuits separate and fire-rated                       | circuit integrity 90–120 min                                         |
| `substation_energy`     | duct banks, trenches, ladders in control buildings              | IEC 60287, IEEE 835, NEC 310.60 / 300.5, IEC 62548 | conduit 40 %                                   | DC / AC MV / LV / control / comms in separate ducts                | soil thermal resistivity (input), cover depth                        |
| `marine_offshore`       | ladder / tray (supports ≤ 2 m), transits / MCT                  | IEC 60092-352 / -401, IEC 61892-4, DNV       | bunching ≤ 6 without derating (DNV)             | duplicated essential feeds on separate routes, fire zones          | transit fill, splash-zone fixing                                     |
| `process_plant`, `hazardous_area` | cableways, ladders on racks, Ex conduit or armoured + Ex glands, buried ducts | IEC 60079-14, NEC 500–505, IEC 60364, NEC 392 | NEC 392.22 / fill efficiency                    | segregation levels by signal type; IS ≥ 50 mm or earthed partition, light-blue | Ex zone of the route, gland type, IS separation                     |

## 3. Personas

Operator (AI agent with the CLI); electrical engineer (sizing, segregation, signs rule sets); installer / contractor (pulling
plans, schedules); data-centre designer (pathways, fill, weight); Ex / HSE engineer (hazardous-area routes).

## 4. Scope

In: containment specs and routing with fittings and tiers, barriers / partitions, supports (pack 03), cables from lists or created,
routing through the containment graph, cable schedules, fill / segregation / bend / pulling / load checks, cable sizing checks
(derating, voltage drop, adiabatic, loop impedance) from inputs, takeoff, IFC.
Out (SYS1 O3 / O4): distribution design (boards, protection coordination, load flow, arc flash), lighting design, wire harnesses.
The data model leaves room: a cable carries `circuitRef`; boards are equipment with electrical ports.

## 5. Functional requirements

| Id        | Requirement                                                                                                                                                                                                                                                                     | Contexts | Priority |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------- |
| FR-ELC-01 | **Containment specs** (revisioned, approved): type (ladder, tray perforated / solid, basket, trunking, conduit rigid / flexible / EMT / RMC / PVC, busway, underfloor, duct bank, trench), sizes, loading depth, material and finish, fittings (horizontal / vertical bends with radius, tees, crosses, risers, reducers), covers, barriers, load class (IEC 61537 SWL at span / NEMA VE 1 class). | all | MUST |
| FR-ELC-02 | **Route containment** by compass legs / via points with automatic fittings, tiers (stacked runs at a pitch), drops and risers, barriers that split a tray into partitions, anchored to level / absolute / ship frames (SYS-3); conversion of legacy `add_cable_tray`.                         | all | MUST |
| FR-ELC-03 | **Segregation classes** per run / partition (HV, MV, LV power, control, instrumentation, intrinsically safe, data, fibre, fire-safety, emergency, essential / non-essential) and a separation matrix from the rule set (distance or barrier per class pair).                         | all | MUST |
| FR-ELC-04 | **Cables**: from a cable list (CSV / XLSX: tag, type, cores × size, OD, weight per m, bend factor, class, from, to, circuitRef) or created; ends on equipment electrical ports, boards, spaces or points.                                                                           | all | MUST |
| FR-ELC-05 | **Cable routing** through the containment graph (shortest path over segments that accept the cable class, explicit via-runs allowed, drops to ports), deterministic; unroutable cables reported with the reason.                                                                | all | MUST |
| FR-ELC-06 | **Fill**: per segment / partition by the rule set: NEC Ch.9 conduit (53 / 31 / 40 %), NEC 392.22 tray (Σ diameters, Column 1 = 7/6 W, mixed Column 1 − 1.2 Sd, signal 50 / 40 %), UK cable-factor method, TIA-569 (25 % / 50 %, 150 mm), project percentage.          | all | MUST |
| FR-ELC-07 | **Bend radius**: cable minimum (factor × OD from the cable or the rule set, NEC 300.34 8× / 12×) against the containment bend radius on every bend the cable passes.                                                                                                          | all | MUST |
| FR-ELC-08 | **Pulling** (conduit and duct runs): tension along the path (straight T + w f W L, bend T e^{w f θ}), sidewall pressure T / R, weight-correction factor and jam ratio, maximum tension by conductor area; both pulling directions; conduit bend total between pull points ≤ 360°. | all | SHOULD |
| FR-ELC-09 | **Load per span**: cable weight per metre on each segment against the containment working load at the support span (NEMA VE 1 class or IEC 61537 SWL), with the support spans of pack 03.                                                                                       | all | SHOULD |
| FR-ELC-10 | **Cable sizing checks** from inputs (It or an imported ampacity table): derated Iz = It Ca Cg (grouping from the route: cables sharing a segment), IB ≤ In ≤ Iz, voltage drop (IEC Annex G / NEC CM method) with the route length, adiabatic S ≥ √(I²t) / k, loop impedance Zs ≤ Cmin U0 / Ia. | all | MUST |
| FR-ELC-11 | **Schedules**: cable schedule (routed length + termination allowance, via containment, class), containment schedule, pulling sheet per pull, circuit list by `circuitRef`.                                                                                                     | all | MUST |
| FR-ELC-12 | **Checks** with stable codes: fill, separation, bend radius, pulling, load / span, voltage drop, derating, adiabatic, Zs, unrouted cable, open containment end, Ex: route through a hazardous zone without the required cable / gland attribute, IS separation.                        | all | MUST |
| FR-ELC-13 | **Takeoff**: containment length by type / size, fittings, covers, barriers, supports, cable length by type, conduit by trade size.                                                                                                                                             | all | MUST |
| FR-ELC-14 | **Exchange**: IFC4 / IFC4X3 `IfcCableCarrierSegment` (CABLELADDERSEGMENT, CABLETRAYSEGMENT, CABLETRUNKINGSEGMENT, CONDUITSEGMENT), `IfcCableCarrierFitting` (BEND, CROSS / JUNCTION, REDUCER / TRANSITION, TEE), `IfcCableSegment` (CABLESEGMENT, BUSBARSEGMENT …), distribution systems (ELECTRICAL, COMMUNICATION, DATA, FIREPROTECTION, LIGHTING, SECURITY, EARTHING …), schedules in `export_handover`. | all | MUST |
| FR-ELC-15 | **Buried routes**: duct banks and direct-buried trenches with cover depth (rule set, NEC 300.5 / national), duct arrangement and fill; thermal rating is an input (IEC 60287 / IEEE 835 import-only).                                                                    | substation_energy, process_plant, tunnel_rail, industrial_hall | SHOULD |
| FR-ELC-16 | **Marine transits / MCT**: penetration blocks with module fill, linked to pack 03 penetrations.                                                                                                                                                                              | marine_offshore | COULD |
| FR-ELC-17 | **Units**: mm² and AWG / kcmil, mm and in, trade sizes, N and lb.                                                                                                                                                                                                            | all | SHOULD |
| FR-ELC-18 | **Plant parity**: Smart 3D Electrical (cableway / tray / duct bank / conduit routes from specs, fittings, barriers, signal type segregation, auto-routed cables, fill and max-fill check, cable schedule, cable markers) is covered (gap 12 S3P-ELE-01..08).                       | process_plant | MUST |

## 6. Workflows (CLI)

```bash
llull exec set_design_basis context=data_centre region=US ruleSets='["fill-rules@TIA569","separation","pulling","tray-load"]'
llull exec import_containment_spec spec=@basket_ladder.json
llull exec route_containment @overhead_tier1.json        # power ladder, segregation lv_power
llull exec route_containment @overhead_tier2.json        # data basket, segregation data
llull exec import_cable_list file=@cables.csv
llull exec route_cables all=true
llull exec check_electrical                              # fill, separation, bend, load, sizing
llull exec cable_schedule allowanceMm=1500
```

## 7. Acceptance criteria

| Id    | Criterion                                                                                       | VCs             |
| ----- | ----------------------------------------------------------------------------------------------- | --------------- |
| AC-01 | Voltage drop, derating, adiabatic and Zs equal the closed forms (IEC and NEC forms).             | VC-ELC-01..04, 10, 14 |
| AC-02 | Fill by NEC, UK and TIA rules equals the closed forms.                                          | VC-ELC-05, 09, 11, 12 |
| AC-03 | Pulling, jam, max tension, bends and bend radius equal the closed forms.                        | VC-ELC-06..08, 13, 16 |
| AC-04 | Separation and load per span.                                                                   | VC-ELC-15, 17   |
| AC-05 | One command set designs an office floor, a data hall, a factory, a tunnel, a ship and a plant.   | VC-ELC-18, 19   |

## 8. Risks

Ampacity tables (IEC 60364-5-52 B.52.2–13, NEC 310.16 beyond spot values), EN 50174-2 S / P tables, NEC 392.22(A) columns 2–4
are licensed: import-only (D9). Pulling friction is an input with a graded default. Ex rules need a qualified reviewer.

## 9. Open questions

| Id        | Question                                                                      | Default                                     |
| --------- | ----------------------------------------------------------------------------- | ------------------------------------------- |
| OQ-ELC-01 | Default segregation matrix per region?                                         | equal classes only share; project rule sets |
| OQ-ELC-02 | Grouping factor from the route automatically, or user-declared?                | automatic (cables sharing a segment), override allowed |
