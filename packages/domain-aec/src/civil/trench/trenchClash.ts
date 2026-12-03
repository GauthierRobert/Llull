/**
 * Clash bodies of trenches for `check_clashes` (FR-S3P-49): the excavation of each straight chord of the path is a keep-clear zone (kind `clearance`: another
 * body inside it, a foundation or a pipe not meant to be there, is a clearance clash). The runs and elements listed in `contains` are connected to it by design
 * and never clash with it. One oriented box per chord, as wide as the top of the excavation and as deep as the deeper end.
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, scale3, sub3 } from '@lib/vec3';
import { fromMm } from '@core/model/units';
import type { TrenchObject } from '@aec/civil/types';
import type { OrientedBox } from '../../industrial/clash/clashBoxes';
import type { ExternalBody } from '../../industrial/clash/clashSources';
import { sweepFrame } from '../../shared/mesh';
import { getCivil } from '../model';
import { groundOf, trenchStations, type Ground } from './geometry';

function boxBetween(a: Vec3, b: Vec3, width: number, height: number): OrientedBox | null {
  const frame = sweepFrame(a, b);
  return frame === null
    ? null
    : { center: add3(a, scale3(sub3(b, a), 0.5)), axes: [frame.u, frame.v, frame.d], half: [width / 2, height / 2, frame.length / 2] };
}

export function trenchClashBodies(doc: CadDocument): readonly ExternalBody[] {
  const civil = getCivil(doc);
  const bodies: ExternalBody[] = [];
  const levels = (trench: TrenchObject): Ground => groundOf(civil, trench);
  const shrink = fromMm(doc, 1);
  for (const id of civil.order) {
    const trench = civil.objects[id];
    if (trench?.category !== 'trench') continue;
    const ground = levels(trench as TrenchObject);
    const stations = trenchStations(trench as TrenchObject, ground);
    for (let k = 0; k + 1 < stations.length; k++) {
      const [from, to] = [stations[k], stations[k + 1]];
      if (from === undefined || to === undefined) continue;
      const depth = Math.max(from.depth, to.depth);
      const centre = (station: typeof from): Vec3 => [station.point[0], station.point[1], station.invert + depth / 2];
      const box = boxBetween(centre(from), centre(to), 2 * Math.max(from.topHalfWidth, to.topHalfWidth) - shrink, depth - shrink);
      if (box !== null)
        bodies.push({
          id: `${trench.id}/seg-${k}`,
          kind: 'clearance',
          box,
          group: trench.id,
          connectedTo: [...((trench as TrenchObject).contains ?? [])],
        });
    }
  }
  return bodies;
}
