/**
 * S3P-M7: the native hidden-line tracer (`llull-compute hlr`, crate `llull-hlr`) against the TypeScript trace of the drawings plugin. The same commands run twice, once with
 * `ctx.hiddenLines` and once without; the sheets must be byte-identical (both snap to 1/1000 mm), so the svg hash does not depend on the path that drew it, and the content hash
 * never did (it reads the document, not the lines). Native runs need llull-compute (cargo build --release -p llull-compute in solver/) and are skipped with a logged reason otherwise;
 * the transport and fallback tests always run.
 */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { HiddenLinePort } from '@core/geometry/drawingTracePort';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../../tests/helpers/commandAssertions';
import { scene } from '../../tests/unit/systems/drawings/fixtures';
import { vesselRack } from '../../tests/unit/systems/drawings/vesselRack';
import { requireTool } from '../../tests/requireTool';
import { createHiddenLinePort, hiddenLineJobFiles, parseHiddenLineCounts } from '../src/native/hiddenLinePort';
import { nativeBinaryPath } from '../src/native/nativeBinary';

const BINARY = nativeBinaryPath('llull-compute');
if (BINARY === null)
  console.warn('hiddenLinesNative: llull-compute not built (cargo build --release -p llull-compute in solver/): native runs skipped');
const native = it.skipIf(requireTool('native:llull-compute', BINARY !== null));
const port: HiddenLinePort | null = BINARY === null ? null : createHiddenLinePort(BINARY);

const ctxOf = (hiddenLines: HiddenLinePort | null): ExecutionContext => ({ ...defaultContext(), hiddenLines });

interface Sheet {
  svg: string;
  dxf: string;
  svgHash: string;
  contentHash: string;
}

/** Creates the drawing of `volume` and exports it, with the given tracer. */
function sheet(doc: CadDocument, volume: string, views: unknown[], hiddenLines: HiddenLinePort | null): Sheet {
  const made = execute(doc, 'create_volume_drawings', { volume, viewStyle: 's', views, paper: 'A1' }, ctxOf(hiddenLines));
  if (made.rejected) throw new Error(made.summary);
  const id = made.affected[0] as string;
  const out = execute(made.document, 'export_volume_drawing', { drawingId: id, formats: ['svg', 'dxf'] }, ctxOf(hiddenLines)).data as {
    files: Array<{ content: string }>;
  };
  const record = made.document.systems?.drawings?.drawings[id];
  return {
    svg: out.files[0]?.content as string,
    dxf: out.files[1]?.content as string,
    svgHash: record?.svgHash as string,
    contentHash: record?.contentHash as string,
  };
}

const styled = (doc: CadDocument, graphic: Record<string, unknown>): CadDocument =>
  apply(doc, 'define_view_style', {
    id: 's',
    rules: [
      { filter: { kinds: ['equipment'] }, graphic, label: '{tag}' },
      { filter: { kinds: ['pipe_run'] }, graphic: { doubleLineFromDn: 100 } },
      { filter: { kinds: ['member', 'beam', 'column', 'support'] }, graphic: { outline: true, colour: 'grey' } },
    ],
  });

function pumpScene(): CadDocument {
  let doc = apply(createEmptyDocument(), 'add_equipment', {
    name: 'Pump',
    mark: 'P-1',
    location: [0, 0],
    size: [1200, 600, 800],
    weight: 650,
  });
  doc = apply(doc, 'add_nozzle', {
    equipment: 'P-1',
    mark: 'N1',
    dn: 100,
    rating: 'CL150',
    facing: 'RF',
    location: { on: 'free', position: [1100, 0, 400], direction: [1, 0, 0] },
    projection: 500,
  });
  doc = apply(doc, 'add_equipment', { name: 'Wall', mark: 'W-1', location: [0, -800], size: [3000, 200, 3000], weight: 1 });
  doc = apply(doc, 'add_equipment', {
    name: 'Drum',
    mark: 'V-1',
    location: [-3000, 0],
    size: [1600, 1600, 4000],
    weight: 1,
    shape: 'vertical_vessel',
  });
  return apply(doc, 'define_space', { name: 'V', kind: 'drawing_volume', box: { min: [-5000, -2000, 0], max: [3000, 2000, 2000] } });
}

/** The pump scene at site coordinates (12 km east, 3 km north): beyond the 32-bit range of a 1/1000 mm grid. */
function siteScene(): CadDocument {
  const base = pumpScene();
  const moved = apply(base, 'move_building_element', {
    elementIds: Object.keys(base.building?.elements ?? {}).filter((id) => id.startsWith('equipment')),
    delta: [12_000_000, 3_000_000],
  });
  return apply(moved, 'define_space', {
    name: 'SITE',
    kind: 'drawing_volume',
    box: { min: [12_000_000 - 5000, 3_000_000 - 2000, 0], max: [12_000_000 + 3000, 3_000_000 + 2000, 2000] },
  });
}

const SCENES: Array<[string, () => CadDocument, string, unknown[]]> = [
  ['plan with cut drum, pump and nozzle', pumpScene, 'V', ['plan']],
  ['south elevation, hidden lines shown', pumpScene, 'V', [{ view: 'elevation', direction: 'south' }]],
  ['west elevation, nozzle behind the shell', pumpScene, 'V', [{ view: 'elevation', direction: 'west' }]],
  [
    'section through the drum and a detail',
    pumpScene,
    'V',
    [
      { view: 'section', direction: 'east', cutAt: -3000 },
      { view: 'detail', window: { min: [-4000, -1000], max: [1000, 1000] } },
    ],
  ],
  ['site coordinates (12 km, 3 km), plan and elevation', siteScene, 'SITE', ['plan', { view: 'elevation', direction: 'south' }]],
  ['equipment of the scene, plan and elevation', scene, 'AREA-A', ['plan', { view: 'elevation', direction: 'north' }]],
  ['vessels and a piped rack', () => vesselRack(1), 'ALL', ['plan', { view: 'elevation', direction: 'south' }]],
];

describe('the native tracer and the TypeScript trace draw the same sheet', () => {
  for (const [name, build, volume, views] of SCENES)
    native(
      name,
      () => {
        const doc = styled(build(), { outline: true, showHidden: true });
        const ts = sheet(doc, volume, views, null);
        const rust = sheet(doc, volume, views, port);
        expect(rust.contentHash).toBe(ts.contentHash);
        expect(rust.svg).toBe(ts.svg);
        expect(rust.dxf).toBe(ts.dxf);
        expect(rust.svgHash).toBe(ts.svgHash);
      },
      120_000,
    );

  native('hidden lines dropped (the default) agree too', () => {
    const doc = styled(pumpScene(), { outline: true });
    expect(sheet(doc, 'V', [{ view: 'elevation', direction: 'west' }], port).svg).toBe(
      sheet(doc, 'V', [{ view: 'elevation', direction: 'west' }], null).svg,
    );
  });
});

describe('the transport', () => {
  it('writes the job folder: the view, one header per body and the positions of every body one after the other', () => {
    const files = hiddenLineJobFiles(
      { viewer: [0, 0, 1], uAxis: 0, uSign: 1, vAxis: 1, depthAxis: 2, rect: [0, 0, 10, 10], low: -1, high: 5, viewerPlane: 5 },
      [
        { positions: new Float64Array(9), wantHidden: true },
        { positions: new Float64Array(18), wantHidden: false },
      ],
    );
    expect(JSON.parse(files['job.json'] as string)).toMatchObject({
      version: 1,
      bodies: [
        { triangles: 1, wantHidden: true },
        { triangles: 2, wantHidden: false },
      ],
    });
    expect((files['positions.f64'] as Buffer).length).toBe(27 * 8);
  });

  it('checks result.json field by field', () => {
    expect(
      parseHiddenLineCounts(
        '{"algorithm":"llull-hlr/2 weld-i64 grid-occluders snap-1000","bodies":[{"visible":8,"hidden":0,"produced":2}]}',
      ),
    ).toEqual([{ visible: 8, hidden: 0, produced: 2 }]);
    expect(() =>
      parseHiddenLineCounts(
        '{"algorithm":"llull-hlr/2 weld-i64 grid-occluders snap-1000","bodies":[{"visible":-1,"hidden":0,"produced":2}]}',
      ),
    ).toThrow('not a count');
    expect(() => parseHiddenLineCounts('{"algorithm":"llull-hlr/2 weld-i64 grid-occluders snap-1000"}')).toThrow('no bodies');
  });

  it('a port that fails leaves the drawing to the TypeScript trace (same sheet)', () => {
    const failing: HiddenLinePort = { trace: () => ({ ok: false, code: 'NATIVE_PROTOCOL', message: 'boom' }) };
    const doc = styled(pumpScene(), { outline: true });
    expect(sheet(doc, 'V', ['plan'], failing).svg).toBe(sheet(doc, 'V', ['plan'], null).svg);
  });

  it('an answer of another algorithm version, an odd length or a non-finite value is refused (the sheet falls back to TypeScript)', () => {
    expect(() => parseHiddenLineCounts('{"algorithm":"llull-hlr/1","bodies":[]}')).toThrow('expected');
    const wrong: HiddenLinePort = {
      trace: (_v, bodies) => ({
        ok: true,
        bodies: bodies.map(() => ({ visible: Float64Array.of(1, 2, 3), hidden: new Float64Array(0), produced: 1 })),
      }),
    };
    const nan: HiddenLinePort = {
      trace: (_v, bodies) => ({
        ok: true,
        bodies: bodies.map(() => ({ visible: Float64Array.of(1, 2, 3, Number.NaN), hidden: new Float64Array(0), produced: 1 })),
      }),
    };
    const doc = styled(pumpScene(), { outline: true });
    const reference = sheet(doc, 'V', ['plan'], null).svg;
    expect(sheet(doc, 'V', ['plan'], wrong).svg).toBe(reference);
    expect(sheet(doc, 'V', ['plan'], nan).svg).toBe(reference);
  });

  it('a missing binary is a failure, not a throw', () => {
    const missing = createHiddenLinePort('/nonexistent/llull-compute');
    const outcome = missing.trace(
      { viewer: [0, 0, 1], uAxis: 0, uSign: 1, vAxis: 1, depthAxis: 2, rect: [0, 0, 1, 1], low: 0, high: 1, viewerPlane: 1 },
      [],
    );
    expect(outcome.ok).toBe(false);
  });
});
