import { beforeAll, describe, expect, it } from 'vitest';
import type { GeometryKernel } from '@core/geometry/kernel';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import { ctxWith, ok } from './fixtures';

const metric = (): CadDocument => ok(createEmptyDocument(), 'add_metric_fasteners', {}).document;
const select = (params: Record<string, unknown>): CommandResult =>
  execute(metric(), 'select_fastener', { family: 'ISO4017', diameterDash: '8', nut: 'ISO4032', ...params });
const stack = (value: number): { stack: { value: number; unit: string } } => ({ stack: { value, unit: 'mm' } });

describe('add_metric_fasteners', () => {
  it('is pure, adds three families, survives a save and changes nothing the second time', () => {
    const empty = createEmptyDocument();
    const before = structuredClone(empty);
    const doc = ok(empty, 'add_metric_fasteners', {}).document;
    expect(empty).toEqual(before);
    expect(Object.keys(doc.fasteners?.catalogs ?? {})).toEqual(['ISO4017', 'ISO4032', 'ISO7089']);
    expect(deserializeDocument(serializeDocument(doc)).fasteners).toEqual(doc.fasteners);
    expect(execute(doc, 'add_metric_fasteners', {}).document).toBe(doc);
  });

  it('its families are a valid catalogue file, unordered lengths are not', () => {
    const families = structuredClone(Object.values(metric().fasteners?.catalogs ?? {})) as unknown as Array<Record<string, unknown>>;
    const file = { format: 'llull-fastener-catalog', schemaVersion: 1, families };
    expect(ok(createEmptyDocument(), 'import_fastener_catalog', { catalog: file }).summary).toMatch(/3 fastener/);
    const sizes = families[0]?.['sizes'] as Array<{ lengths: { values: number[] } }>;
    sizes[0]!.lengths.values.reverse();
    expect(execute(createEmptyDocument(), 'import_fastener_catalog', { catalog: file }).error?.code).toBe('FAST_CATALOG_INVALID');
  });
});

describe('select_fastener on a metric screw', () => {
  // M8 through 20 mm: 20 + 2 x 1.8 (washers) + 6.8 (nut) + 1.25 (one thread) = 31.65 -> 35 mm
  it.each([
    [20, { washer: 'ISO7089' }, 'ISO4017-M8x35'],
    [20, {}, 'ISO4017-M8x30'], // 28.05
    [20, { washer: 'ISO7089', washerSide: 'nut' }, 'ISO4017-M8x30'], // 29.85
    [21.95, {}, 'ISO4017-M8x30'], // exactly 30
    [21.96, {}, 'ISO4017-M8x35'],
  ])('%s mm %j -> %s', (thickness, extra, partNumber) => {
    expect(select({ ...stack(thickness), ...extra }).data).toMatchObject({ ok: true, partNumber });
  });

  it('refuses a stack no listed screw reaches through, and a screw without its nut', () => {
    expect(select(stack(90)).error?.code).toBe('FAST_LENGTH_UNLISTED');
    expect(execute(metric(), 'select_fastener', { family: 'ISO4017', diameterDash: '8', ...stack(20) }).error?.code).toBe(
      'FAST_NUT_REQUIRED',
    );
  });

  it('refuses an unknown nut or washer family and a nut without its height', () => {
    expect(select({ ...stack(20), nut: 'X' }).error?.code).toBe('FAST_FAMILY_UNKNOWN');
    expect(select({ ...stack(20), washer: 'X' }).error?.code).toBe('FAST_FAMILY_UNKNOWN');
    expect(select({ ...stack(20), nut: 'ISO7089' }).error?.code).toBe('FAST_PROTRUSION_UNKNOWN');
  });
});

describe('insert_fastener_stack with a metric screw', () => {
  let kernel: GeometryKernel;
  beforeAll(async () => {
    kernel = await createManifoldKernel();
  });

  it('puts a washer on each side, the nut on the last one, and lists real parts', () => {
    const plate = ok(metric(), 'add_box', { size: [40, 40, 20], anchor: 'min', position: [0, 0, 0] });
    const placed = ok(
      plate.document,
      'insert_fastener_stack',
      {
        family: 'ISO4017',
        diameterDash: '8',
        nut: 'ISO4032',
        washer: 'ISO7089',
        stackIds: [plate.affected[0]],
        axisPoint: [20, 20, 0],
        axis: [0, 0, -1],
        holeMode: 'cut_clearance',
      },
      ctxWith(kernel),
    );
    const doc = placed.document;
    const record = Object.values(doc.fasteners?.stacks ?? {})[0];
    expect(record?.washers.map(({ side }) => side)).toEqual(['head', 'nut']);
    const extent = (id: string | undefined): [number, number] => {
      const { min, max } = entityBoundsInDoc(doc, doc.entities[id ?? '']!);
      return [min[2], max[2]].map((value) => Number(value.toFixed(3))) as [number, number];
    };
    expect(extent(record?.washers[0]?.instanceId)).toEqual([20, 21.6]);
    expect(extent(record?.washers[1]?.instanceId)).toEqual([-1.6, 0]);
    expect(extent(record?.nut?.instanceId)).toEqual([-8.4, -1.6]);
    expect(extent(record?.fastener.instanceId)).toEqual([-13.4, 26.9]); // 35 mm below a 5.3 mm head
    expect(record?.holeDiameter).toBeCloseTo(9);
    const parts = Object.values(doc.components).map(({ partRef }) => partRef);
    expect(parts.map((part) => part?.family)).toEqual(['ISO4017', 'ISO7089', 'ISO4032']);
    expect(parts.some((part) => part?.representative === true)).toBe(false);
  });
});

describe('size_bolt', () => {
  const size = (params: Record<string, unknown>): CommandResult => execute(createEmptyDocument(), 'size_bolt', params);
  const newton = (value: number): { value: number; unit: string } => ({ value, unit: 'N' });

  it('matches the hand calculation for M8 class 8.8', () => {
    // As 36.61 mm², preload 0.75 x 580 x As = 15 925 N, T = 0.2 F d = 25.5 N·m, least preload 0.65 x 0.95 = 9834 N -> 6556 N at factor 1.5
    const data = size({ tension: newton(6500), safetyFactor: 1.5 }).data as { recommended: Record<string, number> };
    expect(data.recommended).toMatchObject({ size: 'M8', ok: true });
    expect(data.recommended['stressAreaMm2']).toBeCloseTo(36.61, 2);
    expect(data.recommended['torqueNm']).toBeCloseTo(25.5, 1);
    expect(data.recommended['openingUse']).toBeCloseTo(0.9915, 3);
    expect(size({ tension: newton(6600) }).data).toMatchObject({
      recommended: { size: 'M10' },
      safetyFactor: { value: 1.5, defaulted: true },
    });
  });

  it('counts the sideways force with the von Mises weight', () => {
    // sqrt(3) x 1.5 x 9000 / 640 = 36.54 mm² <= 36.61
    expect(size({ shear: newton(9000) }).data).toMatchObject({ recommended: { size: 'M8' } });
    expect(size({ shear: newton(9100) }).data).toMatchObject({ recommended: { size: 'M10' } });
  });

  it('a stronger class gives a smaller bolt, kN and N agree', () => {
    expect(size({ tension: { value: 6.6, unit: 'kN' }, propertyClass: '10.9' }).data).toMatchObject({ recommended: { size: 'M8' } });
    expect(size({ tension: { value: 6.6, unit: 'kN' }, propertyClass: 'A2-70' }).data).toMatchObject({ recommended: { size: 'M10' } });
  });

  it.each([
    [{}, 'FAST_LOAD_MISSING'],
    [{ tension: { value: 5, unit: 'mm' } }, 'MAT_UNIT_DIMENSION'],
    [{ tension: { value: 5, unit: 'MN' } }, 'FAST_LOAD_TOO_LARGE'],
  ])('%j -> %s', (params, code) => {
    expect(size(params).error?.code).toBe(code);
  });
});
