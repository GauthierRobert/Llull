/** Findings of the foundation of one equipment (`check_equipment` and the To Do List read them): mass ratio, unknown weight, bearing, and a foundation that no longer has valid concrete. */

import type { CadDocument } from '@core/model/types';
import { getFoundations } from './model';
import { sizeOrProblem, type FoundationFinding } from './size';

export interface FoundationIssue extends FoundationFinding {
  readonly remediation: string;
}

const REMEDIATION: Readonly<Record<string, string>> = {
  EQF_MASS_RATIO:
    'Raise heightMm or edgeMm with add_equipment_foundation (more concrete): rotating equipment wants concrete mass >= minMassRatio x the machine.',
  EQF_WEIGHT_UNKNOWN: 'Give the equipment a weight (weightKg of its add_* command): the mass ratio cannot be judged without it.',
  EQF_BEARING:
    'Enlarge the plan with edgeMm in add_equipment_foundation, or give a higher allowable soilBearingKpa from the geotechnical report.',
  EQF_DEGENERATE:
    'Call add_equipment_foundation again for this equipment with inputs that leave concrete (boltInsetMm below half the footprint, edgeMm > 0).',
};

/** The findings of the foundation under `equipmentId` (none when it has no foundation or the equipment is gone). */
export function foundationFindingsOf(doc: CadDocument, equipmentId: string): FoundationIssue[] {
  const slice = getFoundations(doc);
  const record = Object.hasOwn(slice.foundations, equipmentId) ? slice.foundations[equipmentId] : undefined;
  const sized = record === undefined ? null : sizeOrProblem(doc, record);
  if (sized === null) return [];
  if ('problem' in sized)
    return [
      {
        code: 'EQF_DEGENERATE',
        severity: 'warning',
        message: `foundation of ${equipmentId}: ${sized.problem}`,
        remediation: REMEDIATION['EQF_DEGENERATE'] as string,
      },
    ];
  return sized.findings.map((finding) => ({ ...finding, remediation: REMEDIATION[finding.code] ?? 'see add_equipment_foundation' }));
}
