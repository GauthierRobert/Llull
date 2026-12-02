/** Trapeze bodies and loads follow modelled ducts / trays changed by commands (L8), cable mass across a junction cut, duct weight notes, service counts. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { serializeDocument, deserializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { getHvac } from '@aec/systems/hvac/model';
import { getSupports } from '@aec/systems/supports/model';
import { sheetDensity } from '@aec/systems/supports/carriers';
import { apply, data } from '../../../helpers/commandAssertions';
import { cs150Document } from '../../plant/piping/rteFixtures';
import { TRAY_SPEC } from './ductTrayFixtures';
import { BEAM_UNDERSIDE, STRUT_CATALOG } from './trapezeFixtures';

const SPEC = {
  id: 'GALV',
  shapes: ['rect', 'round'],
  roundSizesMm: [300],
  rectWidthsMm: [400, 600],
  rectDepthsMm: [300],
  gauges: [{ maxSizeMm: 1000, thicknessMm: 0.8 }],
  roughnessMm: 0.09,
  coverings: [
    { id: 'INS50', kind: 'insulation', material: 'wool', thicknessMm: 50, source: 'project' },
    { id: 'LIN25', kind: 'lining', material: 'foam', thicknessMm: 25, source: 'project' },
  ],
  fittings: [{ type: 'elbow', shape: 'any', radiusFactor: 1.5, lossCoefficient: 0.15, source: 'project data' }],
  status: 'approved',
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
  doc = apply(doc, 'import_containment_spec', { spec: TRAY_SPEC });
  doc = apply(doc, 'route_containment', {
    specId: TRAY_SPEC.id,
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
  data<Loads>(doc, 'support_loads', { source: 'weight', contents: 'empty', ...extra });

const zMin = (doc: CadDocument, id: string): number | undefined => {
  const entity = doc.entities[id] as { mesh?: { positions: ArrayLike<number> } } | undefined;
  if (entity?.mesh === undefined) return undefined;
  let low = Infinity;
  for (let k = 2; k < entity.mesh.positions.length; k += 3) low = Math.min(low, entity.mesh.positions[k] as number);
  return low;
};

const reloaded = (doc: CadDocument): CadDocument => deserializeDocument(serializeDocument(doc)) as CadDocument;
const bodyOf = (doc: CadDocument): string => `${getSupports(doc).trapezeOrder[0] as string}/body`;

describe('trapeze bodies follow the ducts and trays commands change (L8)', () => {
  it('set_duct_covering moves the body with the insulated duct; live equals reloaded', () => {
    const s = scene();
    const doc = place(s, [{ kind: 'duct', runId: s.duct, alongMm: 5000, loadN: 100 }]);
    const before = zMin(doc, bodyOf(doc)) as number;
    const next = execute(doc, 'set_duct_covering', { runIds: [s.duct], insulationId: 'INS50' }).document;
    expect(zMin(next, bodyOf(next))).toBeCloseTo(before - 50, 6);
    const top = data<{ trapezes: Array<{ strutTopMm: number }> }>(next, 'support_loads', { source: 'weight', contents: 'empty' })
      .trapezes[0]?.strutTopMm as number;
    expect(top).toBeCloseTo(2800, 6);
    expect(reloaded(next).entities[bodyOf(next)]).toEqual(next.entities[bodyOf(next)]);
  });

  it('delete_containment_run drops the body of a trapeze whose tray is gone, as a reload does', () => {
    const s = scene();
    const doc = place(s, [{ kind: 'tray', runId: s.tray, alongMm: 5000, loadN: 100 }]);
    expect(doc.entities[bodyOf(doc)]).toBeDefined();
    const next = execute(doc, 'delete_containment_run', { runId: s.tray }).document;
    const codes = data<{ findings: Array<{ code: string }> }>(next, 'check_supports', {}).findings.map((finding) => finding.code);
    expect(codes).toContain('HSP_LINE_UNKNOWN');
    expect(next.entities[bodyOf(next)]).toBeUndefined();
    expect(reloaded(next).entities[bodyOf(next)]).toBeUndefined();
  });
});

describe('tray cable mass across a junction cut', () => {
  const cabled = (withTee: boolean): CadDocument => {
    const s = scene();
    let doc = s.doc;
    if (withTee)
      doc = apply(doc, 'route_containment', {
        specId: TRAY_SPEC.id,
        type: 'ladder',
        widthMm: 300,
        segregation: 'lv_power',
        from: { run: s.tray, at: 8000 },
        legs: [{ direction: '+Y', length: 2000 }],
      });
    doc = apply(doc, 'place_trapeze', {
      strut: 'P1000',
      spanMm: 900,
      firstOffsetMm: 450,
      services: [{ kind: 'tray', runId: s.tray, alongMm: 5000, kgPerM: 20 }],
    });
    doc = apply(doc, 'import_cable_list', {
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
    return apply(doc, 'route_cables', { all: true });
  };

  it('still counts the cable once a tee splits the leg (the strut sits on the sub-edge it crosses)', () => {
    const plain = loadsOf(cabled(false)).trapezes[0]?.services[0];
    const tee = loadsOf(cabled(true)).trapezes[0]?.services[0];
    expect(plain?.loadN).toBeCloseTo(23 * plain!.spanM * 9.80665, 4);
    expect(tee?.loadN).toBeCloseTo(23 * tee!.spanM * 9.80665, 4);
  });
});

describe('duct weight', () => {
  it('names the steel assumption, or follows the spec material (aluminium 2700 kg/m3), and names what it leaves out', () => {
    expect(sheetDensity([])).toMatchObject({ densityKgM3: 7850, note: expect.stringContaining('no material') });
    expect(sheetDensity(['plastic'])).toMatchObject({ densityKgM3: 7850, note: expect.stringContaining('plastic') });
    expect(sheetDensity(['Aluminium', 'galvanized steel'])).toEqual({ densityKgM3: 7850 });
    expect(sheetDensity(['aluminium'])).toEqual({ densityKgM3: 2700 });
    const s = scene();
    const steel = loadsOf(place(s, [{ kind: 'duct', runId: s.duct, alongMm: 5000 }])).trapezes[0]?.services[0];
    expect(steel?.note).toContain('steel 7850');
    const alu = scene();
    alu.doc = apply(alu.doc, 'import_hvac_spec', { spec: { ...SPEC, id: 'ALU', materials: ['aluminium'] } });
    alu.doc = apply(alu.doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'ALU',
      shape: 'rect',
      size: { widthMm: 400, depthMm: 300 },
      from: { point: [0, -500, 3000], direction: [1, 0, 0] },
      legs: [{ direction: '+X', length: 10000 }],
    });
    const aluRun = getHvac(alu.doc).runOrder[1] as string;
    const row = loadsOf(place(alu, [{ kind: 'duct', runId: aluRun, alongMm: 5000 }])).trapezes[0]?.services[0];
    expect(row?.loadN).toBeCloseTo(1.4 * 0.0008 * 2700 * 10 * 9.80665, 6);
    expect(row?.note).toBeUndefined();
    const lined = apply(alu.doc, 'set_duct_covering', { runIds: [aluRun], liningId: 'LIN25' });
    expect(
      loadsOf(place({ ...alu, doc: lined }, [{ kind: 'duct', runId: aluRun, alongMm: 5000 }])).trapezes[0]?.services[0]?.note,
    ).toContain('lining LIN25 mass not counted');
    const damper = apply(alu.doc, 'insert_duct_component', { runId: aluRun, at: { leg: 0, distance: 2000 }, type: 'volume_damper' });
    expect(
      loadsOf(place({ ...alu, doc: damper }, [{ kind: 'duct', runId: aluRun, alongMm: 5000 }])).trapezes[0]?.services[0]?.note,
    ).toContain('inline component');
  });
});

describe('place_trapeze summary', () => {
  it('counts services by kind', () => {
    const s = scene();
    const result = execute(s.doc, 'place_trapeze', {
      strut: 'P1000',
      spanMm: 900,
      firstOffsetMm: 200,
      services: [
        { kind: 'duct', runId: s.duct, alongMm: 5000, loadN: 1 },
        { kind: 'tray', runId: s.tray, alongMm: 5000, loadN: 1 },
      ],
    });
    expect(result.summary).toContain('1 duct, 1 tray');
    expect(result.summary).not.toContain('pipe(s)');
  });
});
