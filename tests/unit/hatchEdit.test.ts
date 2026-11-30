import { describe, it, expect } from 'vitest';
import { type CadDocument, type Entity, type RegionEntity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { regionHatchLines } from '@core/geometry/region';
import { plainHatch } from '@core/geometry/regionHatchPlain';
import { familyHatch } from '@lib/hatchFamilies';
import { STANDARD_HATCH_PATTERNS, baseSpacing } from '@lib/hatchPatterns';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';
import { docWith } from '../helpers/fixtureDocument';

const plate = { id: 'plate', kind: 'rectangle', width: 100, height: 60 };
const hole = { id: 'hole', kind: 'circle', center: [50, 30], radius: 10 };

/** A plate-with-hole region hatched with `params`. */
function hatched(params: Record<string, unknown> = {}): { doc: CadDocument; id: string } {
  const result = execute(docWith(plate, hole), 'hatch_region', { ids: ['plate', 'hole'], ...params });
  return { doc: result.document, id: result.affected[0] as string };
}

const regionIn = (doc: CadDocument, id: string): RegionEntity => doc.entities[id] as RegionEntity;

function expectRefused(doc: CadDocument, command: string, params: Record<string, unknown>, code: string): void {
  const result = execute(doc, command, params);
  expectNoOp(result, doc, code);
  expect(result.error?.code).toBe(code);
}

describe('edit_hatch', () => {
  it('changes pattern, spacing (scale factor), angle and origin in place; boundary and id are unchanged', () => {
    const { doc, id } = hatched({ pattern: 'lines', angle: 0, spacing: 4 });
    const before = regionIn(doc, id);
    const result = execute(doc, 'edit_hatch', { id, pattern: 'cross', scale: 2.5, angle: 0.5, origin: [1, 2] });
    expect(result.affected).toEqual([id]);
    const after = regionIn(result.document, id);
    expect(after.hatch).toEqual({ pattern: 'cross', angle: 0.5, spacing: 10, origin: [1, 2] });
    expect(after.loops).toBe(before.loops);
    expect(after.curves).toBe(before.curves);
    expect(result.document.order).toEqual(doc.order);
    expect(result.summary).toContain('cross hatch');
    expect(result.summary).toContain('origin [1, 2]');
  });

  it('is pure', () => {
    const { doc, id } = hatched();
    expectPure(doc, () => execute(doc, 'edit_hatch', { id, scale: 2 }));
  });

  it('the origin shifts the pattern lines; [0, 0] clears it', () => {
    const { doc, id } = hatched({ pattern: 'lines', angle: 0, spacing: 10 });
    const rows = (d: CadDocument): number[] => [...new Set(regionHatchLines(regionIn(d, id)).map(([a]) => Math.round(a[1] * 1e6) / 1e6))];
    expect(rows(doc).every((y) => Math.abs(y / 10 - Math.round(y / 10)) < 1e-9)).toBe(true);
    const moved = execute(doc, 'edit_hatch', { id, origin: [0, 3] }).document;
    expect(rows(moved).every((y) => Math.abs((y - 3) / 10 - Math.round((y - 3) / 10)) < 1e-9)).toBe(true);
    expect(rows(moved)).not.toEqual(rows(doc));
    const cleared = execute(moved, 'edit_hatch', { id, origin: [0, 0] }).document;
    expect(regionIn(cleared, id).hatch).not.toHaveProperty('origin');
  });

  it('pattern none removes the hatch; a hatchless region needs a pattern', () => {
    const { doc, id } = hatched();
    const none = execute(doc, 'edit_hatch', { id, pattern: 'none' });
    expect(regionIn(none.document, id).hatch).toBeUndefined();
    expect(none.summary).toContain('removed the hatch');
    expectRefused(none.document, 'edit_hatch', { id, scale: 2 }, 'REGION_NO_HATCH');
    expectRefused(none.document, 'edit_hatch', { id, pattern: 'none' }, 'REGION_NO_CHANGE');
    const again = execute(none.document, 'edit_hatch', { id, pattern: 'ANSI32' });
    expect(regionIn(again.document, id).hatch).toMatchObject({ pattern: 'ANSI32', angle: 0 });
    expect(regionIn(again.document, id).hatch?.spacing).toBeGreaterThan(0);
  });

  it('switching between line patterns and ANSI patterns resets the angle unless given', () => {
    const { doc, id } = hatched({ pattern: 'lines', angle: 1 });
    expect(regionIn(execute(doc, 'edit_hatch', { id, pattern: 'ANSI31' }).document, id).hatch?.angle).toBe(0);
    expect(regionIn(execute(doc, 'edit_hatch', { id, pattern: 'ANSI31', angle: 0.3 }).document, id).hatch?.angle).toBe(0.3);
    expect(regionIn(execute(doc, 'edit_hatch', { id, pattern: 'solid' }).document, id).hatch?.angle).toBe(1);
    const named = execute(doc, 'edit_hatch', { id, pattern: 'ANSI33', angle: 0.2 }).document;
    expect(regionIn(execute(named, 'edit_hatch', { id, pattern: 'lines' }).document, id).hatch?.angle).toBeCloseTo(Math.PI / 4, 12);
  });

  it('refuses with named codes', () => {
    const { doc, id } = hatched();
    expectRefused(doc, 'edit_hatch', { id: 'nope', scale: 2 }, 'REGION_ENTITY_NOT_FOUND');
    expectRefused(doc, 'edit_hatch', { id: 'plate', scale: 2 }, 'REGION_WRONG_KIND');
    expectRefused(doc, 'edit_hatch', { id }, 'REGION_NO_CHANGE');
    expectRefused(doc, 'edit_hatch', { id, scale: 0 }, 'REGION_BAD_PARAM');
    expectRefused(doc, 'edit_hatch', { id, scale: -1 }, 'REGION_BAD_PARAM');
    expectRefused(doc, 'edit_hatch', { id, origin: [1] }, 'REGION_BAD_PARAM');
    expectRefused(doc, 'edit_hatch', { id, pattern: 'none', scale: 2 }, 'REGION_BAD_PARAM');
  });

  it('the origin survives save / load and scale_entity scales it', () => {
    const { doc, id } = hatched({ pattern: 'ANSI32', spacing: 3, origin: [1, 2] });
    expect(regionIn(deserializeDocument(serializeDocument(doc)), id).hatch?.origin).toEqual([1, 2]);
    const scaled = execute(doc, 'scale_entity', { id, factor: 2 }).document;
    expect(regionIn(scaled, id).hatch).toMatchObject({ spacing: 6, origin: [2, 4] });
  });
});

describe('standard ANSI patterns', () => {
  const square = [
    [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ],
  ] as [number, number][][];

  it('ANSI31 equals the plain 45° lines at the same spacing (length and count)', () => {
    const named = familyHatch(square, STANDARD_HATCH_PATTERNS.ANSI31, 8, 0, [0, 0]);
    const lines = regionHatchLines({ loops: square, hatch: { pattern: 'lines', angle: Math.PI / 4, spacing: 1 } });
    const length = (segments: Array<[[number, number], [number, number]]>): number =>
      segments.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
    expect(named.length).toBe(regionHatchLines({ loops: square, hatch: { pattern: 'lines', angle: Math.PI / 4, spacing: 1 } }).length);
    expect(length(named)).toBeCloseTo(length(lines), 6);
  });

  it('ANSI32 draws pairs of lines (two families) and ANSI33 dashes the second family', () => {
    const steel = familyHatch(square, STANDARD_HATCH_PATTERNS.ANSI32, 4, 0, [0, 0]);
    const bronze = familyHatch(square, STANDARD_HATCH_PATTERNS.ANSI33, 4, 0, [0, 0]);
    const plain = familyHatch(square, [STANDARD_HATCH_PATTERNS.ANSI33[0]], 4, 0, [0, 0]);
    expect(steel.length).toBeGreaterThan(familyHatch(square, [STANDARD_HATCH_PATTERNS.ANSI32[0]], 4, 0, [0, 0]).length);
    expect(bronze.length).toBeGreaterThan(plain.length * 2);
    for (const [a, b] of bronze) {
      for (const [x, y] of [a, b]) {
        expect(x).toBeGreaterThanOrEqual(-1e-9);
        expect(x).toBeLessThanOrEqual(20 + 1e-9);
        expect(y).toBeGreaterThanOrEqual(-1e-9);
        expect(y).toBeLessThanOrEqual(20 + 1e-9);
      }
    }
  });

  it('ANSI37 crosses 45° and 135° lines; every pattern stays inside the hole-free area of a plate with a hole', () => {
    const { doc, id } = hatched({ pattern: 'ANSI37', spacing: 5 });
    const region = regionIn(doc, id);
    const lines = regionHatchLines(region);
    expect(lines.length).toBeGreaterThan(20);
    for (const [a, b] of lines) {
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as const;
      expect(Math.hypot(mid[0] - 50, mid[1] - 30)).toBeGreaterThan(10 - 1e-6);
    }
    expect(plainHatch(region.hatch as NonNullable<RegionEntity['hatch']>).pattern).toBe('cross');
  });

  it('every named pattern renders non-empty lines, with spacing relative to its base', () => {
    for (const name of Object.keys(STANDARD_HATCH_PATTERNS) as Array<keyof typeof STANDARD_HATCH_PATTERNS>) {
      const { doc, id } = hatched({ pattern: name, spacing: baseSpacing(name) * 4 });
      expect(regionHatchLines(regionIn(doc, id)).length, name).toBeGreaterThan(10);
      expect(plainHatch(regionIn(doc, id).hatch as NonNullable<RegionEntity['hatch']>).pattern).not.toBe(name);
    }
  });

  it('rotation, origin, caps and degenerate input', () => {
    const rotated = familyHatch(square, STANDARD_HATCH_PATTERNS.ANSI31, 8, Math.PI / 4, [0, 0]);
    expect(rotated.every(([a, b]) => Math.abs(a[0] - b[0]) < 1e-9)).toBe(true);
    const huge = familyHatch(square, STANDARD_HATCH_PATTERNS.ANSI35, 1e-6, 0, [0, 0]);
    expect(huge.length).toBeLessThan(120_000);
    expect(familyHatch(square, STANDARD_HATCH_PATTERNS.ANSI31, 0, 0, [0, 0])).toEqual([]);
    expect(familyHatch([], STANDARD_HATCH_PATTERNS.ANSI31, 1, 0, [0, 0])).toEqual([]);
    expect(familyHatch(square, [{ angle: 0, origin: [0, 0], delta: [0, 0], dashes: [] }], 1, 0, [0, 0])).toEqual([]);
    expect(plainHatch({ pattern: 'cross', angle: 1, spacing: 2 })).toEqual({ pattern: 'cross', angle: 1, spacing: 2 });
  });

  it('exports (SVG / DXF) draw a named pattern as its first family; ANSI37 as crossed lines', () => {
    const { doc } = hatched({ pattern: 'ANSI31', spacing: 3 });
    const svg = (execute(doc, 'export_svg', {}).data as { svg: string }).svg;
    expect(svg).toContain('<pattern');
    const dxf = (execute(doc, 'export_dxf', {}).data as { dxf: string }).dxf;
    expect(dxf).toContain('HATCH');
    const crossed = (execute(hatched({ pattern: 'ANSI37', spacing: 3 }).doc, 'export_svg', {}).data as { svg: string }).svg;
    expect(crossed.match(/<line /g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe('explode_region', () => {
  const explode = (doc: CadDocument, id: string): ReturnType<typeof execute> => execute(doc, 'explode_region', { id });

  it('plate with a round hole: one closed polyline and one circle, region removed, hatch dropped', () => {
    const { doc, id } = hatched();
    const result = explode(doc, id);
    expect(result.affected).toHaveLength(2);
    const [outer, inner] = result.affected.map((e) => result.document.entities[e] as Entity);
    expect(outer).toMatchObject({ kind: 'polyline', closed: true });
    expect(inner).toMatchObject({ kind: 'circle', radius: 10, center: [50, 30] });
    expect(result.document.entities[id]).toBeUndefined();
    expect(result.document.order).toEqual(['plate', 'hole', ...result.affected]);
    expect(result.summary).toContain('polyline, circle');
  });

  it('is pure', () => {
    const { doc, id } = hatched();
    expectPure(doc, () => explode(doc, id));
  });

  it('keeps lines and arcs exact (a D-shape: a line and a half circle) and keeps position / layer / colour', () => {
    const doc = docWith(
      { id: 'a', kind: 'arc', center: [0, 0], radius: 5, startAngle: 0, endAngle: Math.PI, position: [3, 4, 0] },
      { id: 'l', kind: 'line', start: [-5, 0], end: [5, 0], position: [3, 4, 0] },
    );
    const hatchedD = execute(doc, 'hatch_region', { ids: ['a', 'l'], color: '#ff0000' });
    const region = hatchedD.affected[0] as string;
    const result = explode(hatchedD.document, region);
    const kinds = result.affected.map((e) => (result.document.entities[e] as Entity).kind).sort();
    expect(kinds).toEqual(['arc', 'line']);
    const arc = result.document.entities[result.affected.find((e) => e.startsWith('arc')) as string] as Entity & { radius: number };
    expect(arc.radius).toBeCloseTo(5, 9);
    expect(arc.position).toEqual([3, 4, 0]);
    expect(arc.color).toBe('#ff0000');
  });

  it('a clockwise arc is stored counter-clockwise from its end', () => {
    const doc = docWith(
      { id: 'a', kind: 'arc', center: [0, 0], radius: 5, startAngle: Math.PI, endAngle: 2 * Math.PI },
      { id: 'l', kind: 'line', start: [-5, 0], end: [5, 0] },
    );
    const region = execute(doc, 'hatch_region', { ids: ['l', 'a'] });
    const result = explode(region.document, region.affected[0] as string);
    const arc = result.affected.map((e) => result.document.entities[e] as Entity).find((e) => e.kind === 'arc') as Entity & {
      startAngle: number;
      endAngle: number;
    };
    expect(Math.abs(arc.startAngle)).toBeCloseTo(Math.PI, 9);
    expect(Math.abs(arc.endAngle)).toBeCloseTo(0, 9);
  });

  it('an ellipse boundary becomes a tessellated polyline and says so; a curve-free region keeps its polygon', () => {
    const ellipse = execute(docWith({ id: 'e', kind: 'ellipse', center: [0, 0], radiusX: 6, radiusY: 3 }), 'hatch_region', { ids: ['e'] });
    const exploded = explode(ellipse.document, ellipse.affected[0] as string);
    expect(exploded.affected).toHaveLength(1);
    expect((exploded.document.entities[exploded.affected[0] as string] as Entity).kind).toBe('polyline');
    expect(exploded.summary).toContain('4 Bézier / ellipse segment(s) tessellated');
    const bare = { ...regionIn(ellipse.document, ellipse.affected[0] as string) } as Partial<RegionEntity> & RegionEntity;
    delete bare.curves;
    const polygonOnly = explode({ ...ellipse.document, entities: { ...ellipse.document.entities, [bare.id]: bare } }, bare.id);
    expect(polygonOnly.affected).toHaveLength(1);
  });

  it('a loop mixing lines, an arc and a Bézier run keeps each piece', () => {
    const doc = docWith({ id: 'r', kind: 'rectangle', width: 4, height: 2 });
    const base = execute(doc, 'hatch_region', { ids: ['r'] });
    const id = base.affected[0] as string;
    const region = regionIn(base.document, id);
    const mixed: RegionEntity = {
      ...region,
      loops: [
        [
          [0, 0],
          [4, 0],
          [4, 2],
          [2, 3],
          [0, 2],
        ],
      ],
      curves: [
        [
          {
            type: 'line',
            points: [
              [0, 0],
              [4, 0],
            ],
          },
          {
            type: 'line',
            points: [
              [4, 0],
              [4, 2],
            ],
          },
          {
            type: 'arc',
            points: [
              [4, 2],
              [2, 3],
              [0, 2],
            ],
          },
          {
            type: 'bezier',
            points: [
              [0, 2],
              [0, 1.5],
              [0, 0.5],
              [0, 0.2],
            ],
          },
          {
            type: 'line',
            points: [
              [0, 0.2],
              [0, 0],
            ],
          },
        ],
      ],
    };
    const result = explode({ ...base.document, entities: { ...base.document.entities, [id]: mixed } }, id);
    const kinds = result.affected.map((e) => (result.document.entities[e] as Entity).kind);
    expect(kinds).toEqual(['polyline', 'arc', 'polyline', 'line']);
    expect(result.summary).toContain('1 Bézier / ellipse segment(s) tessellated');
  });

  it('refuses unknown ids and non-regions', () => {
    const { doc } = hatched();
    expectRefused(doc, 'explode_region', { id: 'zzz' }, 'REGION_ENTITY_NOT_FOUND');
    expectRefused(doc, 'explode_region', { id: 'plate' }, 'REGION_WRONG_KIND');
    expect(execute(doc, 'explode_region', { id: 'plate' }).error?.remediation).toBe('Pass a region id.');
  });
});
