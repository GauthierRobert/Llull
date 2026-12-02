/** Supports params at their edges vs the slice schema (a command may never place what the saved file cannot load), deflectionLimit, overhang, connector-less trapezes. */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { MAX_TRAPEZE_LOADS, getSupports } from '@aec/systems/supports/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { HANGERS, supportScene } from './fixtures';
import { cs150Document } from '../../plant/piping/rteFixtures';
import { p1000Params, straightLine, trapezeScene } from './trapezeFixtures';

const roundTrips = (doc: CadDocument): void => {
  const loaded = deserializeDocument(serializeDocument(doc));
  expect(getSupports(loaded)).toEqual(getSupports(doc));
};

describe('param edges survive save and load', () => {
  it('trapeze at the load cap round-trips; one more is refused', () => {
    const scene = trapezeScene();
    const loads = (count: number): Array<{ positionMm: number; loadN: number }> =>
      Array.from({ length: count }, (_, k) => ({ positionMm: (k * 900) / 400, loadN: 1 }));
    const atCap = apply(scene.doc, 'place_trapeze', { ...p1000Params(scene), pointLoads: loads(MAX_TRAPEZE_LOADS - 2) });
    roundTrips(atCap);
    expectRefusal(scene.doc, 'place_trapeze', { ...p1000Params(scene), pointLoads: loads(MAX_TRAPEZE_LOADS - 1) }, 'HSP_TRAPEZE_GEOMETRY');
    const tooMany = execute(scene.doc, 'place_trapeze', { ...p1000Params(scene), pointLoads: loads(MAX_TRAPEZE_LOADS + 1) });
    expect(tooMany.rejected).toBe(true);
    expect(tooMany.document).toBe(scene.doc);
  });

  it('extreme catalogue values, overhang, every reference kind and the minimal trapeze round-trip', () => {
    const scene = trapezeScene();
    const tiny = {
      type: 'tiny',
      ratedLoadN: Number.MIN_VALUE,
      sectionModulusMm3: 1e-9,
      inertiaMm4: 1e-9,
      elasticModulusMpa: 1e-9,
      allowableStressMpa: 1e-9,
      allowableMomentNm: 1e-9,
      weightKgPerM: 0,
      maxPipeDn: 1e-9,
      dn: [1e-9],
      heightMm: 0,
    };
    let doc = apply(scene.doc, 'import_support_catalog', { catalog: { id: 'edge', components: [tiny] } });
    roundTrips(doc);
    doc = apply(doc, 'place_trapeze', { ...p1000Params(scene), overhangMm: 150 });
    doc = apply(doc, 'place_trapeze', {
      ...p1000Params(scene),
      firstOffsetMm: -10 + 10,
      services: [{ runId: scene.runA, alongMm: 5000, loadN: 0 }],
      spanMm: 1e-3,
    });
    roundTrips(doc);
    const planed = apply(doc, 'add_elevation_plane', { name: 'P', elevationMm: 4350 });
    for (const reference of [
      { kind: 'elevation', elevationMm: -1e9 },
      { kind: 'plane', plane: 'P' },
      { kind: 'level', levelId: 'x' },
      { kind: 'slab', slabId: 'x' },
    ]) {
      const result = execute(planed, 'place_trapeze', { ...p1000Params(scene), reference });
      if (!result.rejected) roundTrips(result.document);
    }
    const supports = supportScene();
    const byPlane = apply(apply(supports, 'add_elevation_plane', { name: 'P', elevationMm: 5000 }), 'place_supports', {
      ...HANGERS,
      reference: { kind: 'plane', plane: 'P' },
    });
    roundTrips(byPlane);
    roundTrips(apply(supports, 'place_supports', { ...HANGERS, reference: { kind: 'elevation', elevationMm: 5000 } }));
  });
});

describe('deflectionLimit', () => {
  it('must be positive', () => {
    const scene = trapezeScene();
    const doc = apply(scene.doc, 'place_trapeze', p1000Params(scene));
    for (const deflectionLimit of [0, -5]) expect(execute(doc, 'check_supports', { deflectionLimit }).rejected).toBe(true);
  });
});

describe('strut overhang', () => {
  it('is in the BOM cut length (0 by default) and the body, never in the statics', () => {
    const scene = trapezeScene();
    const plain = apply(scene.doc, 'place_trapeze', p1000Params(scene));
    const long = apply(scene.doc, 'place_trapeze', { ...p1000Params(scene), overhangMm: 100 });
    const cut = (doc: CadDocument): number =>
      data<{ rows: Array<{ strutCutLengthMm: number }> }>(doc, 'support_bom', {}).rows[0]?.strutCutLengthMm as number;
    expect(cut(plain)).toBeCloseTo(914.4, 9);
    expect(cut(long)).toBeCloseTo(1114.4, 9);
    const stress = (doc: CadDocument): unknown =>
      data<{ supports: Array<Record<string, unknown>> }>(doc, 'check_supports', {}).supports[0]?.['stressMpa'];
    expect(stress(long)).toBe(stress(plain));
    const id = getSupports(long).trapezeOrder[0] as string;
    const mesh = (doc: CadDocument): number[] =>
      (doc.entities[`${id}/body`] as unknown as { mesh: { positions: number[] } }).mesh.positions;
    const span = (positions: number[]): number =>
      Math.max(...positions.filter((_, k) => k % 3 === 1)) - Math.min(...positions.filter((_, k) => k % 3 === 1));
    expect(span(mesh(long)) - span(mesh(plain))).toBeCloseTo(100, 6);
    expect(execute(scene.doc, 'place_trapeze', { ...p1000Params(scene), overhangMm: -1 }).rejected).toBe(true);
  });
});

describe('trapezes without connector or structure rows', () => {
  const bare = (mounting: 'hung' | 'posted'): CadDocument => {
    const scene = straightLine(cs150Document(), '1001', 0);
    const doc = apply(scene.doc, 'import_support_catalog', {
      catalog: {
        id: 'bare',
        components: [{ type: 'bare_strut', heightMm: 40, ratedLoadN: 1000, source: 's', sectionModulusMm3: 3000, allowableStressMpa: 150 }],
      },
    });
    const reference = mounting === 'hung' ? { kind: 'elevation', elevationMm: 4350 } : { kind: 'elevation', elevationMm: 0 };
    return apply(doc, 'place_trapeze', {
      strut: 'bare_strut',
      spanMm: 914.4,
      mounting,
      reference,
      services: [{ runId: scene.runId, alongMm: 5000, loadN: 500 }],
    });
  };

  it.each(['hung', 'posted'] as const)('%s: readers work and the missing rod / post row is reported', (mounting) => {
    const doc = bare(mounting);
    const check = data<{ counts: { byCode: Record<string, number> } }>(doc, 'check_supports', {});
    expect(check.counts.byCode['HSP_ROD_UNDERSIZED']).toBe(1);
    const id = getSupports(doc).trapezeOrder[0] as string;
    expect(doc.entities[`${id}/body`]).toBeDefined();
    expect(data<{ sheets: Array<{ content: string }> }>(doc, 'export_support_drawing', {}).sheets[0]?.content).toContain('(not selected)');
    const bom =
      data<{ rows: Array<{ items: Array<{ role: string; type: string; catalogId: unknown }> }> }>(doc, 'support_bom', {}).rows[0]?.items ??
      [];
    expect(bom.filter((item) => item.role === 'connector').map((item) => item.type)).toEqual(
      mounting === 'hung' ? ['rod', 'rod'] : ['post', 'post'],
    );
    expect(bom[1]?.catalogId).toBeNull();
    expect(
      data<{ trapezes: Array<{ loadN: number }> }>(doc, 'support_loads', { source: 'weight', contents: 'empty' }).trapezes[0]?.loadN,
    ).toBe(500);
    roundTrips(doc);
  });
});

describe('elevation plane reader', () => {
  it('uses a stored worldElevationMm when the plane carries one', () => {
    const planed = apply(supportScene(), 'add_elevation_plane', { name: 'P', elevationMm: 1 });
    const slice = planed.systems?.coordinates as NonNullable<CadDocument['systems']>['coordinates'];
    const [id] = slice?.planeOrder as [string];
    const patched = {
      ...planed,
      systems: {
        ...planed.systems,
        coordinates: { ...slice, planes: { ...slice?.planes, [id]: { ...slice?.planes[id], worldElevationMm: 5000 } } },
      },
    } as CadDocument;
    const row = (
      ok(patched, 'place_supports', { ...HANGERS, reference: { kind: 'plane', plane: 'P' } }).data as {
        supports: Array<{ steelLevelMm: number }>;
      }
    ).supports[0];
    expect(row?.steelLevelMm).toBe(5000);
  });
});
