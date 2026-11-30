/** Closed-form crack-tip fixtures for the interaction integral: a seamed grid around the tip carrying an exact analytic displacement field. */
import { auxField } from '@cae/fracture/williams';
import type { PlaneElement, PlaneModel } from '@cae/fracture/interactionIntegral';
import type { Material2D } from '@cae/fracture/williams';
import type { PlaneElementType } from '@cae/fracture/planeElements';

export type Disp = (x: number, y: number, side: 1 | -1) => readonly [number, number];

export interface GridOptions {
  readonly type: PlaneElementType;
  /** Cells per half side. */
  readonly cells: number;
  readonly half: number;
  readonly angle?: number;
  readonly tip?: readonly [number, number];
  /** Leave the crack faces joined (no seam). */
  readonly noSeam?: boolean;
  /** Keep only the half y >= 0 of the crack frame (a symmetric half-model: free edge on the crack line ahead of the tip). */
  readonly upperOnly?: boolean;
  readonly displacement: Disp;
}

/** Square grid [-half, half]^2 in the crack frame with the tip at the centre node and (unless noSeam) duplicated nodes on y = 0, x < 0. */
export function seamedGrid(options: GridOptions): PlaneModel {
  const { cells, half, type, displacement } = options;
  const angle = options.angle ?? 0;
  const tip = options.tip ?? [0, 0];
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const coords = new Map<number, readonly [number, number]>();
  const disp = new Map<number, readonly [number, number]>();
  const ids = new Map<string, number>();
  const step = half / cells / 2;
  const node = (i: number, j: number, side: 1 | -1): number => {
    const seam = !options.noSeam && j === 0 && i < 0;
    const key = `${i},${j},${seam ? side : 0}`;
    const known = ids.get(key);
    if (known !== undefined) return known;
    const id = ids.size + 1;
    ids.set(key, id);
    const [x, y] = [i * step, j * step];
    coords.set(id, [tip[0] + c * x - s * y, tip[1] + s * x + c * y]);
    const [ux, uy] = displacement(x, y, seam ? side : y >= 0 ? 1 : -1);
    disp.set(id, [c * ux - s * uy, s * ux + c * uy]);
    return id;
  };
  const elements: PlaneElement[] = [];
  for (let cy = options.upperOnly === true ? 0 : -cells; cy < cells; cy += 1)
    for (let cx = -cells; cx < cells; cx += 1) {
      const side: 1 | -1 = cy >= 0 ? 1 : -1;
      const [i0, j0] = [2 * cx, 2 * cy];
      const at = (di: number, dj: number): number => node(i0 + di, j0 + dj, side);
      if (type === 'CPS4') elements.push({ type, nodes: [at(0, 0), at(2, 0), at(2, 2), at(0, 2)] });
      else if (type === 'CPS8')
        elements.push({ type, nodes: [at(0, 0), at(2, 0), at(2, 2), at(0, 2), at(1, 0), at(2, 1), at(1, 2), at(0, 1)] });
      else if (type === 'CPS3') {
        elements.push({ type, nodes: [at(0, 0), at(2, 0), at(2, 2)] });
        elements.push({ type, nodes: [at(0, 0), at(2, 2), at(0, 2)] });
      } else {
        elements.push({ type, nodes: [at(0, 0), at(2, 0), at(2, 2), at(1, 0), at(2, 1), at(1, 1)] });
        elements.push({ type, nodes: [at(0, 0), at(2, 2), at(0, 2), at(1, 1), at(1, 2), at(0, 1)] });
      }
    }
  return { coords, displacement: disp, elements };
}

/** Displacement of K_I, K_II Williams fields (crack frame). */
export function williamsDisplacement(KI: number, KII: number, m: Material2D): Disp {
  const mu = m.E / (2 * (1 + m.nu));
  const kappa = m.state === 'plane_strain' ? 3 - 4 * m.nu : (3 - m.nu) / (1 + m.nu);
  return (x, y, side) => {
    const r = Math.hypot(x, y);
    const t = r === 0 ? 0 : x < 0 && y === 0 ? side * Math.PI : Math.atan2(y, x);
    const f = Math.sqrt(r / (2 * Math.PI)) / (2 * mu);
    const [ch, sh, ct] = [Math.cos(t / 2), Math.sin(t / 2), Math.cos(t)];
    return [f * (KI * ch * (kappa - ct) + KII * sh * (kappa + 2 + ct)), f * (KI * sh * (kappa - ct) - KII * ch * (kappa - 2 + ct))];
  };
}

/** Westergaard biaxial centre crack of half-length a in an infinite plate (tip at x = +a, shifted to the origin): K_I = sigma sqrt(pi a). */
export function westergaardDisplacement(sigma: number, a: number, m: Material2D): Disp {
  const mu = m.E / (2 * (1 + m.nu));
  const kappa = m.state === 'plane_strain' ? 3 - 4 * m.nu : (3 - m.nu) / (1 + m.nu);
  const csqrt = (re: number, im: number): readonly [number, number] => {
    const mod = Math.hypot(re, im);
    const sr = Math.sqrt((mod + re) / 2);
    const si = Math.sqrt((mod - re) / 2);
    return [sr, im < 0 ? -si : si];
  };
  const mul = ([a1, b1]: readonly [number, number], [a2, b2]: readonly [number, number]): readonly [number, number] => [
    a1 * a2 - b1 * b2,
    a1 * b2 + b1 * a2,
  ];
  return (xl, yl, side) => {
    const eps = 1e-14 * a;
    const [x, y] = [a + xl, yl === 0 && xl < 0 ? side * eps : yl];
    const root = mul(csqrt(x - a, y), csqrt(x + a, y));
    const zint: readonly [number, number] = [sigma * root[0], sigma * root[1]];
    const denom = root[0] * root[0] + root[1] * root[1];
    const z: readonly [number, number] =
      denom === 0 ? [0, 0] : [(sigma * (x * root[0] + y * root[1])) / denom, (sigma * (y * root[0] - x * root[1])) / denom];
    return [(((kappa - 1) / 2) * zint[0] - y * z[1]) / (2 * mu), (((kappa + 1) / 2) * zint[1] - y * z[0]) / (2 * mu)];
  };
}

/** Auxiliary-field self-check helper: exposes the analytic du/dx1 for finite-difference tests. */
export const auxDerivative = auxField;
