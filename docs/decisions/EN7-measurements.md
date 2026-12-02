# EN7 — persistent measurements, report, continuous measure mode (as built)

## Audit (before)

- Read-only queries existed: `measure_distance`, `measure_angle`, `measure_area`, `measure_perimeter`, `measure_bounding_box`, `mass_properties`.
  They return `data` once and store nothing; `lastMeasure` in the UI store feeds `MeasurementHUD` (a single overlay, cleared on close).
- The UI "measure tool" is a command form launched from the Inspect flyout (`commandTools.ts`): no picking, no continuous mode, no
  stored measurements, no report. 3D has no point-picking measure tool at all (the viewport-side pieces are the bounding-box wireframe).

## Model (L4 / L8)

`CadDocument.measurements?: Record<id, Measurement>` (`model/measurements.ts`), absent until the first `add_measurement` (dropped again when
the last one is deleted). A record is `{ id, kind, refs, label? }`; `kind` is distance | angle | area | perimeter | radius | point and a
ref is `{ entityId }` or `{ point: [x, y, z] }`. The VALUE IS NOT STORED: `geometry/measurementReading.ts` (`evaluateMeasurement`) re-reads
it from the referenced geometry on every read, so a measurement follows its entities. Status: `ok`, `dangling` (a referenced entity is
gone) or `invalid` (no longer measurable, e.g. an area of a line); neither throws. Ids are step-scoped `msr-<step>.<k>`.
Why a slice and not an entity: a measurement has no geometry of its own, must not appear in `order`, selection or exports, and cleared /
loaded like the other optional slices (`clear_document` clears it by construction; `tests/unit/clearDocumentSlices.test.ts` probes it).

Value rules: distance between two locations (entity = bounding-box centre, as `measure_distance`); angle from 3 locations (vertex, arm1,
arm2) or 2 line entities; area via `closedShapeArea` / `sheetArea`; perimeter via the new shared `geometry/shapePerimeter.ts` (now also used
by `measure_perimeter`); radius of circle / arc / sphere / cylinder; point = location, `value` its distance from the origin and `vector` its
coordinates. Units follow the document: `doc.units`, `doc.units²`, `°`; values are in document units (world coordinates), so changing the
unit relabels them like every other measurement.

## Commands (toolset `measure`)

- `add_measurement { kind, refs, label? }`: validates arity and that the value reads `ok` now; MSR_REFS, MSR_REF_UNKNOWN, MSR_INVALID,
  MSR_LIMIT (1000). `data { measurementId, value, unit }`.
- `delete_measurement { ids }`: all-or-nothing; MSR_UNKNOWN.
- `list_measurements { ids?, format? }` (readOnly): `data.measurements[]` with id, name, kind, refs, value, unit, status, display, vector,
  problem. With `format: csv | json | markdown` it also returns the report `data { format, text, fileName, count }`; columns name, id, kind,
  value, unit, refs, status. (The former `measurement_report` is retired: saved calls run as `list_measurements { format }`, default csv.) `data.text` + `fileName` is what `llull --save report.csv` writes (no CLI change). csv is RFC 4180; cells that
  start with `= + - @` are prefixed with `'` (spreadsheet formula injection); markdown escapes `|`.

## Load validation

`persistence/measurementValidation.ts`: id shape + reserved keys, id equals key, kind, label length, refs count per kind, ref shape
(`{entityId}` xor `{point}` with 3 finite numbers), at most 1000 records. Dangling `entityId`s are valid (the entity may be deleted).

## UI

- Continuous measure tool (2D): draw tool kind `measure` (toolbar draw flyout / palette / hint bar). It is an open chain in
  `drawToolTable` that dispatches nothing; `MeasureChainHud` shows the last segment, the running total and the angle at the last vertex,
  all through `evaluateMeasurement` (`measureChain.ts`). "Keep distance" / "Keep angle" dispatch `add_measurement` with point refs; the tool
  stays armed. Esc clears the chain, a second Esc ends the tool; Enter / double-click starts a new chain; Ctrl+Z drops the last pick.
- Measurements section (Objects panel, shown only when measurements exist): name, kind, live value, dangling / invalid flag, delete
  (`delete_measurement`).

## Not done

- 3D point picking: there was no 3D measure picking tool to extend, and a GPU-only interaction cannot be verified here. Stored measurements
  of 3D entities (distance between solids, radius of a sphere / cylinder) work through the commands and the panel; only the pick-to-measure
  gesture is 2D.
- The live value of the segment under the cursor (before the click) is not shown; the HUD updates on every pick.

## Review follow-up

- Line angles (stored and `measure_angle`) turn each line's direction by the entity's Euler rotation (`geometry/lineDirection.ts`), so `rotate_entity` changes them.
- Replay: during history replay (`ctx.replaying`) `add_measurement` stores a measurement whose entity is missing (creator suppressed) as `dangling`, matching the
  `delete_entities` case; a live add on a missing entity is still refused (MSR_REF_UNKNOWN). Golden plan `measurements_lifecycle`.
- Instance-array member refs (`arr#3`) are not accepted as `entityId` (stated in the description); use `detach_array_instances` or a point.
- Load validation refuses unknown measurement fields; `list_measurements` refuses unknown ids (MSR_UNKNOWN) and its summary lists at most 20 rows; `delete_measurement`
  dedupes ids; formula-prefixing applies to csv only; the chain HUD subscribes to units and displayPrecision only.
