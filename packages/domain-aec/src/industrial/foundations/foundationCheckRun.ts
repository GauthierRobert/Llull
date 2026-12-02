import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { defineCommand, z } from '@core/commands/schema';
import { noop, report } from '@core/commands/noop';
import { BOLT_CLASS_SHAPE, describeBolts, describeLoads, FRAME_LOAD_SHAPE, resolveFrameLoads } from '../frames/frameLoadParams';
import { SOIL_SHAPE, soilInputs } from './soilParams';
import { checkFoundations } from './foundationAssessment';
import { defaultThrustTie } from './foundationThrust';
import { round } from '../../shared/numeric';
import { equipmentFoundationLoads } from '../../systems/foundations/loads';
import { degenerateFoundations } from '../../systems/foundations/size';
import { refusedFields } from '../common/utilisation';
import { DEFAULT_TIE_CAPACITY, MAX_UTILISATION, type FoundationRow } from './foundationModel';
import { LIMIT_COLUMNS, checkTable, failureSummary, limitCells, refusedEntries } from '../reports/checkReport';

const foundationCheckParams = z.object({
  ...FRAME_LOAD_SHAPE,
  ...BOLT_CLASS_SHAPE,
  ...SOIL_SHAPE,
  tieCapacity: z
    .number()
    .optional()
    .describe(
      'Tie capacity in kN used for the tie-force row (thrustTie only). Default 175 = 2 × H16 B500 ' + 'bars (fyd 435 N/mm²). Must be > 0.',
    ),
});

/**
 * Rows of the equipment foundations (add_equipment_foundation): the bearing pressure under machine + concrete + grout against the allowable (the foundation's own
 * soilBearingKpa, else `soilBearing`), and for rotating equipment with a known weight the mass ratio against its minimum (utilisation = minimum / ratio).
 */
function equipmentRows(doc: CadDocument, soilBearing: number): FoundationRow[] {
  return [...equipmentBaseRows(doc, soilBearing), ...degenerateRows(doc)];
}

function equipmentBaseRows(doc: CadDocument, soilBearing: number): FoundationRow[] {
  return equipmentFoundationLoads(doc).flatMap((load): FoundationRow[] => {
    const limit = load.allowableKpa ?? soilBearing;
    const common = { column: load.tag, footing: load.foundationId, elementId: load.foundationId };
    const rows: FoundationRow[] = [
      {
        ...common,
        check: 'equipment soil bearing',
        value: round(load.bearingKpa),
        limit,
        unit: 'kPa',
        utilisation: Math.min(load.bearingKpa / limit, MAX_UTILISATION),
        combination: 'machine + foundation + grout (SLS)',
      },
    ];
    if (load.rotating && (load.massRatio === null || load.massRatio <= 0))
      rows.push({
        ...common,
        check: 'equipment mass ratio',
        value: 0,
        limit: load.minimumRatio === null ? 0 : load.minimumRatio,
        unit: '-',
        combination: 'concrete mass / machine weight',
        ...refusedFields({
          code: 'EQF_WEIGHT_UNKNOWN',
          message: `${load.tag} is rotating equipment without a weight: the mass ratio cannot be judged`,
        }),
      });
    else if (load.rotating && load.massRatio !== null && load.minimumRatio !== null)
      rows.push({
        ...common,
        check: 'equipment mass ratio',
        value: round(load.massRatio),
        limit: load.minimumRatio,
        unit: '-',
        utilisation: Math.min(load.minimumRatio / load.massRatio, MAX_UTILISATION),
        combination: 'concrete mass / machine weight',
      });
    return rows;
  });
}

/** Refused rows of the foundations that no longer have valid concrete (the equipment shrank or its bolt pattern changed): the record stays, nothing can be checked. */
function degenerateRows(doc: CadDocument): FoundationRow[] {
  return degenerateFoundations(doc).map(
    (entry): FoundationRow => ({
      column: entry.tag,
      footing: `efnd-${entry.id}`,
      elementId: `efnd-${entry.id}`,
      check: 'equipment foundation',
      value: 0,
      limit: 0,
      unit: '-',
      combination: 'concrete plan',
      ...refusedFields({ code: 'EQF_DEGENERATE', message: `${entry.tag}: ${entry.problem}` }),
    }),
  );
}

/** The answer when the document has equipment foundations but no analysable portal frame: only the equipment rows. */
function equipmentReport(doc: CadDocument, rows: FoundationRow[], soilBearing: number): CommandResult {
  const {
    csv,
    failures,
    refused,
    worst: worstRow,
  } = checkTable(rows, ['Column', 'Footing', ...LIMIT_COLUMNS], (row, status) => [row.column, row.footing, ...limitCells(row, status)]);
  return report(
    doc,
    `Checked ${rows.length} equipment foundation row(s) (no portal frame on the level; soil ${soilBearing} kPa unless a foundation records its own): ` +
      (worstRow ? `max utilisation ${round(worstRow.utilisation)} (${worstRow.column} ${worstRow.check}); ` : '') +
      failureSummary(failures, (row) => `${row.column} ${row.check}`, 'all OK.', refused),
    {
      rows,
      csv,
      maxUtilisation: worstRow?.utilisation ?? 0,
      failures: [...new Set(failures.map((row) => row.elementId))],
      refused: refusedEntries(rows, (row) => `${row.column} ${row.check}`),
      defaulted: [],
      basis: { anchors: ANCHOR_BASIS },
    },
  );
}

/** Rule set the anchor-bolt rows follow: structural-bolt resistances, not an anchor design (EN 1992-4 / ETA). */
const ANCHOR_BASIS = 'EN 1993-1-8 structural-bolt rules (simplified), not EN 1992-4 anchor design';

/**
 * @affects none; data = { rows: FoundationRow[], csv, maxUtilisation, failures, refused, defaulted, basis }
 * @failure bad params / unknown level / no footing or base plate under a frame column -> no data
 * @failure STL_BOLT_CLASS_UNKNOWN (boltClass outside 4.6..10.9) -> no-op; STL_GRADE_UNKNOWN / STL_THICKNESS_OUT_OF_RANGE / STL_BOLT_SIZE_NONSTANDARD -> the row carries `refusal`, is listed in data.refused and the summary, never counts in maxUtilisation, never passes
 * @invariant boltClass omitted -> 8.8, listed in data.defaulted and named in the summary
 */
export const foundationCheck = defineCommand({
  name: 'check_foundations',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Preliminary foundation check of the portal-frame columns of a level (read-only; to size and reinforce the pads that fail use design_footings, same inputs), from the characteristic base reactions of the same frame ' +
    'analysis as check_portal_frames (same deadLoad / snowLoad / windPressure / craneCapacity inputs). For every column with a pad ' +
    'footing (location at the column base) and/or a base plate: (1) soil bearing under SLS G+S, G+S+0.6W (either way), G+W, G+C, ' +
    'pressure = (V + footing 25 kN/m³ + backfill 18 kN/m³ above the footing up to the level) / area, with load eccentricity from H × ' +
    '(footing depth + backfill) reducing the width to B′ = B − 2e (Meyerhof) against `soilBearing` (kPa, default 150); (2) uplift EQU, ' +
    '0.9 × (footing + backfill weight) vs net uplift under 0.9G + 1.5W (only with windPressure > 0); (3) sliding, H vs μ = 0.45 × (V + ' +
    'weights) / γR,h (γR,h = 1.1, EN 1997 DA2) under 1.0G + 1.5 S / W / 1.35 C, with the thrust shared across the frame columns when ' +
    'thrustTie (a tie or slab is assumed to take the gravity thrust, checked against tieCapacity under 1.35G + 1.5S / crane without ' +
    'wind, and the ground slab weight adds its friction, shared per column); (4) base plate: concrete bearing under 1.35G + 1.5S / wind ' +
    '/ crane combinations vs fjd = 2/3 × 1.5 × fcd (C25/30, fcd 16.7 N/mm²) over the whole plate area, anchor tension (uplift shared by ' +
    'all bolts vs 0.9 fub As / 1.25) and bolt shear + tension interaction (shear αbc fub As / 1.25 with αbc = 0.44 − 0.0003 fyb, threads ' +
    "in the shear plane, EN 1993-1-8 §6.2.2(7); Ft/1.4), property class boltClass (default 8.8, reported in data.defaulted). Fixed column bases (base plates with fixity 'fixed', " +
    'add_portal_frame_building columnBase) add the base moment: bearing eccentricity e = (M + H·lever) / (V + W), an overturning EQU row ' +
    "(stabilising 0.9G·B/2 vs destabilising moment) and a 'base plate M+N' row (concrete bearing block fjd, tension anchor bolts Ft = " +
    '(M − N zc)/z, plate bending; EN 1993-1-8 §6.2.8 simplified; design_portal_frames sizes the plate). Simplifications: pinned bases ' +
    'have no moment, horizontal force taken at the plate level, bending in the smaller footing side, no biaxial effects, no backfill ' +
    'reduction for the column, no friction in the anchor shear check, no footing reinforcement or punching (see design_footings). (5) ' +
    'Elastic settlement of each pad under SLS G+S, s = q B (1 − ν²) Is / Es (net pressure q − 18 kN/m³ × founding depth, i.e. footing + ' +
    'backfill weight replaces excavated soil; Is 0.88 rigid square, ν 0.3, Es = `soilModulus`, default 20 MPa) vs 25 mm, plus the worst ' +
    'differential settlement between adjacent columns of a frame vs L/500. With the optional `clayLayer` the primary consolidation of a ' +
    'clay layer below the footing (5 sublayers, groundwater at the founding level, γ′ = unitWeight − 9.81, σ′0 = 18 kN/m³ × founding ' +
    'depth + γ′ z, Δσ by 2:1 spreading, s = Σ Cc h/(1+e0) log10((σ′0+Δσ)/σ′0), Cr up to preconsolidationPressure and Cc beyond) is added ' +
    'to the elastic settlement (same 25 mm limit, row text gives both parts) and feeds the differential row. Returns one row per check ' +
    'and column (worst combination); utilisation > 1 fails. Equipment foundations (add_equipment_foundation) add rows "equipment soil bearing" (pressure under machine + concrete + grout against its own soilBearingKpa, else soilBearing) and, for rotating equipment of known weight, "equipment mass ratio" (utilisation = minimum ratio / ratio), also when the document has no portal frame. Not a substitute for a geotechnical or structural engineer.',
  params: foundationCheckParams,
  run: (doc, params): CommandResult => {
    const soil = soilInputs(params);
    if ('reason' in soil) return noop(doc, `check_foundations failed: ${soil.reason}`);
    const { soilBearing, soilModulus } = soil;
    const equipment = equipmentRows(doc, soilBearing);
    const resolved = resolveFrameLoads(doc, params);
    if ('reason' in resolved)
      return equipment.length > 0
        ? equipmentReport(doc, equipment, soilBearing)
        : noop(doc, `check_foundations failed: ${resolved.reason}.`);
    const { loads, levelId, defaulted } = resolved;
    const tieCapacity = params.tieCapacity ?? DEFAULT_TIE_CAPACITY;
    if (tieCapacity <= 0) return noop(doc, 'check_foundations failed: tieCapacity must be a number > 0 (kN).');
    const thrustTie = params.thrustTie ?? defaultThrustTie(doc, levelId);
    const {
      rows: frameRows,
      footings,
      plates,
      unchecked,
    } = checkFoundations(doc, levelId, loads, soilBearing, thrustTie, tieCapacity, soilModulus, params.clayLayer);
    const rows = [...frameRows, ...equipment];
    const {
      csv,
      failures,
      refused,
      worst: worstRow,
    } = checkTable(rows, ['Column', 'Footing', ...LIMIT_COLUMNS], (row, status) => [row.column, row.footing, ...limitCells(row, status)]);
    if (frameRows.length === 0 && equipment.length === 0)
      return noop(doc, `check_foundations failed: no portal frame column with a footing or base plate on level '${levelId}'.`);
    const failureIds = [...new Set(failures.map((row) => row.elementId))];
    return report(
      doc,
      `Checked ${footings} footing(s) and ${plates} base plate(s) on level '${levelId}' ` +
        `(${describeLoads(loads)}, ${describeBolts(loads, defaulted)}, soil ${soilBearing} kPa, Es ${soilModulus} MPa, ${thrustTie ? `thrust taken by a tie / slab (capacity ${tieCapacity} kN)` : 'thrust resisted by pad friction'}): ${rows.length} check(s), ` +
        (unchecked > 0 ? `${unchecked} footing(s) not checked (no analysed frame column, e.g. gable posts); ` : '') +
        (worstRow
          ? `max utilisation ${round(worstRow.utilisation)} (${worstRow.column} ${worstRow.check}, ${worstRow.combination}); `
          : 'no computed row (every row refused); ') +
        failureSummary(failures, (row) => `${row.column} ${row.check}`, 'all OK (no reinforcement check).', refused) +
        ` Anchors: ${ANCHOR_BASIS}.${equipment.length > 0 ? ` ${equipment.length} equipment foundation row(s) (bearing and mass ratio of add_equipment_foundation).` : ''}`,
      {
        rows,
        csv,
        maxUtilisation: worstRow?.utilisation ?? 0,
        failures: failureIds,
        refused: refusedEntries(rows, (row) => `${row.column} ${row.check}`),
        defaulted,
        basis: { anchors: ANCHOR_BASIS },
      },
    );
  },
});
