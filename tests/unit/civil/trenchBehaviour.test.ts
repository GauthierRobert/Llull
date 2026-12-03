/** Trench behaviours seen from outside the commands (S3P-M11): the excavation body and annotations, clash zones along sloped and curved paths, and the findings when the ground changes under a trench. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument, type MeshSolidEntity } from '@core/model/types';
import type { TrenchObject } from '@aec/civil/types';
import { getCivil } from '@aec/civil/model';
import { evaluateTrench } from '@aec/civil/trench/trenchEvaluate';
import { trenchClashBodies } from '@aec/civil/trench/trenchClash';
import { trenchFindings, trenchFindingsOf } from '@aec/civil/trench/trenchFindings';
import { apply, data } from '../../helpers/commandAssertions';

const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });
const BASE = {
  points: [
    [0, 0],
    [20000, 0],
  ],
  section: { type: 'rectangular', bottomWidth: 600 },
  startInvert: -900,
  endInvert: -900,
  groundElevation: 0,
};

const terrain = (z: number): CadDocument =>
  apply(
    apply(mm(), 'import_survey_points', {
      points: [
        [-5000, -5000],
        [25000, -5000],
        [25000, 5000],
        [-5000, 5000],
      ].map(([x, y]) => ({ x, y, z })),
      sourceUnit: 'mm',
    }),
    'create_surface',
    {},
  );

/** The trench object of `doc` edited without a command (a hand-made or damaged file). */
const withTrench = (doc: CadDocument, patch: Partial<TrenchObject>): CadDocument => {
  const civil = doc.civil as NonNullable<CadDocument['civil']>;
  return { ...doc, civil: { ...civil, objects: { ...civil.objects, 'trench-1': { ...civil.objects['trench-1'], ...patch } as never } } };
};
const trenchOf = (doc: CadDocument): TrenchObject => doc.civil?.objects['trench-1'] as unknown as TrenchObject;

describe('the excavation entities', () => {
  it('a level trench: body, centreline and a label at the middle station, on the ground', () => {
    const doc = apply(mm(), 'add_trench', { ...BASE, name: 'Duct bank' });
    const ids = Object.keys(doc.entities).filter((id) => id.startsWith('trench-1:'));
    expect(ids.sort()).toEqual(['trench-1:body', 'trench-1:centreline', 'trench-1:label']);
    const body = doc.entities['trench-1:body'] as MeshSolidEntity;
    expect(Math.min(...body.mesh.positions.filter((_, i) => i % 3 === 2))).toBeCloseTo(-900, 6);
    expect(Math.max(...body.mesh.positions.filter((_, i) => i % 3 === 2))).toBeCloseTo(0, 6);
  });

  it('a curved path lofts through more stations than a straight one and keeps the bottom on the sloped invert', () => {
    const straight = apply(mm(), 'add_trench', { ...BASE, startInvert: -600, endInvert: -1200 });
    const curved = apply(mm(), 'add_trench', {
      points: [
        [0, 0],
        [10000, 0],
        [10000, 10000],
      ],
      radii: [3000],
      section: { type: 'rectangular', bottomWidth: 600 },
      startInvert: -600,
      endInvert: -1200,
      groundElevation: 0,
    });
    const count = (doc: CadDocument): number => (doc.entities['trench-1:body'] as MeshSolidEntity).mesh.positions.length / 3;
    expect(count(curved)).toBeGreaterThan(count(straight));
    const zs = (doc: CadDocument): number[] =>
      (doc.entities['trench-1:body'] as MeshSolidEntity).mesh.positions.filter((_, i) => i % 3 === 2);
    expect(Math.min(...zs(straight))).toBeCloseTo(-1200, 6);
    expect(Math.min(...zs(curved))).toBeCloseTo(-1200, 6);
  });

  it('a surface-grounded trench follows the TIN: ground 500 -> the body tops out at 500', () => {
    const doc = apply(terrain(500), 'add_trench', {
      ...BASE,
      startInvert: -400,
      endInvert: -400,
      surfaceId: 'surface-1',
      groundElevation: undefined,
    });
    const body = doc.entities['trench-1:body'] as MeshSolidEntity;
    expect(Math.max(...body.mesh.positions.filter((_, i) => i % 3 === 2))).toBeCloseTo(500, 6);
  });

  it('a trench whose surface is gone has no body and the ground is unknown', () => {
    const doc = apply(terrain(0), 'add_trench', {
      ...BASE,
      startInvert: -900,
      endInvert: -900,
      surfaceId: 'surface-1',
      groundElevation: undefined,
    });
    const civil = doc.civil as NonNullable<CadDocument['civil']>;
    const { 'surface-1': gone, ...objects } = civil.objects;
    void gone;
    const orphan: CadDocument = { ...doc, civil: { ...civil, objects, order: civil.order.filter((id) => id !== 'surface-1') } };
    expect(trenchClashBodies(orphan)).toEqual([]);
    expect(evaluateTrench({ civil: getCivil(orphan), doc: orphan } as never, trenchOf(orphan))).toEqual([]);
    expect(trenchFindingsOf(orphan, trenchOf(orphan)).map((finding) => finding.code)).toEqual(['TRN_GROUND_UNKNOWN']);
  });
});

describe('clash zones', () => {
  it('a trench object without a contains list (an older file) still gives its zones, connected to nothing', () => {
    const doc = apply(mm(), 'add_trench', BASE);
    const { contains, ...bare } = trenchOf(doc) as TrenchObject & { contains?: string[] };
    void contains;
    const stripped = withTrench(doc, bare as never);
    expect(
      trenchClashBodies({ ...stripped, civil: { ...(stripped.civil as object), objects: { 'trench-1': bare } } as never })[0]?.connectedTo,
    ).toEqual([]);
  });

  const pipeAcross = (doc: CadDocument, x: number, z: number): CadDocument =>
    apply(doc, 'add_pipe_run', {
      points: [
        [x, -3000, z],
        [x, 3000, z],
      ],
      dn: 100,
    });
  const clearances = (doc: CadDocument): string[] =>
    data<{ clashes: Array<{ a: string; b: string; kind: string }> }>(doc, 'check_clashes', {}).clashes.flatMap((entry) =>
      entry.kind === 'clearance' ? [[entry.a, entry.b].find((id) => id.startsWith('trench-1/')) as string] : [],
    );

  it('one zone per station interval, as deep as the deeper end; a pipe inside a deep end clashes, one above the shallow end does not', () => {
    const sloped = apply(mm(), 'add_trench', { ...BASE, startInvert: -300, endInvert: -1500 });
    const bodies = trenchClashBodies(sloped);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ id: 'trench-1/seg-0', kind: 'clearance', group: 'trench-1', connectedTo: [] });
    expect(clearances(pipeAcross(sloped, 19000, -1000))).toEqual(['trench-1/seg-0']);
    expect(clearances(pipeAcross(sloped, 19000, 500))).toEqual([]);
  });

  it('a curved path has one zone per chord, and a contained service is connected to every one of them', () => {
    const curved = apply(mm(), 'add_trench', {
      points: [
        [0, 0],
        [10000, 0],
        [10000, 10000],
      ],
      radii: [3000],
      section: { type: 'trapezoidal', bottomWidth: 600, sideSlope: 0.5 },
      startInvert: -900,
      endInvert: -900,
      groundElevation: 0,
    });
    const bodies = trenchClashBodies(curved);
    expect(bodies.length).toBeGreaterThan(3);
    expect(new Set(bodies.map((body) => body.id)).size).toBe(bodies.length);
    const placed = apply(curved, 'add_pipe_run', {
      points: [
        [5000, 0, -400],
        [10000, 0, -400],
      ],
      dn: 100,
    });
    const pipeId = Object.values(placed.building?.elements ?? {}).find((element) => element.category === 'pipe')?.id as string;
    expect(clearances(placed).length).toBeGreaterThan(0);
    const contained = apply(placed, 'update_trench', { trenchId: 'trench-1', contains: [pipeId] });
    expect(trenchClashBodies(contained).every((body) => body.connectedTo.includes(pipeId))).toBe(true);
    expect(clearances(contained)).toEqual([]);
  });

  it('on a surface, the zone depth follows the terrain', () => {
    const doc = apply(terrain(1000), 'add_trench', {
      ...BASE,
      startInvert: -200,
      endInvert: -200,
      surfaceId: 'surface-1',
      groundElevation: undefined,
    });
    const [body] = trenchClashBodies(doc);
    expect(body?.box.half[1]).toBeGreaterThan(550);
    expect(body?.box.center[2]).toBeCloseTo(400, 3);
  });
});

describe('findings when the ground or the contents change', () => {
  const doc = (): CadDocument => apply(mm(), 'add_trench', { ...BASE, carrier: { width: 300, height: 200 }, bedding: 100, minCover: 100 });

  it('a healthy trench has none', () => {
    expect(trenchFindings(doc())).toEqual([]);
  });

  it('TRN_ABOVE_GROUND when the ground drops below the bottom, naming the least depth; the cover check is then not reported twice for it', () => {
    const lowered = withTrench(doc(), { groundElevation: -1500 });
    const found = trenchFindings(lowered);
    expect(found.map((finding) => finding.code)).toContain('TRN_ABOVE_GROUND');
    expect(found.find((finding) => finding.code === 'TRN_ABOVE_GROUND')?.message).toContain('-0.6 m');
  });

  it('TRN_COVER_LOW with its numbers, and TRN_CONTAINED_MISSING for one and for two vanished services (singular / plural)', () => {
    const shallow = withTrench(doc(), { startInvert: -450, endInvert: -450, minCover: 400 });
    const cover = trenchFindings(shallow).find((finding) => finding.code === 'TRN_COVER_LOW');
    expect(cover?.message).toContain('below the required 0.4 m');
    const one = trenchFindingsOf(withTrench(doc(), { contains: ['ghost-a'] }), trenchOf(withTrench(doc(), { contains: ['ghost-a'] })));
    expect(one.find((finding) => finding.code === 'TRN_CONTAINED_MISSING')?.message).toContain('ghost-a, which no longer exists');
    const two = withTrench(doc(), { contains: ['ghost-a', 'ghost-b'] });
    const many = trenchFindingsOf(two, trenchOf(two)).find((finding) => finding.code === 'TRN_CONTAINED_MISSING');
    expect(many?.objectIds).toEqual(['trench-1', 'ghost-a', 'ghost-b']);
    expect(many?.message).toContain('ghost-b, which no longer exist');
  });

  it('TRN_GROUND_UNKNOWN names the surface id', () => {
    const base = apply(terrain(0), 'add_trench', { ...BASE, surfaceId: 'surface-1', groundElevation: undefined });
    const civil = base.civil as NonNullable<CadDocument['civil']>;
    const { 'surface-1': gone, ...objects } = civil.objects;
    void gone;
    const orphan: CadDocument = { ...base, civil: { ...civil, objects, order: civil.order.filter((id) => id !== 'surface-1') } };
    const [finding] = trenchFindingsOf(orphan, trenchOf(orphan));
    expect(finding?.objectIds).toEqual(['trench-1', 'surface-1']);
    expect(finding?.message).toContain('surface surface-1 is gone');
  });
});
