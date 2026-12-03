/**
 * Mitred turns for the stress layout (S3P-M11, B31.3 App. D Table D300). A closely spaced mitre (R1 = R) stays one arc at its routed radius R with the mitre k / i. A single or widely
 * spaced mitre flexes over R1 = r2 (1 + cot theta) / 2, which is shorter than R, so it is expanded into its polygon: straight segments (end segments R tan theta, interior ones
 * 2 R tan theta) with one bend of 2 theta at R1 per cut, each carrying the mitre k / i. The bends then add up to R1 x turn, the flexible length the code gives. Pure geometry.
 * @failure a mitre the table does not cover (closely spaced above 22.5 degrees, a non-physical pipe) -> LayoutFailure PST_COMPONENT_UNSUPPORTED
 */

import type { Vec3 } from '@core/model/vectors';
import { computeMitreSif, type MitreSifValues } from '../code/mitreSif';
import { cross3, dot3, hypot3, sub3 } from '@lib/vec3';
import type { SourcePipe } from './sources';
import { sectionAt, vertexArcs, type SectionStep } from './sections';
import type { LayoutFailure } from './layoutTypes';

export interface ExpandedPipe {
  readonly points: readonly Vec3[];
  /** Arc length along the source centreline each point stands for (section lookup). */
  readonly arcs: readonly number[];
  /** Source vertex index of each point. */
  readonly origin: readonly number[];
  /** Bend radius to use at an expanded point (0 = no bend there), and the mitre factors it carries. */
  readonly radius: ReadonlyMap<number, number>;
  readonly factors: ReadonlyMap<number, MitreSifValues>;
}

const unit = (a: Vec3): Vec3 => {
  const l = hypot3(a);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The polygon of a mitre: tangent point, the cuts and the second tangent point. */
function polygonOf(corner: Vec3, incoming: Vec3, outgoing: Vec3, radius: number, joints: number): Vec3[] {
  const turn = Math.acos(Math.max(-1, Math.min(1, dot3(incoming, outgoing))));
  const normal = unit(cross3(incoming, outgoing));
  const delta = turn / joints;
  const end = radius * Math.tan(delta / 2);
  let at: Vec3 = [
    corner[0] - incoming[0] * radius * Math.tan(turn / 2),
    corner[1] - incoming[1] * radius * Math.tan(turn / 2),
    corner[2] - incoming[2] * radius * Math.tan(turn / 2),
  ];
  const found: Vec3[] = [at];
  let direction = incoming;
  for (let j = 1; j <= joints + 1; j++) {
    const step = j === 1 || j === joints + 1 ? end : 2 * end;
    at = [at[0] + direction[0] * step, at[1] + direction[1] * step, at[2] + direction[2] * step];
    found.push(at);
    const side = cross3(normal, direction);
    const [c, s] = [Math.cos(delta), Math.sin(delta)];
    direction = [direction[0] * c + side[0] * s, direction[1] * c + side[1] * s, direction[2] * c + side[2] * s];
  }
  return found;
}

export function expandMitres(pipe: SourcePipe, steps: readonly SectionStep[]): ExpandedPipe | LayoutFailure {
  const source = pipe.points;
  const sourceArcs = vertexArcs(source);
  const points: Vec3[] = [];
  const arcs: number[] = [];
  const origin: number[] = [];
  const radius = new Map<number, number>();
  const factors = new Map<number, MitreSifValues>();
  let failure: LayoutFailure | null = null;
  const push = (point: Vec3, index: number): number => {
    points.push(point);
    arcs.push(sourceArcs[index] as number);
    origin.push(index);
    return points.length - 1;
  };
  source.forEach((point, index) => {
    const mitre = pipe.mitres[index];
    const routed = pipe.bendRadii[index];
    if (mitre === undefined || routed === undefined || index === 0 || index === source.length - 1) {
      push(point, index);
      return;
    }
    const section = sectionAt(steps, sourceArcs[index] as number);
    const result = computeMitreSif({
      odMm: section.odMm,
      wallMm: section.wallMm,
      turnDeg: mitre.turnDeg,
      joints: mitre.joints,
      radiusMm: routed,
    });
    if ('reason' in result) {
      failure = {
        ok: false,
        code: 'PST_COMPONENT_UNSUPPORTED',
        message: `pipe ${pipe.id}: mitred turn ${mitre.partId}: ${result.reason}`,
        ids: [pipe.id],
        paths: [`points.${index}`],
      };
      return;
    }
    if (result.spacing === 'closely') {
      const at = push(point, index);
      radius.set(at, routed);
      factors.set(at, result);
      return;
    }
    const incoming = unit(sub3(point, source[index - 1] as Vec3));
    const outgoing = unit(sub3(source[index + 1] as Vec3, point));
    const polygon = polygonOf(point, incoming, outgoing, routed, mitre.joints);
    polygon.forEach((vertex, k) => {
      const at = push(vertex, index);
      const cut = k >= 1 && k <= mitre.joints;
      radius.set(at, cut ? result.effectiveRadiusMm : 0);
      if (cut) factors.set(at, result);
    });
  });
  return (failure as LayoutFailure | null) ?? { points, arcs, origin, radius, factors };
}
