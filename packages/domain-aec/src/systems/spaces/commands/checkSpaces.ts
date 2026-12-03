/** `check_spaces` and `check_hazardous_areas` (FR-S3P-22..24): the findings of the space model. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseSpaces } from '../codes';
import { getSpaces } from '../model';
import { countFindings, hazardFindings, spaceFindings, type SpaceFinding } from '../findings';

function result(
  doc: Parameters<typeof spaceFindings>[0],
  label: string,
  findings: readonly SpaceFinding[],
  spaceCount: number,
): CommandResult {
  const counts = countFindings(findings);
  return {
    document: doc,
    summary:
      findings.length === 0
        ? `${label}: no findings (${spaceCount} space(s)).`
        : `${label}: ${findings.length} finding(s): ${Object.entries(counts.byCode)
            .map(([code, count]) => `${code} x${count}`)
            .join(', ')}.`,
    affected: [],
    data: { findings, counts },
  };
}

/**
 * @invariant pure query; data.findings = [{ code, severity, spaceId, objectIds, message }], data.counts = { total, errors, byCode }; an attached space never reports its own host
 * @failure non-mm document -> SPC_UNITS_UNSUPPORTED; no spaces -> no findings
 */
export const checkSpaces = defineCommand({
  name: 'check_spaces',
  description:
    'Check the spaces: SPC_KEEP_OUT_VIOLATED (any object overlapping a keep_out space, or a maintenance / operation / lifting space attached to another object: one finding per space and object), ' +
    'SPC_ESCAPE_OBSTRUCTED (any object overlapping an escape space), SPC_HOST_MISSING (attached to a deleted object; warning). Overlap = positive volume between the object extent and the space. ' +
    'data = { findings: [{ code, severity, spaceId, objectIds, message }], counts: { total, errors, byCode } }.',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc): CommandResult =>
    doc.units !== 'mm'
      ? refuseSpaces(doc, 'check_spaces', 'SPC_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`)
      : result(doc, 'Space check', spaceFindings(doc), getSpaces(doc).spaceOrder.length),
});

/**
 * @invariant pure query; rating rule of IEC 60079-14: gas zone 0 / 1 / 2 needs EPL Ga / Gb / Gc (category 1 / 2 / 3 or better), dust zone 20 / 21 / 22 needs Da / Db / Dc; gas group IIC covers IIB covers IIA and the equipment T-class number >= the required one; dust group IIIC covers IIIB covers IIIA and the equipment surface temperature <= the allowed one; every type of protection must reach the zone's EPL; classification per IEC 60079-10-1 (gas) and 60079-10-2 (dust)
 * @failure non-mm document -> SPC_UNITS_UNSUPPORTED; no hazardous space -> no findings
 */
export const checkHazardousAreas = defineCommand({
  name: 'check_hazardous_areas',
  description:
    'Check Ex ratings: SPC_HAZARD_RATING for every equipment (or rated object) overlapping a hazardous space without a sufficient rating set by set_ex_rating. Rule (IEC 60079-14 / 60079-10-1): ' +
    'gas zone 0 / 1 / 2 needs EPL Ga / Gb / Gc and dust zone 20 / 21 / 22 needs Da / Db / Dc (category 1 / 2 / 3 or better); gas group IIC covers IIB covers IIA and the T-class number of the equipment must be >= the required one (T6 is the coolest); ' +
    'dust group IIIC covers IIIB covers IIIA and the equipment maximum surface temperature must be <= the zone allowance; the types of protection of the rating (d, e, ia / ib / ic, ma / mb / mc, o, px / py / pz, q, ec, ta / tb / tc) must reach the zone EPL (a flameproof d is Gb at best: not zone 0 / 20). ' +
    'data = { findings: [{ code, severity, spaceId, objectIds, message }], counts: { total, errors, byCode } }.',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc): CommandResult =>
    doc.units !== 'mm'
      ? refuseSpaces(doc, 'check_hazardous_areas', 'SPC_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`)
      : result(doc, 'Hazardous-area check', hazardFindings(doc), getSpaces(doc).spaceOrder.length),
});
