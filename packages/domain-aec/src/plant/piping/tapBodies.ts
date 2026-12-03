/**
 * Clash bodies of pipe taps (FR-S3P-21, FR-S3P-45), registered with `check_clashes` through `industrial/clash/clashSources`: the stub from the host surface to the port face as a box of the
 * nominal size (`<tie-in id>/stub`, a solid). The tap is connected by design to its host: the run (its group) of a part tap, the equipment element of a nozzle or shell tap.
 * @invariant pure; none in a non-mm document or for a tap whose stub has no length
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, scale3, sub3 } from '@lib/vec3';
import type { ExternalBody } from '../../industrial/clash/clashSources';
import { sweepFrame } from '../../shared/mesh';
import type { PipeTap } from '../types';
import { getPiping } from './model';

const hostIds = (tap: PipeTap): readonly string[] => (tap.host.kind === 'part' ? [tap.host.runId] : [tap.host.equipmentId]);

export function tapClashBodies(doc: CadDocument): readonly ExternalBody[] {
  if (doc.units !== 'mm') return [];
  const piping = getPiping(doc);
  const bodies: ExternalBody[] = [];
  for (const id of piping.tieInOrder) {
    const tieIn = piping.tieIns[id];
    if (tieIn?.tap === undefined) continue;
    const from: Vec3 = tieIn.tap.surface;
    const to: Vec3 = tieIn.port.position;
    const frame = sweepFrame(from, to);
    if (frame === null) continue;
    const half = tieIn.port.dn / 2;
    bodies.push({
      id: `${id}/stub`,
      kind: 'solid',
      box: { center: add3(from, scale3(sub3(to, from), 0.5)), axes: [frame.u, frame.v, frame.d], half: [half, half, frame.length / 2] },
      group: id,
      connectedTo: hostIds(tieIn.tap),
    });
  }
  return bodies;
}
