/** The TypeScript trace (`traceLocal`): translation invariance at site coordinates, non-finite input, and the agreement matrix at site coordinates. */
import { describe, expect, it } from 'vitest';
import type { HiddenLineBody, HiddenLineView } from '@core/geometry/drawingTracePort';
import { traceLocal } from '@aec/systems/drawings/outlines';
import type { CadDocument } from '@core/model/types';
import { apply, data } from '../../../helpers/commandAssertions';
import { create, styled } from './fixtures';

function cuboid(min: number[], max: number[]): number[] {
  const c = (x: number, y: number, z: number): number[] => [x ? max[0]! : min[0]!, y ? max[1]! : min[1]!, z ? max[2]! : min[2]!];
  const quads = [
    [c(0, 0, 0), c(0, 1, 0), c(1, 1, 0), c(1, 0, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(0, 1, 1), c(1, 1, 1), c(1, 1, 0)],
    [c(0, 0, 0), c(0, 0, 1), c(0, 1, 1), c(0, 1, 0)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
  ];
  return quads.flatMap((q) => [q[0]!, q[1]!, q[2]!, q[0]!, q[2]!, q[3]!].flat());
}
const shift = (positions: number[], by: number[]): number[] => positions.map((value, index) => value + (by[index % 3] as number));
const south = (rect: [number, number, number, number], low: number, high: number): HiddenLineView => ({
  viewer: [0, -1, 0],
  uAxis: 0,
  uSign: 1,
  vAxis: 2,
  depthAxis: 1,
  rect,
  low,
  high,
  viewerPlane: low,
});
const body = (positions: number[], wantHidden: boolean): HiddenLineBody => ({ positions: Float64Array.from(positions), wantHidden });

describe('traceLocal', () => {
  const front = cuboid([0, 0, 0], [60, 10, 60]);
  const back = cuboid([20, 50, 10], [40, 60, 30]);
  const reference = traceLocal(south([-100, -100, 200, 200], -1000, 1000), [body(front, false), body(back, true)]);

  it.each([2_200_000, 12_000_000, 500_000_000])(
    'draws a body translated by %d mm (site coordinates) as the same pieces shifted',
    (offset) => {
      const by = [offset, 3 * offset, 0];
      const moved = traceLocal(south([by[0]! - 100, -100, by[0]! + 200, 200], by[1]! - 1000, by[1]! + 1000), [
        body(shift(front, by), false),
        body(shift(back, by), true),
      ]);
      expect(reference[0]?.visible.length).toBeGreaterThan(0);
      expect(reference[1]?.hidden.length).toBeGreaterThan(0);
      moved.forEach((lines, index) => {
        const expected = reference[index]!;
        expect(lines.produced).toBe(expected.produced);
        expect(lines.visible.length).toBe(expected.visible.length);
        expect(lines.hidden.length).toBe(expected.hidden.length);
        lines.visible.forEach((value, k) =>
          expect(Math.abs(value - (expected.visible[k] as number) - (k % 2 === 0 ? by[0]! : 0))).toBeLessThan(2e-3),
        );
      });
    },
  );

  it('ignores a body with a value that is not finite (no NaN lines, the others unchanged)', () => {
    const broken = [...front];
    broken[4] = Number.POSITIVE_INFINITY;
    const lines = traceLocal(south([-100, -100, 200, 200], -1000, 1000), [body(broken, false), body(back, true)]);
    expect(lines[0]).toMatchObject({ produced: 0 });
    expect(lines[0]?.visible.length).toBe(0);
    expect(lines[1]?.visible.every(Number.isFinite)).toBe(true);
  });
});

describe('the agreement matrix at site coordinates', () => {
  const site = (): CadDocument => {
    const base = styled();
    const moved = apply(base, 'move_building_element', {
      elementIds: ['equipment-1', 'equipment-2', 'equipment-3'],
      delta: [12_000_000, 3_000_000],
    });
    return apply(moved, 'define_space', {
      name: 'SITE',
      kind: 'drawing_volume',
      box: { min: [11_999_000, 2_999_000, 0], max: [12_004_000, 3_005_000, 6000] },
    });
  };

  it('draws the equipment (not the wireframe of a failed weld) and follows a move', () => {
    const made = create(site(), { volume: 'SITE', viewStyle: 'equip', views: ['plan'] });
    const id = made.rows[0]?.id as string;
    const svg = data<{ files: Array<{ content: string }>; upToDate: boolean; matchesRecord: boolean }>(made.doc, 'export_volume_drawing', {
      drawingId: id,
    });
    expect(svg).toMatchObject({ upToDate: true, matchesRecord: true });
    const lines = (svg.files[0]?.content.match(/<line /g) ?? []).length;
    const flat = create(styled(), { volume: 'AREA-A', viewStyle: 'equip', views: ['plan'] });
    const reference =
      data<{ files: Array<{ content: string }> }>(flat.doc, 'export_volume_drawing', { drawingId: flat.rows[0]?.id }).files[0]?.content ??
      '';
    expect(lines).toBeLessThanOrEqual((reference.match(/<line /g) ?? []).length + 4);
    const moved = apply(made.doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [0, 100] });
    const out = data<{ upToDate: boolean; matchesRecord: boolean }>(moved, 'export_volume_drawing', { drawingId: id });
    if (out.upToDate) expect(out.matchesRecord).toBe(true);
    expect(out.upToDate).toBe(false);
  });
});
