/**
 * What outside the HVAC slice refers to a duct run by id and station, moved with a split (FR-S3P-02): trapeze duct services `{ runId, alongMm }` of `systems.supports` and the provisions of
 * `systems.penetrations` whose crossing lies downstream of the cut. References by id alone (statuses, drawings of an object, interference records) keep the first run's id; interference
 * records of the downstream parts are re-found by the next run of the check.
 * @invariant pure; a service at exactly the cut stays on the first run; a provision moves when the along-run distance of its snapshot point is beyond the cut
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { getPenetrations, withPenetrations } from '../../penetrations/model';
import { getSupports, withSupports } from '../../supports/model';
import type { DuctGeometry } from './geometry';

const EPSILON_MM = 1e-6;

/** Distance along the run of the point of the centreline nearest to `point`. */
function alongOf(geometry: DuctGeometry, point: Vec3): number {
  let best = { distance: Infinity, along: 0 };
  for (const segment of geometry.segments) {
    const [a, b] = [segment.from, segment.to];
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const length = Math.hypot(d[0] as number, d[1] as number, d[2] as number) || 1;
    const t = Math.max(
      0,
      Math.min(
        1,
        ((point[0] - a[0]) * (d[0] as number) + (point[1] - a[1]) * (d[1] as number) + (point[2] - a[2]) * (d[2] as number)) /
          (length * length),
      ),
    );
    const nearest: Vec3 = [a[0] + (d[0] as number) * t, a[1] + (d[1] as number) * t, a[2] + (d[2] as number) * t];
    const distance = Math.hypot(point[0] - nearest[0], point[1] - nearest[1], point[2] - nearest[2]);
    if (distance < best.distance) best = { distance, along: segment.startMm + t * length };
  }
  return best.along;
}

export interface MovedReferences {
  readonly document: CadDocument;
  readonly services: number;
  readonly provisions: number;
}

/** `doc` with the downstream trapeze services and provisions re-pointed from `runId` to `secondId`. */
export function moveDownstreamReferences(
  doc: CadDocument,
  runId: string,
  secondId: string,
  cutMm: number,
  original: DuctGeometry,
): MovedReferences {
  let document = doc;
  let services = 0;
  let provisions = 0;
  const supports = getSupports(doc);
  if (supports.trapezeOrder.length > 0) {
    const trapezes = Object.fromEntries(
      Object.entries(supports.trapezes).map(([id, trapeze]) => [
        id,
        trapeze.services.some((service) => service.kind === 'duct' && service.runId === runId && service.alongMm > cutMm + EPSILON_MM)
          ? {
              ...trapeze,
              services: trapeze.services.map((service) => {
                if (service.kind !== 'duct' || service.runId !== runId || !(service.alongMm > cutMm + EPSILON_MM)) return service;
                services += 1;
                return { ...service, runId: secondId, alongMm: service.alongMm - cutMm };
              }),
            }
          : trapeze,
      ]),
    );
    if (services > 0) document = withSupports(document, { ...supports, trapezes });
  }
  const penetrations = getPenetrations(doc);
  if (penetrations.order.length > 0) {
    const records = Object.fromEntries(
      Object.entries(penetrations.provisions).map(([id, provision]) => {
        if (provision.serviceKind !== 'duct' || provision.sourceId !== runId || !(alongOf(original, provision.point) > cutMm + EPSILON_MM))
          return [id, provision];
        provisions += 1;
        const rest = provision.crossingKey.startsWith(`${runId}|`) ? provision.crossingKey.slice(runId.length) : null;
        return [id, { ...provision, sourceId: secondId, ...(rest === null ? {} : { crossingKey: `${secondId}${rest}` }) }];
      }),
    );
    if (provisions > 0) document = withPenetrations(document, { ...penetrations, provisions: records });
  }
  return { document, services, provisions };
}
