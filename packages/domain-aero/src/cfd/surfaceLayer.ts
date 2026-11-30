/**
 * The flow surface drawn as SVG (12 CFD M3b): every front-facing triangle of the stored `LLSG` surface as a polygon coloured by one per-triangle field
 * (cp, p, speed), far to near. Pure (decoded file + projector in, SVG strings out); shared by the `render_view` overlay `cfd` and `cfd_render`.
 * Orthographic views only: the facing test and the depth order come from the projector's own axes. Only what is drawn is thinned (a named cap).
 */

import type { Vec3 } from '@core/model/types';
import { resultColor } from '@lib/isoBands';
import { at, fraction, number3, type Clip, type Range } from './flowLayers';
import type { SurfaceFile } from './resultFiles';

/** Named cap of the triangles drawn in one picture (a fixed stride over the depth order thins a larger picture; the data is never thinned). */
const MAX_TRIANGLES = 60_000;

/** World direction towards the viewer of an orthographic projector (document units in), from the images of the three axes. */
function towardsViewer(project: (p: Vec3) => [number, number]): Vec3 {
  const o = project([0, 0, 0]);
  const [ex, ey, ez] = [project([1, 0, 0]), project([0, 1, 0]), project([0, 0, 1])];
  // scene x = right, scene y points down: up = -(row y); the viewer sits along right x up
  const right: Vec3 = [ex[0] - o[0], ey[0] - o[0], ez[0] - o[0]];
  const down: Vec3 = [ex[1] - o[1], ey[1] - o[1], ez[1] - o[1]];
  return [
    -(right[1] * down[2] - right[2] * down[1]),
    -(right[2] * down[0] - right[0] * down[2]),
    -(right[0] * down[1] - right[1] * down[0]),
  ];
}

/**
 * `field` of `surface` as coloured triangles. A triangle is drawn when it faces the viewer (outward normal against the view direction), has a finite
 * value, and none of its corners is cut away or outside the picture.
 * @invariant the same file and view give the same polygons (fixed stride thinning, a stable depth order)
 */
export function surfaceLayer(
  surface: SurfaceFile,
  fieldName: string,
  toScene: (p: Vec3) => [number, number],
  perMetre: number,
  clip: Clip = {},
): { svg: string[]; range: Range | null; triangles: number; thinned: number } {
  const field = surface.fields.find((entry) => entry.name === fieldName);
  if (field === undefined || field.range === null) return { svg: [], range: null, triangles: 0, thinned: 0 };
  const { range, values } = field;
  const view = towardsViewer(toScene);
  const corner = (t: number, k: number): Vec3 => [
    at(surface.positions, 9 * t + 3 * k) * perMetre,
    at(surface.positions, 9 * t + 3 * k + 1) * perMetre,
    at(surface.positions, 9 * t + 3 * k + 2) * perMetre,
  ];
  const faced: { readonly t: number; readonly depth: number; readonly scene: [number, number][] }[] = [];
  for (let t = 0; t < surface.triangles; t += 1) {
    if (!Number.isFinite(at(values, t))) continue;
    const world = [corner(t, 0), corner(t, 1), corner(t, 2)] as [Vec3, Vec3, Vec3];
    const [a, b, c] = world;
    const [u, w]: [Vec3, Vec3] = [
      [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
      [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
    ];
    const normal: Vec3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (normal[0] * view[0] + normal[1] * view[1] + normal[2] * view[2] <= 0) continue;
    const scene = world.map(toScene);
    if (world.some((p) => clip.world?.(p) === false) || scene.some((p) => clip.screen?.(p) === false)) continue;
    faced.push({ t, depth: world.reduce((sum, p) => sum + p[0] * view[0] + p[1] * view[1] + p[2] * view[2], 0), scene });
  }
  faced.sort((p, q) => p.depth - q.depth || p.t - q.t);
  // the cap applies to what would be drawn (facing, in frame, not cut), by a fixed stride over the depth order
  const stride = Math.max(1, Math.ceil(faced.length / MAX_TRIANGLES));
  const svg: string[] = [];
  for (let k = 0; k < faced.length; k += stride) {
    const { t, scene } = faced[k] as (typeof faced)[number];
    svg.push(
      `    <polygon points="${scene.map(([x, y]) => `${number3(x)},${number3(y)}`).join(' ')}" fill="${resultColor(fraction(at(values, t), range))}"/>`,
    );
  }
  return { svg, range, triangles: svg.length, thinned: faced.length - svg.length };
}
