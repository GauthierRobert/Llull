import { describe, it, expect } from 'vitest';
import { createEmptyDocument, type CadDocument, type RegionEntity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { MAX_PROFILE_POINTS } from '@core/commands/limits';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';
import { docWith } from '../helpers/fixtureDocument';
import { xy } from '../helpers/xy';

const empty = createEmptyDocument();
const bowTie = xy(0, 0, 12, 10, 10, 0, 0, 8);
const figureEight = xy(0, 0, 10, 0, 0, 10, 12, 10);
/** A square whose 5th vertex lands on the opposite edge: a loop touching itself. */
const selfTouch = xy(0, 0, 10, 0, 10, 10, 5, 0, 0, 10);
const concave = xy(0, 0, 10, 0, 10, 10, 6, 10, 6, 4, 4, 4, 4, 10, 0, 10);
const square = xy(0, 0, 10, 0, 10, 10, 0, 10);

/** A closed regular polygon with `n` points. */
const ngon = (n: number): Array<[number, number]> =>
  Array.from({ length: n }, (_, k): [number, number] => [100 * Math.cos((2 * Math.PI * k) / n), 100 * Math.sin((2 * Math.PI * k) / n)]);

describe('PROFILE_SELF_INTERSECTING: extrude_profile / revolve_profile inline profiles', () => {
  it.each([
    ['bow-tie', bowTie],
    ['figure-eight', figureEight],
    ['self-touching vertex', selfTouch],
  ])('extrude_profile refuses a %s', (_label, profile) => {
    const result = execute(empty, 'extrude_profile', { profile, depth: 3 });
    expectNoOp(result, empty, 'PROFILE_SELF_INTERSECTING');
    expect(result.error?.code).toBe('PROFILE_SELF_INTERSECTING');
    expect(result.error?.paths).toHaveLength(2);
    expect(result.error?.paths[0]).toMatch(/^profile\[\d+\]$/);
  });
  it.each([
    ['bow-tie', bowTie],
    ['self-touching vertex', selfTouch],
  ])('revolve_profile refuses a %s', (_label, profile) => {
    const result = execute(empty, 'revolve_profile', { profile });
    expectNoOp(result, empty, 'PROFILE_SELF_INTERSECTING');
    expect(result.error?.code).toBe('PROFILE_SELF_INTERSECTING');
  });
  it('a valid concave profile still extrudes and revolves', () => {
    expect(execute(empty, 'extrude_profile', { profile: concave, depth: 3 }).affected).toHaveLength(1);
    expect(execute(empty, 'revolve_profile', { profile: xy(1, 0, 3, 0, 3, 4, 2, 2, 1, 4) }).affected).toHaveLength(1);
  });
  it('is pure', () => {
    expectPure(empty, () => execute(empty, 'extrude_profile', { profile: bowTie, depth: 3 }));
  });
  it('repeated points are ignored: a closing copy or consecutive duplicates still extrude and revolve, and are not refused by thin', () => {
    const closed = [...square, square[0] as [number, number]];
    const doubled = [square[0], square[1], square[1], square[2], square[3]] as Array<[number, number]>;
    const thin = { thickness: 1, side: 'centre' as const };
    for (const profile of [closed, doubled]) {
      expect(execute(empty, 'extrude_profile', { profile, depth: 3 }).affected).toHaveLength(1);
      expect(execute(empty, 'revolve_profile', { profile: profile.map(([x, y]) => [x + 20, y]) }).affected).toHaveLength(1);
      expect(execute(empty, 'extrude_profile', { profile, depth: 3, thin }).summary).not.toContain('PROFILE_SELF_INTERSECTING');
    }
  });
  it('a duplicate point does not shift the reported point indices; a closing-edge spike is refused', () => {
    const result = execute(empty, 'extrude_profile', { profile: [...xy(0, 0, 10, 0, 10, 0, 10, 10, 5, 0)], depth: 3 });
    expect(result.error?.code).toBe('PROFILE_SELF_INTERSECTING');
    expect(result.error?.paths).toEqual(['profile[0]', 'profile[4]']);
  });
  it('a duplicate at an offending edge start names the real edge; a closing duplicate does not break thin', () => {
    const result = execute(empty, 'extrude_profile', { profile: xy(0, 0, 10, 0, 10, 10, 5, 0, 5, 0, 0, 10), depth: 3 });
    expect(result.error?.paths).toEqual(['profile[0]', 'profile[4]']);
    const thin = { thickness: 1, side: 'outside' as const };
    const ring = execute(empty, 'extrude_profile', { profile: [...square, square[0] as [number, number]], depth: 3, thin });
    expect(ring.summary).not.toContain('too large');
  });
  it('a 10000-point outline is checked: valid passes quickly, a pinched one is refused', () => {
    const big = ngon(MAX_PROFILE_POINTS);
    expect(execute(empty, 'extrude_profile', { profile: big, depth: 3 }).affected).toHaveLength(1);
    const pinched = big.map((point, k): [number, number] => (k === 5000 ? [100, 0] : point));
    expectNoOp(execute(empty, 'extrude_profile', { profile: pinched, depth: 3 }), empty, 'PROFILE_SELF_INTERSECTING');
  });
});

describe('PROFILE_SELF_INTERSECTING: drawn sketches and thin walls', () => {
  it('extrude_profile / revolve_profile refuse a bow-tie closed polyline sketch', () => {
    const drawn = execute(empty, 'draw_polyline', { points: bowTie, closed: true });
    const id = drawn.affected[0] as string;
    const extruded = execute(drawn.document, 'extrude_profile', { id, depth: 2 });
    expectNoOp(extruded, drawn.document, 'PROFILE_SELF_INTERSECTING');
    expect(extruded.error?.ids).toEqual([id]);
    expectNoOp(execute(drawn.document, 'revolve_profile', { profileIds: [id] }), drawn.document, 'PROFILE_SELF_INTERSECTING');
  });
  it('a valid closed polyline sketch still extrudes', () => {
    const drawn = execute(empty, 'draw_polyline', { points: concave, closed: true });
    expect(execute(drawn.document, 'extrude_profile', { id: drawn.affected[0] as string, depth: 2 }).affected).toHaveLength(1);
  });
  it('thin extrusion of a closed bow-tie is refused, an open path is not checked', () => {
    const thin = { thickness: 1, side: 'centre' as const };
    expectNoOp(execute(empty, 'extrude_profile', { profile: bowTie, depth: 2, thin }), empty, 'PROFILE_SELF_INTERSECTING');
    const open = execute(empty, 'extrude_profile', { profile: xy(0, 0, 10, 0, 10, 10), depth: 2, thin, openPath: true });
    expect(open.affected).toHaveLength(1);
  });
});

describe('PROFILE_SELF_INTERSECTING: sweep_profile and loft_sections', () => {
  const path = [
    [0, 0, 0],
    [0, 0, 20],
  ];
  it('sweep_profile refuses a bow-tie section and keeps a valid one', () => {
    const bad = execute(empty, 'sweep_profile', { path, section: bowTie });
    expectNoOp(bad, empty, 'PROFILE_SELF_INTERSECTING');
    expect(bad.error?.code).toBe('PROFILE_SELF_INTERSECTING');
    expect(execute(empty, 'sweep_profile', { path, section: square }).affected).toHaveLength(1);
  });
  it('sweep_profile refuses a bow-tie station ring', () => {
    const stations = [
      { at: 0, section: square },
      { at: 1, section: bowTie },
    ];
    expectNoOp(execute(empty, 'sweep_profile', { path, stations }), empty, 'stations[1]');
  });
  it('loft_sections refuses an inline bow-tie and a bow-tie sketch, keeps valid ones', () => {
    const sections = (second: unknown): unknown => [
      { center: [0, 0, 0], section: square },
      { center: [0, 0, 10], section: second },
    ];
    expectNoOp(execute(empty, 'loft_sections', { sections: sections(bowTie) }), empty, 'sections[1]');
    expect(execute(empty, 'loft_sections', { sections: sections(concave) }).affected).toHaveLength(1);
    const drawn = execute(empty, 'draw_polyline', { points: bowTie, closed: true });
    const ok = execute(drawn.document, 'draw_polyline', { points: square, closed: true });
    const ids = [ok.affected[0] as string, drawn.affected[0] as string];
    expectNoOp(execute(ok.document, 'loft_sections', { sectionIds: ids }), ok.document, 'PROFILE_SELF_INTERSECTING');
  });
});

describe('PROFILE_*: region loops (outer + holes)', () => {
  const plate = { id: 'plate', kind: 'rectangle', width: 100, height: 60 };
  const hole = { id: 'hole', kind: 'circle', center: [50, 30], radius: 10 };
  const regionDoc = (): { doc: CadDocument; id: string } => {
    const doc = execute(docWith(plate, hole), 'hatch_region', { ids: ['plate', 'hole'] }).document;
    return { doc, id: doc.order[2] as string };
  };
  const withLoops = (loops: unknown): { doc: CadDocument; id: string } => {
    const { doc, id } = regionDoc();
    const region = { ...(doc.entities[id] as RegionEntity), loops } as RegionEntity;
    return { doc: { ...doc, entities: { ...doc.entities, [id]: region } }, id };
  };
  it('a hole crossing the outer loop is PROFILE_LOOPS_CROSS (even without a kernel)', () => {
    const { doc, id } = withLoops([xy(0, 0, 100, 0, 100, 60, 0, 60), xy(90, 20, 110, 20, 110, 40, 90, 40)]);
    const result = execute(doc, 'extrude_profile', { id, depth: 5 });
    expectNoOp(result, doc, 'PROFILE_LOOPS_CROSS');
    expect(result.error?.ids).toEqual([id]);
  });
  it('two crossing holes and a self-intersecting outer loop are refused', () => {
    const crossing = withLoops([xy(0, 0, 100, 0, 100, 60, 0, 60), xy(10, 10, 30, 10, 30, 30, 10, 30), xy(20, 20, 40, 20, 40, 40, 20, 40)]);
    expectNoOp(execute(crossing.doc, 'extrude_profile', { id: crossing.id, depth: 5 }), crossing.doc, 'PROFILE_LOOPS_CROSS');
    const tangled = withLoops([xy(0, 0, 100, 60, 100, 0, 0, 60)]);
    const result = execute(tangled.doc, 'extrude_profile', { id: tangled.id, depth: 5 });
    expectNoOp(result, tangled.doc, 'PROFILE_SELF_INTERSECTING');
  });
  it('valid holes still reach the kernel check, a 10000-point region loop is checked', () => {
    const { doc, id } = regionDoc();
    expectNoOp(execute(doc, 'extrude_profile', { id, depth: 5 }), doc, 'REGION_NEEDS_KERNEL');
    const big = withLoops([ngon(MAX_PROFILE_POINTS)]);
    expect(execute(big.doc, 'extrude_profile', { id: big.id, depth: 5 }).affected).toHaveLength(1);
  });
});
