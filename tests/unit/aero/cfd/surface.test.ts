/** 12 CFD M3b flow surface: the `LLSG` join (`buildSurfaceFile`), its decoder, the SVG layer and render_view overlay `cfd` with `surfaceFile`, every refusal by name. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { FlowFileOwner, FlowFilePort } from '@core/model/flowFiles';
import type { OverlayLayer, OverlayView } from '@core/model/renderOverlay';
import { cfdOverlay } from '@aero/cfd/overlay';
import { caseFrame } from '@aero/cfd/frame';
import { parseSurfaceFile } from '@aero/cfd/resultFiles';
import { buildSurfaceFile } from '@aero/cfd/surfaceFile';
import { surfaceLayer } from '@aero/cfd/surfaceLayer';
import { sha256Hex } from '@lib/sha256';
import { stlAndFieldBytes, surfaceBytes } from '../../../helpers/cfdFiles';
import { expectPure } from '../../../helpers/expectNoOp';
import { recordedSphere } from './resultFixtures';

/** Two triangles in the z = 0 plane: the first counter-clockwise from +z (faces the top view), the second clockwise (faces away). */
const UP = [0, 0, 0, 0.3, 0, 0, 0, 0.3, 0];
const DOWN = [-0.4, 0, 0, -0.4, 0.3, 0, -0.1, 0, 0];
const TWO = surfaceBytes(
  [UP, DOWN],
  [
    { name: 'cp', values: [-1, 1] },
    { name: 'p', values: [10, 20] },
  ],
);
const SHA = sha256Hex(TWO);
const { doc, hash: RESULT, ctx } = recordedSphere();
const owned = (kind: FlowFileOwner['kind'], resultsHash = RESULT): FlowFileOwner[] => [{ resultsHash, kind }];
const portOf = (bytes: Uint8Array, owners: FlowFileOwner[] = owned('surface')): FlowFilePort => ({
  get: (sha) => (sha === sha256Hex(bytes) ? { ok: true, bytes, owners } : { ok: false, reason: 'missing' }),
});

describe('buildSurfaceFile / parseSurfaceFile', () => {
  const frame = caseFrame([0, 1, 0], [0, 0, 1]);
  it('moves the case-frame triangles to world metres and keeps the fields in the solver order', () => {
    const { stl, fields } = stlAndFieldBytes([[1, 0, 0, 0, 1, 0, 0, 0, 1]], [{ name: 'cp', values: [0.5] }]);
    const built = buildSurfaceFile(stl, frame, fields);
    expect(typeof built).not.toBe('string');
    const parsed = parseSurfaceFile(built as Uint8Array);
    expect(parsed).toMatchObject({ triangles: 1 });
    const file = parsed as Exclude<typeof parsed, string>;
    // case x = world y, case y = world -x (frame y = z × x), case z = world z
    expect([...file.positions].map((v) => Math.round(v * 1000) / 1000)).toEqual([0, 1, 0, -1, 0, 0, 0, 0, 1]);
    expect(file.fields[0]).toMatchObject({ name: 'cp', range: { min: 0.5, max: 0.5 } });
  });

  it('refuses inputs that disagree, by message', () => {
    const { stl, fields } = stlAndFieldBytes([UP], [{ name: 'cp', values: [1] }]);
    expect(buildSurfaceFile(stl.subarray(0, 40), frame, fields)).toContain('too short');
    expect(buildSurfaceFile(stl.subarray(0, 100), frame, fields)).toContain('not a usable binary STL');
    expect(buildSurfaceFile(stl, frame, new Uint8Array(20))).toContain('not an LLSF');
    const two = stlAndFieldBytes([UP, DOWN], [{ name: 'cp', values: [1, 2] }]);
    expect(buildSurfaceFile(stl, frame, two.fields)).toContain('does not match');
    expect(buildSurfaceFile(stl, frame, fields.subarray(0, fields.length - 2))).toContain('wrong length');
    const nan = stl.slice();
    new DataView(nan.buffer).setFloat32(84 + 12, NaN, true);
    expect(buildSurfaceFile(nan, frame, fields)).toContain('non-finite');
    const many = stl.slice();
    new DataView(many.buffer).setUint32(80, 0, true);
    expect(buildSurfaceFile(many, frame, fields)).toContain('not a usable binary STL');
  });

  it('decodes only a well-formed LLSG', () => {
    expect(parseSurfaceFile(new Uint8Array(4))).toContain('not an LLSG');
    expect(parseSurfaceFile(surfaceBytes([UP], []))).toMatchObject({ fields: [] });
    const v2 = TWO.slice();
    new DataView(v2.buffer).setUint32(4, 2, true);
    expect(parseSurfaceFile(v2)).toContain('Unsupported');
    expect(parseSurfaceFile(TWO.subarray(0, TWO.length - 1))).toContain('wrong length');
    expect(parseSurfaceFile(surfaceBytes([[...UP.slice(0, 8), NaN]], []))).toContain('non-finite');
    const empty = TWO.slice();
    new DataView(empty.buffer).setUint32(8, 0, true);
    expect(parseSurfaceFile(empty)).toContain('out of range');
    const unvalued = parseSurfaceFile(surfaceBytes([UP], [{ name: 'cp', values: [NaN] }])) as Exclude<
      ReturnType<typeof parseSurfaceFile>,
      string
    >;
    expect(unvalued.fields[0]?.range).toBeNull();
  });
});

describe('surfaceLayer', () => {
  const file = parseSurfaceFile(TWO) as Exclude<ReturnType<typeof parseSurfaceFile>, string>;
  const top = ([x, y]: readonly number[]): [number, number] => [(x ?? 0) * 10, -(y ?? 0) * 10];

  it('draws the triangle that faces the viewer and culls the one that faces away', () => {
    const layer = surfaceLayer(file, 'cp', ([x, y, z]) => top([x, y, z]), 1);
    expect(layer.triangles).toBe(1);
    expect(layer.range).toEqual({ min: -1, max: 1 });
    expect(layer.svg[0]).toContain('points="0,0 3,0 0,-3"');
    const below = surfaceLayer(file, 'cp', ([x, y]) => [(x ?? 0) * 10, (y ?? 0) * 10], 1);
    expect(below.svg[0]).toContain('points="-4,0 -4,3 -1,0"');
  });

  it('draws nothing for an unknown field, a field without values, a cut or a frame that hides the corners, and orders far to near', () => {
    expect(surfaceLayer(file, 'speed', top, 1)).toMatchObject({ triangles: 0, range: null });
    const none = parseSurfaceFile(surfaceBytes([UP], [{ name: 'cp', values: [NaN] }])) as Exclude<
      ReturnType<typeof parseSurfaceFile>,
      string
    >;
    expect(surfaceLayer(none, 'cp', top, 1).triangles).toBe(0);
    expect(surfaceLayer(file, 'cp', top, 1, { world: ([x]) => x > 0.5 }).triangles).toBe(0);
    expect(surfaceLayer(file, 'cp', top, 1, { screen: ([x]) => x >= 0 && x <= 2 }).triangles).toBe(0);
    const stacked = parseSurfaceFile(
      surfaceBytes(
        [
          [0, 0, 1, 1, 0, 1, 0, 1, 1],
          [0, 0, 0, 1, 0, 0, 0, 1, 0],
        ],
        [{ name: 'cp', values: [1, 0] }],
      ),
    ) as Exclude<ReturnType<typeof parseSurfaceFile>, string>;
    const drawn = surfaceLayer(stacked, 'cp', ([x, y]) => [(x ?? 0) * 10, -(y ?? 0) * 10], 1);
    // the upper triangle (z = 1, value 1) is nearer the viewer: it is drawn last
    expect(drawn.svg).toHaveLength(2);
    expect(drawn.svg[1]).toContain(' fill="#');
    expect(drawn.svg[0]).not.toBe(drawn.svg[1]);
  });

  it('thins a surface above the triangle cap by a fixed stride', () => {
    const count = 120_001;
    const big = surfaceBytes(
      Array.from({ length: count }, () => UP),
      [{ name: 'cp', values: Array.from({ length: count }, (_, k) => k) }],
    );
    const parsed = parseSurfaceFile(big) as Exclude<ReturnType<typeof parseSurfaceFile>, string>;
    expect(surfaceLayer(parsed, 'cp', top, 1)).toMatchObject({ triangles: 40_001, thinned: 80_000 });
    // triangles facing away or cut away do not count against the cap
    const mixed = surfaceBytes(
      [...Array.from({ length: 100_000 }, () => DOWN), ...Array.from({ length: 30_000 }, () => UP)],
      [{ name: 'cp', values: Array.from({ length: 130_000 }, (_, k) => k) }],
    );
    const parsedMixed = parseSurfaceFile(mixed) as Exclude<ReturnType<typeof parseSurfaceFile>, string>;
    expect(surfaceLayer(parsedMixed, 'cp', top, 1)).toMatchObject({ triangles: 30_000, thinned: 0 });
  });
});

interface Overlays {
  svg: string;
  overlays?: Record<string, { entities: string[]; lines: number; points: number; detail?: Record<string, unknown> }>;
}
const render = (options: Record<string, unknown>, port: FlowFilePort | null, document: CadDocument = doc): Overlays =>
  execute(document, 'render_view', { view: 'top', overlay: 'cfd', overlayOptions: { cfd: options } }, { ...ctx, flowFiles: port })
    .data as Overlays;
const note = (data: Overlays): string => String(data.overlays?.['cfd']?.detail?.['note']);

describe('render_view overlay cfd, surfaceFile', () => {
  it('colours the front-facing triangle by cp (default), with a legend, deterministically and purely', () => {
    const data = render({ caseId: 'c1', surfaceFile: SHA }, portOf(TWO));
    expect(data.svg).toContain('class="cfd-surface"');
    expect(data.svg.match(/<polygon /g)).toHaveLength(1);
    expect(data.svg).toContain('surface cp');
    expect(data.overlays?.['cfd']?.detail?.['surface']).toMatchObject({
      field: 'cp',
      triangles: 1,
      thinned: 0,
      range: { min: -1, max: 1 },
    });
    expect(render({ caseId: 'c1', surfaceFile: SHA }, portOf(TWO)).svg).toBe(data.svg);
    expectPure(doc, () => render({ caseId: 'c1', surfaceFile: SHA }, portOf(TWO)));
  });

  it('colours by p with its unit, composes with a slice legend row, and dims under review', () => {
    const data = render({ caseId: 'c1', surfaceFile: SHA, surfaceField: 'p' }, portOf(TWO));
    expect(data.svg).toContain('surface p (Pa)');
    const layer = (extra: Partial<OverlayView>): OverlayLayer =>
      cfdOverlay.draw(doc, {
        project: ([x, y]) => [x * 10, -y * 10],
        entities: [],
        ports: { flowFiles: portOf(TWO) },
        options: { caseId: 'c1', surfaceFile: SHA },
        ...extra,
      });
    expect(layer({ dim: true }).svg.join('')).toContain('opacity="0.3"');
    expect(layer({}).stats.points).toBe(1);
  });

  it('falls back from cp to p to speed, and refuses an absent asked field or a file with none, by code', () => {
    const only = surfaceBytes([UP], [{ name: 'speed', values: [3] }]);
    expect(render({ caseId: 'c1', surfaceFile: sha256Hex(only) }, portOf(only)).svg).toContain('surface speed (m/s)');
    const pOnly = surfaceBytes([UP], [{ name: 'p', values: [3] }]);
    expect(render({ caseId: 'c1', surfaceFile: sha256Hex(pOnly) }, portOf(pOnly)).svg).toContain('surface p (Pa)');
    expect(note(render({ caseId: 'c1', surfaceFile: sha256Hex(only), surfaceField: 'cp' }, portOf(only)))).toContain('CFD_PARAM_INVALID');
    const bare = surfaceBytes([UP], []);
    expect(note(render({ caseId: 'c1', surfaceFile: sha256Hex(bare) }, portOf(bare)))).toContain('no field');
  });

  it('refuses a missing, oversized, mislabelled, stale-result or undecodable file, a stale case and no port, by name', () => {
    expect(note(render({ caseId: 'c1', surfaceFile: 'b'.repeat(64) }, portOf(TWO)))).toContain('CFD_RESULT_MISSING');
    const large: FlowFilePort = { get: () => ({ ok: false, reason: 'too_large' }) };
    expect(note(render({ caseId: 'c1', surfaceFile: SHA }, large))).toContain('CFD_FILE_TOO_LARGE');
    expect(note(render({ caseId: 'c1', surfaceFile: SHA }, portOf(TWO, owned('slice'))))).toContain('CFD_PARAM_INVALID');
    expect(note(render({ caseId: 'c1', surfaceFile: SHA }, portOf(TWO, owned('surface', 'd'.repeat(64)))))).toContain('CFD_RESULT_STALE');
    const junk = new Uint8Array(40);
    expect(note(render({ caseId: 'c1', surfaceFile: sha256Hex(junk) }, portOf(junk)))).toContain('CFD_SOLVER_FAILED');
    expect(note(render({ caseId: 'c1', surfaceFile: SHA }, null))).toContain('no flow-file port');
    const changed = execute(doc, 'update_cfd_case', { caseId: 'c1', quality: 'draft' }, ctx).document;
    expect(note(render({ caseId: 'c1', surfaceFile: SHA }, portOf(TWO), changed))).toContain('CFD_RESULT_STALE');
  });
});
