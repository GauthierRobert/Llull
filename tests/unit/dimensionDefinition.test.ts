/** dimensionDefinition: the DXF definition points agree with what dimensionDrawing draws, and the same inputs give no definition. */
import { describe, expect, it } from 'vitest';
import type { Entity } from '@core/model/types';
import { dimensionDrawing } from '@core/geometry/dimensionAnnotation';
import { dimensionDefinition } from '@core/geometry/dimensionDefinition';

const base = { position: [0, 0, 0], rotation: [0, 0, 0], layerId: 'layer-default', color: '#000000' };
const point = (id: string, x: number, y: number): Entity => ({ ...base, id, kind: 'point', position: [x, y, 0] }) as unknown as Entity;
const line = (id: string, start: [number, number], end: [number, number]): Entity =>
  ({ ...base, id, kind: 'line', start, end }) as unknown as Entity;
const circle = (center: [number, number], radius: number): Entity =>
  ({ ...base, id: 'c', kind: 'circle', center, radius }) as unknown as Entity;
const arc = (center: [number, number], radius: number): Entity =>
  ({ ...base, id: 'a', kind: 'arc', center, radius, startAngle: 0, endAngle: 1 }) as unknown as Entity;
const ellipse = (rx: number, ry: number): Entity =>
  ({ ...base, id: 'e', kind: 'ellipse', center: [1, 1], radiusX: rx, radiusY: ry }) as unknown as Entity;

describe('dimensionDefinition', () => {
  it('linear: the dimension line is the third stroke of the drawing (horizontal and vertical)', () => {
    for (const [a, b] of [
      [point('a', 0, 0), point('b', 10, 4)],
      [point('a', 0, 0), point('b', 3, 10)],
    ] as const) {
      const definition = dimensionDefinition('linear', [a, b], 3);
      const drawing = dimensionDrawing('linear', [a, b], 3);
      expect(definition?.type).toBe('linear');
      if (definition?.type !== 'linear') throw new Error('expected linear');
      expect(drawing?.segments[2]).toEqual([definition.lineStart, definition.lineEnd]);
      expect(definition.angle).toBe(definition.lineStart[0] === definition.lineEnd[0] ? Math.PI / 2 : 0);
    }
  });

  it('aligned: the dimension line is parallel to the measured segment at the signed offset', () => {
    const [a, b] = [point('a', 0, 0), point('b', 10, 4)];
    const definition = dimensionDefinition('aligned', [a, b], -2);
    const drawing = dimensionDrawing('aligned', [a, b], -2);
    if (definition?.type !== 'aligned') throw new Error('expected aligned');
    expect(drawing?.segments[2]).toEqual([definition.lineStart, definition.lineEnd]);
    expect(definition.angle).toBeCloseTo(Math.atan2(4, 10), 12);
  });

  it('linear and aligned refuse coincident points, wrong kinds and missing targets', () => {
    expect(dimensionDefinition('linear', [point('a', 1, 1), point('b', 1, 1)], 3)).toBeNull();
    expect(dimensionDefinition('aligned', [point('a', 1, 1), null], 3)).toBeNull();
    expect(dimensionDefinition('linear', [circle([0, 0], 1), point('b', 1, 1)], 3)).toBeNull();
    expect(dimensionDefinition('radial', [point('a', 1, 1)], 3)).toBeNull();
    expect(dimensionDefinition('angular', [point('a', 0, 0), point('b', 1, 0)], 3)).toBeNull();
  });

  it('radius and diameter: the rim is where the drawn leader ends; a diameter has the opposite point, an arc / ellipse the same circle', () => {
    for (const target of [circle([5, 5], 4), arc([5, 5], 4), ellipse(6, 2)]) {
      for (const kind of ['radial', 'diameter'] as const) {
        const definition = dimensionDefinition(kind, [target], 1);
        const drawing = dimensionDrawing(kind, [target], 1);
        if (definition?.type !== 'radial' && definition?.type !== 'diameter') throw new Error('expected a circle dimension');
        expect(drawing?.segments[0]?.[1]).toEqual(definition.rim);
        expect(drawing?.segments[0]?.[0]).toEqual(definition.far);
        expect(definition.radius).toBe(target.kind === 'ellipse' ? 6 : 4);
      }
    }
    const fallback = dimensionDefinition('radial', [circle([0, 0], 2)], 99);
    if (fallback?.type !== 'radial') throw new Error('expected radial');
    expect(fallback.rim[0]).toBeCloseTo(2 * Math.SQRT1_2, 12);
  });

  it('angular from two lines: vertex at the intersection, far ends, arc point at the drawn radius on the bisector', () => {
    const [first, second] = [line('l1', [2, 0], [10, 0]), line('l2', [0, 3], [0, 9])];
    const definition = dimensionDefinition('angular', [first, second], 7);
    if (definition?.type !== 'angular') throw new Error('expected angular');
    expect(definition.threePoint).toBe(false);
    expect(definition.vertex).toEqual([0, 0]);
    expect(definition.first).toEqual([10, 0]);
    expect(definition.second).toEqual([0, 9]);
    expect(Math.hypot(...definition.arc)).toBeCloseTo(7, 12);
    expect(definition.arc[0]).toBeCloseTo(definition.arc[1], 12);
    const drawing = dimensionDrawing('angular', [first, second], 7);
    const rays = drawing?.segments.slice(-2) ?? [];
    expect(rays[0]?.[0]).toEqual([0, 0]);
    expect(dimensionDefinition('angular', [line('l1', [0, 0], [4, 0]), line('l2', [0, 1], [4, 1])], 7)).toBeNull();
    expect(dimensionDefinition('angular', [line('l1', [0, 0], [0, 0]), line('l2', [0, 1], [4, 1])], 7)).toBeNull();
  });

  it('angular from three points: the default arc radius follows the shorter arm; the reflex side is measured as the minor angle', () => {
    const [vertex, near, far] = [point('v', 0, 0), point('n', 20, 0), point('f', 0, 100)];
    const definition = dimensionDefinition('angular', [vertex, near, far], 5);
    if (definition?.type !== 'angular') throw new Error('expected angular');
    expect(definition.threePoint).toBe(true);
    expect(Math.hypot(...definition.arc)).toBeCloseTo(8, 12);
    const reflex = dimensionDefinition('angular', [vertex, point('a', -10, 1), point('b', -10, -1)], 4);
    if (reflex?.type !== 'angular') throw new Error('expected angular');
    expect(reflex.arc[0]).toBeLessThan(0);
    expect(Math.abs(reflex.arc[1])).toBeLessThan(0.5);
  });
});
