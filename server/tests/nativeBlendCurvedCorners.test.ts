/**
 * BLD 13.22 on the native OCCT kernel: a setback corner where a rounded edge is curved and a face is curved (a cylinder). The analytic builder takes straight edges between planar faces only; here
 * OCCT's rolling-ball blend is cut inside a ball around the vertex and the hole filled. Skipped when the llull-kernel binary is not built.
 */

import { afterAll, beforeAll, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setGeometryKernel } from '@core/geometry/kernel';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { createNativeTestKernel, describeNative } from './kernelTestSupport';
import type { IsolatedKernel } from '../src/kernel/isolatedKernel';

interface Face {
  readonly name?: string;
  readonly surface: string;
  readonly axis?: { readonly span?: readonly [number, number] };
}
interface Row {
  readonly kind: string;
  readonly profile: string;
  readonly contacts: ReadonlyArray<{ readonly g0Gap: number; readonly g1AngleRad: number; readonly g1EndAngleRad: number }>;
}

describeNative('BLD 13.22: setback corners on curved edges and faces (native OCCT kernel)', () => {
  let kernel: IsolatedKernel;
  beforeAll(() => {
    kernel = createNativeTestKernel();
    setGeometryKernel(kernel);
  }, 120_000);
  afterAll(() => {
    setGeometryKernel(null);
    kernel.dispose();
  });

  const faces = (doc: CadDocument, id: string): Face[] => (execute(doc, 'inspect_topology', { id }).data as { faces: Face[] }).faces;
  const volume = (doc: CadDocument, id: string): number =>
    (execute(doc, 'mass_properties', { entityId: id }).data as { volume: number }).volume;

  // A 10 x 10 x 5 block cut by a cylinder of radius 12 about the z axis: its corner (10, y, 5) has a straight top edge, a straight edge between the cylinder and the side plane, and the circular top edge.
  const dshape = (): { doc: CadDocument; id: string; vertex: [number, number, number]; edges: Array<[number, number, number]> } => {
    const box = execute(createEmptyDocument(), 'add_box', { size: [10, 10, 5], position: [5, 5, 2.5] });
    const cylinder = execute(box.document, 'add_cylinder', { radius: 12, height: 5, position: [0, 0, 2.5] });
    const cut = execute(cylinder.document, 'boolean', { op: 'intersect', a: box.affected[0], b: cylinder.affected[0], engine: 'kernel' });
    const y = Math.sqrt(144 - 100);
    return {
      doc: cut.document,
      id: cut.affected[0] as string,
      vertex: [10, y, 5],
      edges: [
        [8.485, 8.485, 5],
        [10, 3, 5],
        [10, y, 2.5],
      ],
    };
  };

  it('a vertex of a circular edge and two straight edges, one of them against a cylinder, takes a setback corner: a star of exact sub-patches, valid, tangent, at the default g0, close to the rolling-ball blend', () => {
    const { doc, id, vertex, edges } = dshape();
    const plain = execute(doc, 'fillet_edge', { id, edgesNear: edges, radius: 0.5 });
    expect(plain.error).toBeUndefined();
    const done = execute(doc, 'fillet_edge', {
      id,
      edgesNear: edges,
      radius: 0.5,
      corners: [{ near: vertex, type: 'setback', setback: 1.2 }],
    });
    expect(done.error, done.summary).toBeUndefined();
    const result = done.affected[0] as string;
    const list = faces(done.document, result);
    expect(list).toHaveLength(16); // the block, the cylinder, 3 blends and a star of 6
    const names = list.map((face) => face.name ?? '').filter((name) => name.startsWith('blend(v:'));
    expect(names).toHaveLength(6);
    expect(names.every((name) => /#[1-6]$/.test(name))).toBe(true);
    const checked = execute(done.document, 'check_blends', { ids: [result] }).data as { status: string; blends: Row[] };
    expect(checked.status).not.toBe('fail');
    const patches = checked.blends.filter((blend) => blend.kind === 'corner');
    expect(patches).toHaveLength(6);
    expect(patches.every((row) => row.profile === 'star')).toBe(true);
    const diagonal = Math.hypot(10, 10, 5);
    for (const contact of patches.flatMap((row) => row.contacts)) {
      expect(contact.g1AngleRad).toBeLessThan(0.0095);
      expect(contact.g0Gap).toBeLessThan(1e-6 * diagonal); // the default g0, not the 5x of the plate
    }
    const rolling = volume(plain.document, plain.affected[0] as string);
    expect(Math.abs(volume(done.document, result) - rolling) / rolling).toBeLessThan(1e-3);
  });

  it('a radius that is linear along the edges (size to sizeEnd) works on the curved edges and faces too: a star, valid, close to the plain evolving fillet', () => {
    const { doc, id, vertex, edges } = dshape();
    const laws = edges.map((near) => ({ near, size: 0.5, sizeEnd: 0.7, interpolation: 'linear' as const }));
    const plain = execute(doc, 'fillet_edge', { id, edges: laws });
    expect(plain.error, plain.summary).toBeUndefined();
    const done = execute(doc, 'fillet_edge', { id, edges: laws, corners: [{ near: vertex, type: 'setback', setback: 1.5 }] });
    expect(done.error, done.summary).toBeUndefined();
    const result = done.affected[0] as string;
    const names = faces(done.document, result)
      .map((face) => face.name ?? '')
      .filter((name) => name.startsWith('blend(v:'));
    expect(names.length).toBeGreaterThanOrEqual(3);
    expect(names.every((name) => /#\d+$/.test(name))).toBe(true);
    // check_blends reads the realised radius of OCCT's evolving fillet against the law along the curved edge (the law is linear in the parameter): the plain fillet fails that check by itself, the corner must
    // add no failure of its own
    type Found = { findings: Array<{ code: string; severity: string }> };
    const failures = (document: CadDocument, entity: string): string[] =>
      (execute(document, 'check_blends', { ids: [entity] }).data as Found).findings
        .filter((finding) => finding.severity === 'fail')
        .map((finding) => finding.code);
    const own = failures(plain.document, plain.affected[0] as string);
    expect(failures(done.document, result).filter((code) => !own.includes(code))).toEqual([]);
    const rolling = volume(plain.document, plain.affected[0] as string);
    expect(Math.abs(volume(done.document, result) - rolling) / rolling).toBeLessThan(2e-3);
  });

  it('different setbacks at the vertex (setbacks overrides) cut each edge by a plane at its own distance along it (13.22.6): built within the limits (13.22.6)', () => {
    const { doc, id, vertex, edges } = dshape();
    const plain = execute(doc, 'fillet_edge', { id, edgesNear: edges, radius: 0.5 });
    const withSetback = (distance: number): ReturnType<typeof execute> =>
      execute(doc, 'fillet_edge', {
        id,
        edgesNear: edges,
        radius: 0.5,
        corners: [{ near: vertex, type: 'setback', setback: 1.2, setbacks: [{ near: edges[1] as [number, number, number], distance }] }],
      });
    const done = withSetback(1.3);
    expect(done.error, done.summary).toBeUndefined();
    const result = done.affected[0] as string;
    expect(faces(done.document, result).some((face) => face.name?.startsWith('blend(v:'))).toBe(true);
    const checked = execute(done.document, 'check_blends', { ids: [result] }).data as { status: string };
    expect(checked.status).not.toBe('fail');
    const rolling = volume(plain.document, plain.affected[0] as string);
    // 13.41: the star is rebuilt with shorter tangents so that it stays inside the part: the volume is 0.00269 / 0.00309 / 0.00349 of the rolling ball at the setbacks 1.3 / 1.4 / 1.6, pinned at 1.2x
    expect(Math.abs(volume(done.document, result) - rolling) / rolling).toBeLessThan(3.3e-3);
    // the setback is a distance ALONG the edge: the blend of the straight top edge (length sqrt(44) = 6.633) ends 1.3 from the vertex, so its cylinder spans 6.633 - 1.3 (a ball would cut it at
    // sqrt(1.3^2 - 0.5^2) = 1.2, or at the largest setback)
    const spans = faces(done.document, result)
      .filter((face) => face.surface === 'cylinder')
      .map((face) => (face.axis?.span?.[1] ?? 0) - (face.axis?.span?.[0] ?? 0));
    expect(spans.some((span) => Math.abs(span - (Math.sqrt(44) - 1.3)) < 1e-4)).toBe(true);
    // 1.4 and 1.6 along the same edge: build too (C1 knots at 48 or 64 poles, 13.22.6; before, the star was refused at 0.00965 rad and the plate missed the blend ends)
    for (const [longer, window] of [
      [withSetback(1.4), 3.7e-3],
      [withSetback(1.6), 4.2e-3],
    ] as const) {
      expect(longer.error, longer.summary).toBeUndefined();
      expect(Math.abs(volume(longer.document, longer.affected[0] as string) - rolling) / rolling).toBeLessThan(window);
      expect(execute(longer.document, 'check_blends', { ids: [longer.affected[0] as string] }).data).toMatchObject({
        status: expect.not.stringMatching(/^fail$/),
      });
    }
  }, 120_000);

  it('check_blends reads the overshoot of a rebuilt trim star from the corner notes: a BLD_CHECK_CORNER_OVERSHOOT warning naming the value (13.41)', () => {
    const { doc, id, vertex, edges } = dshape();
    const done = execute(doc, 'fillet_edge', {
      id,
      edgesNear: edges,
      radius: 0.5,
      corners: [{ near: vertex, type: 'setback', setback: 1.2, setbacks: [{ near: edges[1] as [number, number, number], distance: 1.3 }] }],
    });
    expect(done.error, done.summary).toBeUndefined();
    const checked = execute(done.document, 'check_blends', { ids: [done.affected[0] as string] }).data as {
      findings: Array<{ code: string; severity: string; value?: number }>;
    };
    const found = checked.findings.filter((finding) => finding.code === 'BLD_CHECK_CORNER_OVERSHOOT');
    expect(found).toHaveLength(1);
    expect(found[0]?.severity).toBe('warn');
    expect(found[0]?.value).toBeGreaterThan(5e-3);
    expect(found[0]?.value).toBeLessThanOrEqual(0.015);
  });

  it('check_blends warns BLD_CHECK_CORNER_SHAPE for the star of a long thin hole (setbacks 1.2 / 1.2 / 1.3) and not for the star of the uniform setback; data.corners[].shape carries the reading (13.41)', () => {
    const { doc, id, vertex, edges } = dshape();
    type Finding = { code: string; severity: string; value?: number };
    type Shaped = { corners?: Array<{ shape?: { maxCurvature: number; maxNormalTurn: number; curvatureRatio: number } }> };
    const build = (setbacks: unknown[]): ReturnType<typeof execute> =>
      execute(doc, 'fillet_edge', {
        id,
        edgesNear: edges,
        radius: 0.5,
        corners: [{ near: vertex, type: 'setback', setback: 1.2, setbacks }],
      });
    const shapeFindings = (done: ReturnType<typeof execute>): Finding[] =>
      (execute(done.document, 'check_blends', { ids: [done.affected[0] as string] }).data as { findings: Finding[] }).findings.filter(
        (finding) => finding.code === 'BLD_CHECK_CORNER_SHAPE',
      );
    const thin = build([{ near: edges[1] as [number, number, number], distance: 1.3 }]);
    expect(thin.error, thin.summary).toBeUndefined();
    const warned = shapeFindings(thin);
    expect(warned).toHaveLength(1);
    expect(warned[0]?.severity).toBe('warn');
    expect(warned[0]?.value).toBeGreaterThan(30);
    const shape = (thin.data as Shaped).corners?.[0]?.shape;
    expect(shape?.curvatureRatio).toBeCloseTo(warned[0]?.value ?? 0, 3);
    expect(shape?.maxNormalTurn).toBeGreaterThan(0.5);
    const uniform = build([]);
    expect(uniform.error, uniform.summary).toBeUndefined();
    expect(shapeFindings(uniform)).toEqual([]);
    expect((uniform.data as Shaped).corners?.[0]?.shape?.curvatureRatio).toBeLessThan(10);
  });

  it('a star that stays outside the part after every rebuild is refused by name and leaves the document unchanged (r 11 block, 13.41)', () => {
    const box = execute(createEmptyDocument(), 'add_box', { size: [10, 10, 5], position: [5, 5, 2.5] });
    const cylinder = execute(box.document, 'add_cylinder', { radius: 11, height: 5, position: [0, 0, 2.5] });
    const cut = execute(cylinder.document, 'boolean', { op: 'intersect', a: box.affected[0], b: cylinder.affected[0], engine: 'kernel' });
    const y = Math.sqrt(121 - 100);
    const edges: Array<[number, number, number]> = [
      [7.778, 7.778, 5],
      [10, 3, 5],
      [10, y, 2.5],
    ];
    const done = execute(cut.document, 'fillet_edge', {
      id: cut.affected[0] as string,
      edgesNear: edges,
      radius: 0.5,
      corners: [
        { near: [10, y, 5], type: 'setback', setback: 1.2, setbacks: [{ near: edges[1] as [number, number, number], distance: 1.3 }] },
      ],
    });
    expect(done.affected).toEqual([]);
    expect(done.document).toBe(cut.document);
    expect(done.summary).toContain('BLD_CORNER_FAILED');
    expect(done.summary).toContain('outside the part, above');
  });

  // Downstream of the star: shell_solid (an inward offset) of the 1.2 / 1.2 / 1.6 block, open at the bottom, is a valid hollow solid in about 0.8 s. The SEALED cavity is refused by name before the offset
  // (the next test): the offset of its star faces (54 poles) takes 160 s and returns the solid without a cavity (13.33.6); the plain rounded block takes 0.1 s (13.22.6).
  it('the cylinder block with setbacks 1.2 / 1.2 / 1.6 can be shelled open at the bottom: a valid hollow solid with the faces of the star', () => {
    const { doc, id, vertex, edges } = dshape();
    const rounded = execute(doc, 'fillet_edge', {
      id,
      edgesNear: edges,
      radius: 0.5,
      corners: [{ near: vertex, type: 'setback', setback: 1.2, setbacks: [{ near: edges[1] as [number, number, number], distance: 1.6 }] }],
    });
    expect(rounded.error, rounded.summary).toBeUndefined();
    const solid = rounded.affected[0] as string;
    const full = volume(rounded.document, solid);
    const hollow = execute(rounded.document, 'shell_solid', { id: solid, thickness: 0.2, openFacesNear: [[5, 5, 0]] });
    expect(hollow.error, hollow.summary).toBeUndefined();
    expect(hollow.affected).toHaveLength(1);
    const result = hollow.affected[0] as string;
    expect(volume(hollow.document, result)).toBeGreaterThan(0);
    expect(volume(hollow.document, result)).toBeLessThan(full);
    expect(faces(hollow.document, result).length).toBeGreaterThan(25);
  });

  it('the same block shelled SEALED is refused by name before the offset: its star faces have 54 poles (13.33.6), the document is unchanged', () => {
    const { doc, id, vertex, edges } = dshape();
    const rounded = execute(doc, 'fillet_edge', {
      id,
      edgesNear: edges,
      radius: 0.5,
      corners: [{ near: vertex, type: 'setback', setback: 1.2, setbacks: [{ near: edges[1] as [number, number, number], distance: 1.6 }] }],
    });
    const solid = rounded.affected[0] as string;
    const started = Date.now();
    const sealed = execute(rounded.document, 'shell_solid', { id: solid, thickness: 0.2 });
    expect(Date.now() - started).toBeLessThan(60_000); // the offset takes 160 s
    expect(sealed.document).toBe(rounded.document);
    expect(sealed.affected).toEqual([]);
    expect(sealed.summary).toContain('shell_solid: [SHL_STAR_FACES]');
    expect(sealed.summary).toContain('openFacesNear');
    // the kernel caches the refusal TEXT with the refused recipe: the same command again gets the same named reason, word for word
    const reason = kernel.lastRefusal?.();
    expect(reason).toContain('[SHL_STAR_FACES]');
    const again = execute(rounded.document, 'shell_solid', { id: solid, thickness: 0.2 });
    expect(again.document).toBe(rounded.document);
    expect(again.summary).toBe(sealed.summary);
    expect(kernel.lastRefusal?.()).toBe(reason);
    // a plain rounded block of the same shape (no setback corner, no star) is not refused for its faces
    const plain = execute(doc, 'fillet_edge', { id, edgesNear: edges, radius: 0.5 });
    const hollow = execute(plain.document, 'shell_solid', { id: plain.affected[0] as string, thickness: 0.2 });
    expect(hollow.summary).not.toContain('SHL_STAR_FACES');
  });

  it('an edge of the vertex marked rollingBall has no setback of its own: the kernel rounds it and the same ball cuts it (13.22)', () => {
    const { doc, id, vertex, edges } = dshape();
    const plain = execute(doc, 'fillet_edge', { id, edgesNear: edges, radius: 0.5 });
    const done = execute(doc, 'fillet_edge', {
      id,
      edgesNear: edges,
      radius: 0.5,
      corners: [
        { near: vertex, type: 'setback', setback: 1.2, setbacks: [{ near: edges[1] as [number, number, number], rollingBall: true }] },
      ],
    });
    expect(done.error, done.summary).toBeUndefined();
    const result = done.affected[0] as string;
    expect(faces(done.document, result).filter((face) => face.name?.startsWith('blend(v:'))).toHaveLength(6);
    const rolling = volume(plain.document, plain.affected[0] as string);
    expect(Math.abs(volume(done.document, result) - rolling) / rolling).toBeLessThan(1e-3);
    const checked = execute(done.document, 'check_blends', { ids: [result] }).data as { status: string };
    expect(checked.status).not.toBe('fail');
    const both = execute(doc, 'fillet_edge', {
      id,
      edgesNear: edges,
      radius: 0.5,
      corners: [
        {
          near: vertex,
          type: 'setback',
          setback: 1.2,
          setbacks: [{ near: edges[1] as [number, number, number], rollingBall: true, distance: 1 }],
        },
      ],
    });
    expect(both.affected).toHaveLength(0);
    expect(both.summary).toContain('both distance and rollingBall');
  });

  it('refuses by name two edges left sharp at the setback vertex, a ball that does not hold the rolling-ball corner, and a step that mixes the two builders', () => {
    const { doc, id, vertex, edges } = dshape();
    const left = execute(doc, 'fillet_edge', {
      id,
      edgesNear: edges.slice(0, 1),
      radius: 0.5,
      corners: [{ near: vertex, type: 'setback', setback: 1.2 }],
    });
    expect(left.error?.code).toBe('BLD_CORNER_UNSUPPORTED');
    expect(left.summary).toContain('at most one edge');
    const short = execute(doc, 'fillet_edge', {
      id,
      edgesNear: edges,
      radius: 0.5,
      corners: [{ near: vertex, type: 'setback', setback: 0.5 }],
    });
    expect(short.error?.code).toBe('BLD_SETBACK_TOO_SHORT');
    // the vertex (0, 0, 5) of the block is a plain cube corner: the analytic builder (along the edge); the other vertex is on a curved edge (a ball): one step cannot do both
    const mixed = execute(doc, 'fillet_edge', {
      id,
      edgesNear: [...edges, [3, 0, 5], [0, 3, 5], [0, 0, 2.5]],
      radius: 0.5,
      corners: [
        { near: vertex, type: 'setback', setback: 1.2 },
        { near: [0, 0, 5], type: 'setback', setback: 1.2 },
      ],
    });
    expect(mixed.error?.code).toBe('BLD_CORNER_UNSUPPORTED');
    expect(mixed.summary).toContain('mix');
  });
});
