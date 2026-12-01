# Systems 01 HVC — Air distribution (HVAC) for every context: functional specification

Gap id: **HVC** · Status: specification (no implementation) · Written 2026-11-30 · Decision: [SYS1](../../decisions/SYS1-generic-building-services.md) ·
Companions: [TECHNICAL_SPEC.md](TECHNICAL_SPEC.md) · [validation/README.md](validation/README.md) · Research: [../research/hvac.md](../research/hvac.md)
(every fact with URL and grade) · Origin: gap 12 S3P FR-S3P-01..05 (plant parity), widened by the owner to every context.

## 1. Summary

One air-distribution module for **every** ducted air system llull users design: office floors, hospitals and cleanrooms
(pressure cascades), data halls, homes (MVHR), factories and local exhaust ventilation (LEV), commercial kitchens, car parks,
tunnels, ship and offshore accommodation, and process-plant buildings (analyser houses, substations, control rooms under
overpressure). The physics (Darcy–Weisbach with Altshul–Tsal friction, fitting losses C·pv, leakage f = c·p^0.65, fan and
system curves) and the data (ducts, fittings, components, terminals, systems, ports) are the same everywhere; what changes per
context is the **airflow basis**, the **sizing rule** (comfort sizes up, LEV and grease sizes down to keep a transport
velocity), the **limits** and the **special checks**. Those are rule sets selected by the document's design basis
(`set_design_basis`, SYS1 SYS-4), never separate commands.

Smart 3D (the origin of this gap) only routes ducts and sizes a straight duct with a Flow Calculator (research §2.2, grade A);
Revit / MagiCAD size whole networks and balance them. llull targets the second level.

## 2. Contexts and what each needs (from the research context matrix)

| Context              | Airflow basis (rule set)                                                     | Sizing / limits                                        | Special components                                   | Checks specific to it                                     |
| -------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------- | --------------------------------------------------------- |
| `office`, `education`, `retail` | ASHRAE 62.1 Vbz = Rp Pz + Ra Az / EN 16798-1 categories; sensible load Q = P / (ρ cp ΔT) | equal friction 0.65–0.85 Pa/m, mains 5–7.5 m/s         | VAV / CAV boxes, diffusers, chilled beams, silencers | NR / NC, velocity, leakage class, fire dampers, SFP       |
| `healthcare`         | ASHRAE 170 / HTM 03-01 air changes (OR 20 / 22 ach), AIIR ≥ 12 ach            | moderate velocities, pressure-independent terminals    | HEPA terminals, UCV canopies, bubble-tight dampers   | pressure cascade sign and magnitude (−2.5 Pa AIIR), ach    |
| `laboratory_cleanroom` | ISO 14644 class → ach, UDAF 0.36–0.54 m/s, GMP ≥ 10 Pa between grades       | medium-pressure mains                                  | HEPA / ULPA, venturi valves, airlocks, fume hoods    | cascade, ach, face velocity, exhaust transport            |
| `data_centre`        | IT load: cfm = 3.16 W / ΔT °F (≈ 158 cfm / kW at 20 °F)                       | plenum / raised floor, containment                     | CRAH / CRAC, perforated tiles, EC fans               | N+1 redundancy, bypass, inlet temperature band             |
| `residential`        | Approved Document F / national rates (whole-dwelling 19–43 l/s, extract 13 / 8 / 6 l/s) | low velocity 2–3 m/s, small round / semi-rigid ducts | MVHR unit, valves, plenum boxes                      | bedroom noise, balance, condensation in cold zones        |
| `industrial_hall`    | dilution ach or heat removal; LEV capture × hood area                         | LEV: velocity ≥ transport (fume 10–18, dust 18–23 m/s) | hoods, dust collectors, blast gates, roof fans       | transport velocity on every segment, make-up air ≈ exhaust |
| `commercial_kitchen` | appliance-based extract (VDI 2052 / EN 16282)                                 | grease duct ≥ 2.54 m/s (500 fpm)                       | canopies, grease filters, fire-rated grease duct     | velocity floor, access openings, fire rating              |
| `car_park`           | UK 6 / 10 ach (normal / fire); US 0.75 cfm / ft² with CO / NO₂ control         | jet fans + main extract                                | jet fans, smoke fans (F300 / F400)                   | ach, smoke clearance, fan temperature class               |
| `tunnel_rail`        | longitudinal critical velocity vs design fire (PIARC, NFPA 502)               | thrust balance                                         | jet fans, Saccardo nozzles                           | jet-fan count = ⌈T / (t k)⌉, back-layering                 |
| `marine_offshore`    | ISO 7547 / NORSOK H-001 (import-only)                                         | compact high-velocity systems                          | fire / gastight / blast dampers                      | A-60 penetrations, gastight shut-down, overpressure        |
| `process_plant`, `hazardous_area` | IEC 61285 analyser houses; IEC 60079-13 pressurised rooms; NFPA 496 (≥ 25 Pa, 4–5 purge volumes) | overpressure 25–50 Pa                                  | gastight / blast dampers (IfcDamper BLASTDAMPER), intake gas detection | overpressure, purge volume, intake outside hazardous zones |

Altitude (plants and buildings above sea level) changes air density: p = 101.325 (1 − 2.25577·10⁻⁵ Z)^5.2559 kPa; flows and
pressures are computed with the actual ρ and μ, never by correction factors (research §1.8).

## 3. Personas

| Persona                 | Uses                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| Operator (AI agent, CLI) | plans: design basis → spaces → terminals → routes → `size_ducts` → checks → exports        |
| HVAC / building-services engineer | reviews sizing, balancing, leakage and noise; signs the design basis and rule sets |
| Process / HSE engineer  | analyser-house and control-room pressurisation, LEV transport velocities                   |
| Owner                   | asks in plain language ("ventilate the second floor offices for 120 people")              |

## 4. Scope

In: duct systems (supply, return, exhaust, outdoor, transfer, smoke extract, grease, LEV), round / rectangular / flat-oval and
flexible ducts, fittings, inline components, terminals, AHU / fan / CRAH / FCU as equipment with HVAC ports, airflow from spaces,
network sizing, pressure drop and index run, balancing damper settings, leakage, regenerated-noise screening, takeoff, checks,
IFC / gbXML-ready data.
Out (later packs): heating / cooling load calculation (the module reads loads as space data), hydronic and refrigerant piping
(piping already exists), CFD of rooms (pack `docs/physics` CFD covers it), acoustic room design beyond the duct screening.

## 5. Functional requirements

Contexts: `all` or a list from §2. Priority: MUST / SHOULD / COULD.

| Id        | Requirement                                                                                                                                                                                                                                                                   | Contexts | Priority |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------- |
| FR-HVC-01 | **HVAC spec** (imported / created, revisioned, approved): shapes, size lists (EN 1506 / SMACNA / project), aspect-ratio limit, material + roughness, pressure class, leakage class, gauge by size and class (import-only tables), fittings with loss coefficients and sources, insulation and lining. | all | MUST |
| FR-HVC-02 | **Systems** with a type (supply, return, exhaust, outdoor, transfer, smoke_extract, grease_exhaust, process_exhaust, pressurisation), a medium (air, with temperature and altitude), and the spaces they serve; IFC system type mapping.                                         | all | MUST |
| FR-HVC-03 | **Route a duct** from an equipment HVAC port, a terminal, a space or a free point by compass legs or via points, with automatic spec fittings at turns, size changes and branches (tee, wye, take-off, division), anchored to a level, absolute or ship coordinates (SYS-3). | all | MUST |
| FR-HVC-04 | **Components and terminals**: dampers (volume, fire EN 15650 / UL 555, smoke EN 12101-8, fire-smoke, gastight, blast, non-return), silencers, filters (ISO 16890 / EN 1822 class), coils, VAV / CAV boxes, diffusers, grilles, valves, hoods, canopies, louvres, each with a pressure-loss model (C, Δp at flow, or curve). | all | MUST |
| FR-HVC-05 | **Airflow from spaces** by the context rule set: outdoor air (ASHRAE 62.1, EN 16798-1), air changes (healthcare, cleanroom, car park), sensible load (P / ρ cp ΔT), IT load (data centre), extract rates (residential, kitchens), capture flows (LEV); terminal flows sum upstream. | all | MUST |
| FR-HVC-06 | **Size the network**: equal friction, velocity limit, static regain (SHOULD), constant transport velocity (LEV, grease: size **down**), rounded to the spec size list; rectangular from the equivalent round (Huebscher) within the aspect limit; flat-oval (Heyt–Diaz).     | all | MUST |
| FR-HVC-07 | **Pressure drop**: per segment (Darcy, Altshul–Tsal; Colebrook as reference), per fitting and component, per path; index (critical) run; total external static pressure for the fan; altitude- and temperature-correct air.                                                       | all | MUST |
| FR-HVC-08 | **Balancing**: damper settings (Δp to add on each non-index path), unbalance report, and for LEV "balance by design" (no dampers) with a residual imbalance.                                                                                                                      | all | SHOULD |
| FR-HVC-09 | **Fan and system curve**: operating point from a fan curve (table) and K Q², affinity laws for speed change, specific fan power (SFP).                                                                                                                                             | all | SHOULD |
| FR-HVC-10 | **Leakage**: per system from duct surface area and the leakage class (EN f = c p^0.65; SMACNA F = CL P^0.65), as l/s and as % of flow.                                                                                                                                             | all | MUST |
| FR-HVC-11 | **Room pressure cascades**: supply − extract − leakage per space gives a sign and an indicative pressure; checks against the context rule (OR positive, AIIR −2.5 Pa, GMP 10 Pa between grades, process pressurised room ≥ 25 Pa).                                              | healthcare, laboratory_cleanroom, process_plant, hazardous_area, marine_offshore | MUST |
| FR-HVC-12 | **Checks** with stable codes: velocity above limit, transport velocity below minimum, aspect ratio, open ends, unsized ducts, unconnected terminals, missing fire damper where a duct crosses a fire compartment (spaces SYS-6), access openings spacing, regenerated noise above the room NR (screening), unverified spec. | all | MUST |
| FR-HVC-13 | **Takeoff**: sheet area by gauge / material, length by size, fittings, components, insulation area, hangers (from pack 03 SVC).                                                                                                                                                  | all | MUST |
| FR-HVC-14 | **Exchange**: IFC4 / IFC4X3 (IfcDuctSegment, IfcDuctFitting, IfcDamper incl. FIRESMOKEDAMPER / BLASTDAMPER, IfcAirTerminal, IfcAirTerminalBox, IfcFan, IfcFilter, IfcUnitaryEquipment) with ports SOURCE / SINK and Pset_DistributionSystemTypeVentilation (PressureClass, LeakageClass, DuctSizingMethod); duct register in `export_handover`. | all | MUST |
| FR-HVC-15 | **Tunnel and car-park longitudinal ventilation**: jet-fan count from required thrust, installation factor and fan thrust; placement spacing check.                                                                                                                              | car_park, tunnel_rail | COULD |
| FR-HVC-16 | **Units**: SI storage; entry and display in l/s, m³/h, m³/s, cfm; Pa, in. w.g.; m/s, fpm (SYS1 O2).                                                                                                                                                                                | all | SHOULD |
| FR-HVC-17 | **Plant parity**: everything Smart 3D's HVAC task does (gap 12 S3P-HVA-01..07: spec, Route Duct from ports, transitions, splits, divisions, inline and surface-mount components, Flow Calculator) is covered by FR-HVC-01..07, 12..14.                                         | process_plant | MUST |

## 6. Workflows (CLI)

```bash
llull exec set_design_basis context=office region=EU units=SI ruleSets='["air-properties","ventilation-rates@EN16798","leakage-classes","fitting-losses-default"]'
llull exec import_hvac_spec spec=@galv_lp.json
llull exec create_hvac_system name=SA-1 type=supply serves='["space-101","space-102"]'
llull exec hvac_airflow_from_spaces systemId=SA-1 basis=en16798 category=II   # writes terminal design flows
llull exec route_duct @supply_main.json
llull exec size_ducts systemId=SA-1 method=equal_friction targetPaPerM=0.8
llull exec hvac_pressure_drop systemId=SA-1     # index run, ESP, balancing settings
llull exec check_hvac systemId=SA-1
```

The same commands, with `context=industrial_hall` and `method=transport_velocity`, design an LEV system; with
`context=healthcare`, `hvac_room_balance` checks the cascade.

## 7. Acceptance criteria

| Id    | Criterion                                                                                                   | VCs                |
| ----- | ----------------------------------------------------------------------------------------------------------- | ------------------ |
| AC-01 | Equivalent diameters, friction, sizing and pressure drop equal the closed forms in every context plan.       | VC-HVC-01..04, 12  |
| AC-02 | Leakage, airflow bases, sensible airflow and cascades equal the closed forms.                                | VC-HVC-05..09      |
| AC-03 | LEV sizes down to keep the transport velocity; grease ducts keep 2.54 m/s.                                  | VC-HVC-10, 11      |
| AC-04 | Fan affinity and operating point, takeoff, IFC classes and ports.                                           | VC-HVC-13, 14, 18  |
| AC-05 | One command set designs office, hospital, data hall, LEV, car park, analyser house and ship accommodation (six context plans). | VC-HVC-16, 17 |

## 8. KPIs

Six context plans green; index-run pressure within 0.1 % of the closed form; 0 hard-coded context values in commands (contract
test: every limit read from a rule set).

## 9. Risks

Fitting tables (ASHRAE DFDB, CIBSE Guide C) and gauge tables (SMACNA, DW/144) are licensed: llull ships a small graded default
set and imports the rest (D9). Noise is screening only (research §7, grade B). Regional rule sets need an owner per region.

## 10. Open questions

| Id        | Question                                                                 | Default                                     |
| --------- | ------------------------------------------------------------------------ | ------------------------------------------- |
| OQ-HVC-01 | Static regain sizing in V1 or later?                                      | SHOULD, after equal friction and LEV        |
| OQ-HVC-02 | Ship accommodation rule set (ISO 7547 / NORSOK H-001) values: import-only. | import-only, marine plan runs with project values |
