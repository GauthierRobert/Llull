import { describe, expect, it } from 'vitest';
import { explodedPosition, rebaseTilePositions } from '@ui/viewport/3d/links/tileTransform';

describe('explodedPosition', () => {
  it('returns the instance position unchanged without an offset and adds the offset otherwise', () => {
    const position: [number, number, number] = [1, 2, 3];
    expect(explodedPosition(position, undefined)).toBe(position);
    expect(explodedPosition(position, [10, 0, -3])).toEqual([11, 2, 0]);
  });
});

describe('rebaseTilePositions', () => {
  it('moves the bounding-box centre into the mesh translation and keeps world = center + local', () => {
    const far = 4_000_000;
    const source = new Float32Array([far, far + 4, far + 8, far + 8, far, far + 2]);
    const { positions, center } = rebaseTilePositions(source);
    expect(center).toEqual([far + 4, far + 2, far + 5]);
    expect(Array.from(positions)).toEqual([-4, 2, 3, 4, -2, -3]);
    for (let i = 0; i < source.length; i++) expect((positions[i] ?? 0) + (center[i % 3] ?? 0)).toBe(source[i]);
  });

  it('handles an empty buffer', () => {
    const empty = new Float32Array(0);
    expect(rebaseTilePositions(empty)).toEqual({ positions: empty, center: [0, 0, 0] });
  });
});
