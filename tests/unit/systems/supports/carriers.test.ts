/** Trapezes carrying modelled HVAC ducts and electrical trays (S3P-HSP-05): derived weights, geometry, refusals, readers. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { getElectrical } from '@aec/systems/electrical/model';
import { getHvac } from '@aec/systems/hvac/model';
import { getSupports } from '@aec/systems/supports/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { cs150Document } from '../../plant/piping/rteFixtures';
import { BEAM_UNDERSIDE, STRUT_CATALOG, straightLine } from './trapezeFixtures';

const SPEC = {
  id: 'GALV',
  shapes: ['rect', 'round'],
  roundSizesMm: [300],
  rectWidthsMm: [400, 600],
  rectDepthsMm: [300],
  gauges: [{ maxSizeMm: 1000, thicknessMm: 0.8 }],
  roughnessMm: 0.09,
  coverings: [{ id: 'INS50', kind: 'insulation', material: 'wool', thicknessMm: 50, source: 'project' }],
  fittings: [{ type: 'elbow', shape: 'any', radiusFactor: 1.5, lossCoefficient: 0.15, source: 'project data' }],
  status: 'approved',
};
const LADDER = {
  id: 'LADDER',
  widthsMm: [150, 300],
  loadingDepthMm: 100,
  horizontalBendRadiusMm: 300,
  verticalBendRadiusMm: 300,
  status: 'approved',
  types: ['ladder'],
};

interface Scene {
  doc: CadDocument;
  duct: string;
  tray: string;
}

/** A 400x300 duct at y 0 and a 300 ladder at y 400, both along +X at z 3000, an IPE300 above, the strut catalogue. */
function scene(ductExtra: Record<string, unknown> = {}, size: unknown = { widthMm: 400, depthMm: 300 }): Scene {
  let doc = apply(cs150Document(), 'import_hvac_spec', { spec: SPEC });
  doc = apply(doc, 'route_duct', {
    systemId: 'SA-1',
    specId: 'GALV',
    shape: 'rect',
    size,
    from: { point: [0, 0, 3000], direction: [1, 0, 0] },
    legs: [{ direction: '+X', length: 10000 }],
    ...ductExtra,
  });
  doc = apply(doc, 'import_containment_spec', { spec: LADDER });
  doc = apply(doc, 'route_containment', {
    specId: 'LADDER',
    type: 'ladder',
    widthMm: 300,
    segregation: 'lv_power',
    from: { point: [0, 400, 3000], direction: [1, 0, 0] },
    legs: [{ direction: '+X', length: 10000 }],
  });
  doc = apply(doc, 'import_support_catalog', { catalog: STRUT_CATALOG });
  doc = apply(doc, 'add_steel_member', {
    start: [5000, -1000, BEAM_UNDERSIDE + 150],
    end: [5000, 1500, BEAM_UNDERSIDE + 150],
    profile: 'IPE300',
  });
  return { doc, duct: getHvac(doc).runOrder[0] as string, tray: getElectrical(doc).runOrder[0] as string };
}

const place = (s: Scene, services: unknown[], extra: Record<string, unknown> = {}): CadDocument =>
  apply(s.doc, 'place_trapeze', { strut: 'P1000', spanMm: 900, firstOffsetMm: 200, services, ...extra });

interface Loads {
  trapezes: Array<{
    loadN: number | null;
    services: Array<{ kind: string; label: string; loadN: number | null; spanM: number; xMm: number; note?: string }>;
  }>;
}
const loadsOf = (doc: CadDocument, extra: Record<string, unknown> = {}): Loads =>
  data<Loads>(doc, 'support_loads', { source: 'weight', contents: 'water', ...extra });

describe('derived loads', () => {
  it('a duct weighs its sheet (perimeter x gauge x density x tributary length); the strut crosses it at its centre', () => {
    const s = scene();
    const doc = place(s, [{ kind: 'duct', runId: s.duct, alongMm: 5000 }]);
    const row = loadsOf(doc).trapezes[0]?.services[0];
    expect(row).toMatchObject({ kind: 'duct', label: 'duct 400x300', spanM: 10 });
    expect(row?.loadN).toBeCloseTo(1.4 * 0.0008 * 7850 * 10 * 9.80665, 6);
    expect(row?.xMm).toBeCloseTo(200, 6);
  });

  it('an insulated duct needs the insulation density, then adds the insulation annulus; the strut sits under the insulation', () => {
    const s = scene({ insulationId: 'INS50' });
    const doc = place(s, [{ kind: 'duct', runId: s.duct, alongMm: 5000 }]);
    expect(loadsOf(doc).trapezes[0]?.services[0]?.note).toContain('insulationDensityKgM3');
    expect(data<{ counts: { byCode: Record<string, number> } }>(doc, 'check_supports', {}).counts.byCode['HSP_LOAD_UNKNOWN']).toBe(1);
    const kgPerM = 8.792 + (0.5 * 0.4 - 0.4 * 0.3) * 100;
    expect(loadsOf(doc, { insulationDensityKgM3: 100 }).trapezes[0]?.services[0]?.loadN).toBeCloseTo(kgPerM * 10 * 9.80665, 4);
    const top = data<{ trapezes: Array<{ strutTopMm: number }> }>(doc, 'support_loads', {
      source: 'weight',
      contents: 'water',
      insulationDensityKgM3: 100,
    }).trapezes[0]?.strutTopMm;
    expect(top).toBeCloseTo(3000 - 150 - 50, 6);
  });

  it('a tray needs its own mass (kgPerM) or loadN; cables routed over it add theirs, one without a mass makes it unknown', () => {
    const s = scene();
    const bare = place(s, [
      { kind: 'duct', runId: s.duct, alongMm: 5000 },
      { kind: 'tray', runId: s.tray, alongMm: 5000 },
    ]);
    expect(loadsOf(bare).trapezes[0]?.services[1]?.note).toContain('tray mass unknown');
    const withMass = place(s, [
      { kind: 'duct', runId: s.duct, alongMm: 5000 },
      { kind: 'tray', runId: s.tray, alongMm: 5000, kgPerM: 20 },
    ]);
    expect(loadsOf(withMass).trapezes[0]?.services[1]?.loadN).toBeCloseTo(20 * 10 * 9.80665, 6);
    let cabled = apply(withMass, 'import_cable_list', {
      rows: [
        {
          tag: 'C-1',
          odMm: 30,
          bendFactor: 12,
          segregation: 'lv_power',
          kgPerM: 3,
          from: { point: [0, 400, 3000] },
          to: { point: [10000, 400, 3000] },
        },
      ],
    });
    cabled = apply(cabled, 'route_cables', { all: true });
    expect(loadsOf(cabled).trapezes[0]?.services[1]?.loadN).toBeCloseTo(23 * 10 * 9.80665, 6);
    const unweighed = apply(withMass, 'import_cable_list', {
      rows: [
        {
          tag: 'C-2',
          odMm: 30,
          bendFactor: 12,
          segregation: 'lv_power',
          from: { point: [0, 400, 3000] },
          to: { point: [10000, 400, 3000] },
        },
      ],
    });
    const routed = apply(unweighed, 'route_cables', { all: true });
    expect(loadsOf(routed).trapezes[0]?.services[1]?.note).toContain('C-2');
  });
});

describe('geometry, readers and re-derivation', () => {
  const both = (s: Scene): CadDocument =>
    place(s, [
      { kind: 'duct', runId: s.duct, alongMm: 5000, loadN: 2000 },
      { kind: 'tray', runId: s.tray, alongMm: 5000, loadN: 1000 },
    ]);

  it('positions both services across the strut (VC-SVC-05 geometry) and checks it', () => {
    const doc = both(scene());
    const check = data<{ counts: { total: number }; supports: Array<{ momentNm: number; services: Array<{ xMm: number }> }> }>(
      doc,
      'check_supports',
      {},
    );
    expect(check.counts.total).toBe(0);
    expect(check.supports[0]?.services.map((service) => service.xMm)).toEqual([expect.closeTo(200, 6), expect.closeTo(600, 6)]);
    expect(check.supports[0]?.momentNm).toBeCloseTo(377.78, 1);
  });

  it('BOM, drawing (rectangles for the duct and the tray), clash bodies and the derived body handle them', () => {
    const s = scene();
    const doc = both(s);
    const id = getSupports(doc).trapezeOrder[0] as string;
    expect(data<{ rows: Array<{ strut: string }> }>(doc, 'support_bom', {}).rows[0]?.strut).toBe('P1000');
    const sheet = data<{ sheets: Array<{ content: string }> }>(doc, 'export_support_drawing', {}).sheets[0]?.content as string;
    expect(sheet).toContain('1: x 200  duct 400x300');
    expect(sheet).toContain('2: x 600  ladder 300');
    expect(sheet).not.toContain('<circle');
    expect(doc.entities[`${id}/body`]?.kind).toBe('mesh');
    const bodies = externalBodies(doc).filter((body) => body.group === id);
    expect(bodies[0]?.connectedTo).toEqual([s.duct, s.tray, 'member-1', 'member-1']);
  });

  it('follows a resized duct: a wider section moves the strut top and the overlap refusal names the service', () => {
    const s = scene();
    const doc = both(s);
    const top = (source: CadDocument): number =>
      data<{ trapezes: Array<{ strutTopMm: number }> }>(source, 'support_loads', { source: 'weight', contents: 'empty' }).trapezes[0]
        ?.strutTopMm as number;
    expect(top(doc)).toBeCloseTo(2850, 6);
    const hvac = getHvac(doc);
    const run = hvac.runs[s.duct] as NonNullable<(typeof hvac.runs)[string]>;
    const taller = {
      ...doc,
      systems: {
        ...doc.systems,
        hvac: { ...hvac, runs: { ...hvac.runs, [s.duct]: { ...run, section: { shape: 'rect', widthMm: 400, depthMm: 600 } } } },
      },
    } as CadDocument;
    expect(top(taller)).toBeCloseTo(2700, 6);
    const wide = {
      ...doc,
      systems: {
        ...doc.systems,
        hvac: { ...hvac, runs: { ...hvac.runs, [s.duct]: { ...run, section: { shape: 'rect', widthMm: 600, depthMm: 300 } } } },
      },
    } as CadDocument;
    expect(data<{ findings: Array<{ code: string }> }>(wide, 'check_supports', {}).findings.map((finding) => finding.code)).toEqual([
      'HSP_TRAPEZE_GEOMETRY',
    ]);
  });
});

describe('refusals by name', () => {
  it('unsized duct, unknown run of a kind, wrong-kind id, vertical run, kgPerM on a non-tray', () => {
    const s = scene({}, 'auto');
    const params = { strut: 'P1000', spanMm: 900, firstOffsetMm: 200 };
    expectRefusal(
      s.doc,
      'place_trapeze',
      { ...params, services: [{ kind: 'duct', runId: s.duct, alongMm: 5000 }] },
      'HSP_TRAPEZE_GEOMETRY',
    );
    const sized = scene();
    expectRefusal(
      sized.doc,
      'place_trapeze',
      { ...params, services: [{ kind: 'duct', runId: 'nope', alongMm: 5000 }] },
      'HSP_LINE_UNKNOWN',
    );
    expectRefusal(
      sized.doc,
      'place_trapeze',
      { ...params, services: [{ kind: 'tray', runId: sized.duct, alongMm: 5000 }] },
      'HSP_LINE_UNKNOWN',
    );
    expectRefusal(
      sized.doc,
      'place_trapeze',
      { ...params, services: [{ kind: 'tray', runId: sized.tray, alongMm: 99999 }] },
      'HSP_LINE_UNKNOWN',
    );
    expectRefusal(
      sized.doc,
      'place_trapeze',
      { ...params, services: [{ kind: 'duct', runId: sized.duct, alongMm: 5000, kgPerM: 3 }] },
      'HSP_POSITION_INVALID',
    );
    expectRefusal(
      sized.doc,
      'place_trapeze',
      {
        ...params,
        services: [
          { kind: 'duct', runId: sized.duct, alongMm: 5000 },
          { kind: 'tray', runId: sized.tray, alongMm: 5000 },
        ],
        spanMm: 300,
      },
      'HSP_TRAPEZE_SPAN',
    );
    expect(execute(sized.doc, 'place_trapeze', { ...params, services: [{ kind: 'wall', runId: 'x', alongMm: 1 }] }).rejected).toBe(true);
  });

  it('a pipe and a duct on one strut', () => {
    const s = scene();
    const pipes = straightLine(s.doc, '1001', 900);
    const doc = apply(pipes.doc, 'place_trapeze', {
      strut: 'P1000',
      spanMm: 1500,
      firstOffsetMm: 200,
      services: [
        { kind: 'duct', runId: s.duct, alongMm: 5000 },
        { runId: pipes.runId, alongMm: 5000, loadN: 100 },
      ],
    });
    expect(ok(doc, 'check_supports', {}).data).toBeDefined();
    expect(loadsOf(doc).trapezes[0]?.services.map((service) => service.kind)).toEqual(['duct', 'pipe']);
  });
});
