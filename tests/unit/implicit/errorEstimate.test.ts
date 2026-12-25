/** implicit_properties: the error estimate covers the real error (audit P2). Exact volumes: sphere 4/3 π r³, box a b c, both against many measure grids. */
import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { empty, ok } from './helpers';

interface Props {
  volume: number;
  volumeMesh: number | null;
  volumeQuadrature: number;
  errorEstimate: { value: number };
}

/** Share of the grids whose estimate is below the real error, and the largest estimate relative to the volume. */
function coverage(
  doc: CadDocument,
  id: string,
  exact: number,
  voxels: readonly number[],
  extra: Record<string, unknown> = {},
): { missed: number; largest: number; median: number } {
  const rows = voxels.map((voxel) => ok(doc, 'implicit_properties', { id, voxel, ...extra }).data as unknown as Props);
  const missed = rows.filter((row) => Math.abs(row.volume - exact) > row.errorEstimate.value).length;
  const relative = rows.map((row) => row.errorEstimate.value / exact).sort((a, b) => a - b);
  return { missed: missed / rows.length, largest: relative.at(-1)!, median: relative[relative.length >> 1]! };
}

const VOXELS = Array.from({ length: 40 }, (_, i) => 0.35 + 0.0137 * i);

describe('implicit_properties error estimate', () => {
  it('covers the error of a sphere field on at least 95 % of 40 measure grids without being useless', () => {
    const sphere = ok(empty(), 'add_field_primitive', { shape: 'sphere', radius: 5 });
    const { missed, largest, median } = coverage(sphere.doc, sphere.id, (4 / 3) * Math.PI * 125, VOXELS);
    expect(missed).toBeLessThanOrEqual(0.05);
    expect(largest).toBeLessThan(0.2); // 11 cells across the sphere, checked by 6; real errors up to 3.4 %
    expect(median).toBeLessThan(0.05);
    const byDefault = ok(sphere.doc, 'implicit_properties', { id: sphere.id }).data as unknown as Props;
    expect(byDefault.errorEstimate.value / byDefault.volume).toBeLessThan(0.005);
  });

  it('covers the error of planar faces that cut the cells (two separate boxes of different size)', () => {
    const big = ok(empty(), 'add_field_primitive', { shape: 'box', size: [6.1, 5.3, 4.7] });
    const small = ok(big.doc, 'add_field_primitive', { shape: 'box', size: [2.3, 1.7, 3.1], position: [6, 0.4, 0.3] });
    const both = ok(small.doc, 'combine_fields', { op: 'union', a: big.id, b: small.id });
    const { missed } = coverage(both.doc, both.id, 6.1 * 5.3 * 4.7 + 2.3 * 1.7 * 3.1, VOXELS);
    expect(missed).toBeLessThanOrEqual(0.05);
  });

  it('covers the error of a coarse body mesh, whose volume it reports', () => {
    const sphere = ok(empty(), 'add_field_primitive', { shape: 'sphere', radius: 5 });
    for (const voxel of [0.5, 1, 2]) {
      const body = ok(sphere.doc, 'create_implicit_body', { field: sphere.id, voxel });
      const props = ok(body.doc, 'implicit_properties', { id: body.id }).data as unknown as Props;
      expect(props.volume).toBe(props.volumeMesh);
      expect(Math.abs(props.volume - (4 / 3) * Math.PI * 125)).toBeLessThanOrEqual(props.errorEstimate.value);
      // no smaller than the gap between its own two volumes, less the error of the quadrature
      expect(props.errorEstimate.value).toBeGreaterThanOrEqual(Math.abs(props.volume - props.volumeQuadrature));
    }
  });
});
