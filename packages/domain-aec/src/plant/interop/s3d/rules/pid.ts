/** S3D-PID-nn rules (plant 11 S3D, TECHNICAL_SPEC §5.10, §6): P&ID <-> 3D consistency over the 04 PID `check_pid_3d` logic, original codes kept in `sourceCode`. */

import { getBuilding } from '@aec/building/model';
import { check3d, type Check3dResult } from '@aec/plant/pid/link3d/check';
import type { Finding3d } from '@aec/plant/pid/link3d/finding';
import { getPid } from '@aec/plant/pid/state';
import { getPiping } from '@aec/plant/piping/model';
import { defineRule } from './define';
import type { S3dHit, S3dRule, S3dRuleView } from './types';

const PID: S3dRule['routes'] = ['pid'];
type PidRuleId = 'S3D-PID-01' | 'S3D-PID-02' | 'S3D-PID-03';

/** Which PID rule a `check_pid_3d` finding belongs to: equipment identity, nozzle / size, line identity (TECHNICAL_SPEC §5.10). */
function ruleOf(finding: Finding3d, kind: string | undefined, category: string | undefined): PidRuleId {
  if (finding.code === 'P3D_SIZE_MISMATCH') return 'S3D-PID-02';
  const subject = kind ?? category;
  if (['P3D_UNPLACED', 'P3D_NOT_IN_PID', 'P3D_TAG_AMBIGUOUS'].includes(finding.code)) {
    if (subject === 'equipment') return 'S3D-PID-01';
    if (subject === 'nozzle') return 'S3D-PID-02';
  }
  return 'S3D-PID-03';
}

interface Routed {
  readonly rule: PidRuleId;
  readonly hit: S3dHit;
}

const cache = new WeakMap<S3dRuleView, readonly Routed[]>();

function consistency(view: S3dRuleView): readonly Routed[] {
  const known = cache.get(view);
  if (known !== undefined) return known;
  const pid = getPid(view.doc);
  const result: Check3dResult = check3d(pid, getBuilding(view.doc), getPiping(view.doc), 'all', true);
  const categoryOf = (ids: readonly string[]): string | undefined =>
    result.unmatched3d.find((entry) => entry.ids.some((id) => ids.includes(id)))?.category;
  // A class difference does not break Correlate with Design Basis (it matches by name, TECHNICAL_SPEC §5.10): not an S3D finding.
  const routed = result.findings
    .filter((finding) => finding.code !== 'P3D_CLASS_MISMATCH')
    .map((finding): Routed => {
      const kind = finding.pidIds[0] === undefined ? undefined : pid.items[finding.pidIds[0]]?.kind;
      return {
        rule: ruleOf(finding, kind, categoryOf(finding.elementIds)),
        hit: { ids: finding.ids, paths: [finding.item], message: finding.message, fixHint: finding.remediation, sourceCode: finding.code },
      };
    });
  cache.set(view, routed);
  return routed;
}

const hasPid = (view: S3dRuleView): boolean => getPid(view.doc).itemOrder.length > 0;

const mapped =
  (rule: PidRuleId) =>
  (view: S3dRuleView): S3dHit[] =>
    hasPid(view) ? consistency(view).flatMap((entry) => (entry.rule === rule ? [entry.hit] : [])) : [];

export const PID_RULES: readonly S3dRule[] = [
  defineRule({
    id: 'S3D-PID-01',
    code: 'S3D_PID_TAG_MISMATCH',
    routes: PID,
    layer: 'L2',
    severity: 'warning',
    grade: 'B',
    sources: ['S48'],
    fixHint:
      'give the P&ID item and the 3D object the same tag (Correlate with Design Basis matches by name), or pair them with link_pid_item',
    check: mapped('S3D-PID-01'),
  }),
  defineRule({
    id: 'S3D-PID-02',
    code: 'S3D_PID_NOZZLE_MISMATCH',
    routes: PID,
    layer: 'L2',
    severity: 'warning',
    grade: 'B',
    sources: ['S48'],
    fixHint: 'make the nozzle count and the nominal sizes agree between the P&ID and the 3D equipment',
    check: mapped('S3D-PID-02'),
  }),
  defineRule({
    id: 'S3D-PID-03',
    code: 'S3D_PID_LINE_MISMATCH',
    routes: PID,
    layer: 'L2',
    severity: 'warning',
    grade: 'B',
    sources: ['S48'],
    fixHint: 'make the line numbers (and their spec and ends) agree between the P&ID and the 3D lines',
    check: mapped('S3D-PID-03'),
  }),
  defineRule({
    id: 'S3D-PID-04',
    code: 'S3D_PID_DEXPI_HANDOFF',
    routes: PID,
    layer: 'meta',
    severity: 'info',
    grade: 'B',
    sources: ['S49', 'S50'],
    fixHint: 'treat the DEXPI file as a hand-off for SDx data take-on or a partner, not as a Smart 3D import',
    check: (view) => (hasPid(view) ? [{ message: 'DEXPI is a hand-off: Smart 3D has no documented DEXPI import' }] : []),
  }),
  defineRule({
    id: 'S3D-PID-05',
    code: 'S3D_PID_ABSENT',
    routes: PID,
    layer: 'meta',
    severity: 'info',
    grade: 'L',
    fixHint: 'draw the P&ID (create_pid_sheet, add_pid_equipment, ...) to check the 3D tags against it',
    check: (view) => (hasPid(view) ? [] : [{ paths: ['plant.pid'], message: 'the document has no P&ID: the P&ID route is skipped' }]),
  }),
];
