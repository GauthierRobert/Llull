/** Gap 12 S3P-M4, VC-S3P-05 / VC-HVC-14: check_hvac codes, hvac_takeoff (sheet area by gauge, counts), IFC classes, clash bodies, persistence, guard, To Do. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { hvacDerivationGuard, hvacDocument } from '@aec/systems/hvac/document';
import { getHvac } from '@aec/systems/hvac/model';
import { sheetAreaM2 } from '@aec/systems/hvac/commands/takeoff';
import { hvacErrors } from '@aec/systems/hvac/validate';
import { servicePortErrors } from '@aec/systems/ports/validate';
import { TOOLSETS } from '@protocol/toolsets';
import { apply, data } from '../../../helpers/commandAssertions';
import { GALV_SPEC, ahuDoc, mainDoc, onlyRun } from './fixtures';

const S3P = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation/data/expected_closed_forms.json'), 'utf8'),
) as { hvac: Record<string, Record<string, number>> };
const HVC = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/systems/01-hvac/validation/data/expected_closed_forms.json'), 'utf8'),
) as Record<string, Record<string, number>>;

/** Sized main (450) with a damper, an end diffuser and a side take-off, plus a 250 branch with a grille. */
function systemDoc(): CadDocument {
  let doc = mainDoc();
  const main = onlyRun(doc).id;
  doc = apply(doc, 'insert_duct_component', { runId: main, at: { leg: 0, distance: 1000 }, type: 'volume_damper', lossCoefficient: 0.2 });
  doc = apply(doc, 'add_air_terminal', { runId: main, port: 'end', type: 'diffuser', designFlowM3s: 0.4, pressureDropPa: 25 });
  doc = apply(doc, 'add_air_terminal', {
    runId: main,
    at: { leg: 1, distance: 2000 },
    type: 'diffuser',
    designFlowM3s: 0.3,
    pressureDropPa: 25,
  });
  doc = apply(doc, 'route_duct', {
    systemId: 'SA-1',
    specId: 'GALV-LP',
    shape: 'round',
    size: 'auto',
    from: { run: main, atMm: 2000 },
    legs: [{ direction: '-Y', length: 3000 }],
  });
  doc = apply(doc, 'add_air_terminal', {
    runId: getHvac(doc).runOrder[1],
    port: 'end',
    type: 'grille',
    designFlowM3s: 0.3,
    pressureDropPa: 15,
  });
  return apply(doc, 'size_ducts', { systemId: 'SA-1', method: 'equal_friction', targetPaPerM: 1 });
}

interface CheckData {
  findings: Array<{ code: string; ids: string[] }>;
  counts: { total: number; byCode: Record<string, number> };
}

describe('hvac_takeoff (VC-S3P-05, VC-HVC-14)', () => {
  it('sheet area of a straight duct is perimeter x length', () => {
    const vc = S3P.hvac['VC-S3P-05'] as Record<string, number>;
    expect(sheetAreaM2({ shape: 'rect', widthMm: 600, depthMm: 300 }, 3000)).toBeCloseTo(vc['rect600x300L3000SheetM2'] as number, 4);
    expect(sheetAreaM2({ shape: 'round', diameterMm: 400 }, 3000)).toBeCloseTo(vc['round400L3000SheetM2'] as number, 4);
    expect(sheetAreaM2({ shape: 'flat_oval', majorMm: 600, minorMm: 300 }, 3000)).toBeCloseTo(
      HVC['VC-HVC-14']?.['flatOval600x300L3'] as number,
      4,
    );
  });

  it('counts elbows, tees, take-offs, dampers, terminals and groups sheet by gauge', () => {
    const takeoff = data<{
      counts: Record<string, number>;
      sheetByGauge: Array<{ gauge: string; areaM2: number }>;
      lengthBySize: Array<{ size: string; lengthM: number }>;
      runs: unknown[];
      unsized: string[];
    }>(systemDoc(), 'hvac_takeoff', { systemId: 'SA-1' });
    expect(takeoff.counts).toEqual({ elbows: 2, tees: 1, takeoffs: 1, transitions: 0, dampers: 1, components: 1, terminals: 3 });
    expect(takeoff.lengthBySize).toEqual([
      { size: 'Ø450', lengthM: 12 },
      { size: expect.stringMatching(/^Ø/), lengthM: 3 },
    ]);
    expect(takeoff.sheetByGauge.map((row) => row.gauge)).toEqual(['0.6 mm']);
    expect(takeoff.unsized).toEqual([]);
    const all = data<{ unsized: string[]; sheetByGauge: unknown[] }>(mainDoc(), 'hvac_takeoff', {});
    expect(all.unsized).toHaveLength(1);
    expect(execute(mainDoc(), 'hvac_takeoff', { systemId: 'NOPE' }).summary).toContain('no HVAC system');
  });

  it('labels sheet beyond the gauge table as unspecified and uses thickness labels', () => {
    let doc = mainDoc({ diameterMm: 1000 });
    expect(data<{ sheetByGauge: Array<{ gauge: string }> }>(doc, 'hvac_takeoff', {}).sheetByGauge[0]?.gauge).toBe('0.8 mm');
    doc = apply(ahuDoc(), 'import_hvac_spec', { spec: { ...GALV_SPEC, gauges: [] }, replace: true });
    doc = mainDoc({ diameterMm: 450 }, doc);
    expect(data<{ sheetByGauge: Array<{ gauge: string }> }>(doc, 'hvac_takeoff', {}).sheetByGauge[0]?.gauge).toBe('unspecified');
  });
});

describe('check_hvac', () => {
  it('a sized, closed system only reports the unsourced damper loss', () => {
    const check = data<CheckData>(systemDoc(), 'check_hvac', { systemId: 'SA-1' });
    expect(check.counts.byCode).toMatchObject({ HVC_OPEN_END: 0, HVC_LOSS_UNKNOWN: 0, HVC_SPEC_UNVERIFIED: 1, HVC_UNSIZED: 0 });
  });

  it('reports open ends, unsized runs, no flow and unknown losses', () => {
    const check = data<CheckData>(
      apply(ahuDoc(), 'route_duct', {
        systemId: 'X',
        specId: 'GALV-LP',
        shape: 'round',
        size: 'auto',
        from: { point: [0, 0, 0] },
        legs: [{ direction: '+X', length: 1000 }],
      }),
      'check_hvac',
      {},
    );
    expect(check.counts.byCode).toMatchObject({ HVC_OPEN_END: 2, HVC_UNSIZED: 1, HVC_NO_FLOW: 1 });
    const draft = apply(ahuDoc(), 'import_hvac_spec', {
      spec: {
        id: 'D',
        shapes: ['round'],
        roundSizesMm: [400],
        roughnessMm: 0.09,
        fittings: [
          { type: 'elbow', radiusFactor: 1 },
          { type: 'takeoff', lossCoefficient: 1 },
        ],
      },
    });
    let doc = apply(draft, 'route_duct', {
      systemId: 'Y',
      specId: 'D',
      shape: 'round',
      size: { diameterMm: 400 },
      from: { point: [0, 0, 0] },
      legs: [
        { direction: '+X', length: 2000 },
        { direction: '+Y', length: 2000 },
      ],
    });
    const run = onlyRun(doc).id;
    doc = apply(doc, 'add_air_terminal', { runId: run, port: 'end', type: 'grille', designFlowM3s: 1 });
    doc = apply(doc, 'add_air_terminal', { runId: run, at: { leg: 0, distance: 500 }, type: 'grille', designFlowM3s: 0.2 });
    doc = apply(doc, 'insert_duct_component', { runId: run, at: { leg: 1, distance: 500 }, type: 'coil' });
    const result = data<CheckData>(doc, 'check_hvac', { maxVelocityMs: 5 });
    expect(result.counts.byCode).toMatchObject({ HVC_LOSS_UNKNOWN: 4, HVC_SPEC_UNVERIFIED: 1, HVC_VELOCITY_HIGH: 1, HVC_OPEN_END: 1 });
  });

  it('reports an over-velocity, an aspect ratio over the spec, a missing transition coefficient and a broken run', () => {
    let doc = apply(ahuDoc(), 'import_hvac_spec', {
      spec: {
        ...GALV_SPEC,
        aspectRatioMax: 1.5,
        fittings: GALV_SPEC.fittings.filter((row) => row.type !== 'transition').concat([{ type: 'transition', shape: 'any' } as never]),
      },
      replace: true,
    });
    doc = mainDoc({ diameterMm: 400 }, doc);
    const main = onlyRun(doc).id;
    doc = apply(doc, 'route_duct', {
      systemId: 'SA-1',
      specId: 'GALV-LP',
      shape: 'rect',
      size: { widthMm: 600, depthMm: 300 },
      from: { run: main, atMm: 12000 },
      legs: [{ direction: '+Z', length: 1000 }],
    });
    doc = apply(doc, 'add_air_terminal', {
      runId: getHvac(doc).runOrder[1],
      port: 'end',
      type: 'grille',
      designFlowM3s: 1.5,
      pressureDropPa: 5,
    });
    const check = data<CheckData>(doc, 'check_hvac', {});
    expect(check.counts.byCode).toMatchObject({ HVC_VELOCITY_HIGH: 2, HVC_ASPECT_RATIO: 1, HVC_LOSS_UNKNOWN: 1, HVC_RUN_BROKEN: 0 });
    const broken = apply(doc, 'import_hvac_spec', { spec: { ...GALV_SPEC, fittings: [] }, replace: true });
    expect(data<CheckData>(broken, 'check_hvac', {}).counts.byCode['HVC_RUN_BROKEN']).toBe(1);
    expect(getHvac(broken).runs[main]?.broken?.code).toBe('HVC_NO_FITTING');
  });

  it('joins the To Do List when HVAC exists', () => {
    const todo = data<{ counts: { byProvider: Record<string, number> } }>(mainDoc(), 'todo_list', { disciplines: ['hvac'] });
    expect(todo.counts.byProvider['check_hvac']).toBeGreaterThan(0);
  });
});

describe('IFC, clash, persistence, guard', () => {
  it('exports duct segments, fittings, dampers, terminals with ports and the system', () => {
    const result = execute(systemDoc(), 'export_ifc', {});
    const content = (result.data as { ifc: string }).ifc;
    for (const entity of [
      'IFCDUCTSEGMENT',
      'IFCDUCTFITTING',
      'IFCDAMPER',
      'IFCAIRTERMINAL',
      'IFCDISTRIBUTIONPORT',
      'IFCDISTRIBUTIONSYSTEM',
      '.JUNCTION.',
      '.BEND.',
    ])
      expect(content).toContain(entity);
    expect(result.summary).toContain('HVAC: 4 duct segment(s)');
    const unsized = execute(mainDoc(), 'export_ifc', {});
    expect(unsized.summary).toContain('skipped (unsized / broken)');
  });

  it('gives clash bodies of sized runs, connected to the equipment and the parent at the tee', () => {
    const doc = systemDoc();
    const bodies = externalBodies(doc).filter((body) => body.group.startsWith('duct-'));
    const [main, branch] = getHvac(doc).runOrder as [string, string];
    expect(bodies.find((body) => body.id === `${main}/seg-0`)?.connectedTo).toContain('equipment-1');
    expect(bodies.find((body) => body.id === `${branch}/seg-0`)?.connectedTo).toContain(`${main}/seg-0`);
    expect(bodies.some((body) => body.id.includes('/comp-'))).toBe(true);
    expect(externalBodies(mainDoc()).filter((body) => body.group.startsWith('duct-'))).toEqual([]);
  });

  it('omits bodies from saved files and re-derives them on load; rejects malformed slices', () => {
    const doc = systemDoc();
    const ids = [...hvacDocument.derivedEntityIds(doc)];
    expect(ids.length).toBeGreaterThan(5);
    const saved = serializeDocument(doc);
    for (const id of ids) expect(JSON.parse(saved).document.entities[id]).toBeUndefined();
    const loaded = deserializeDocument(saved);
    for (const id of ids) expect(loaded.entities[id]).toEqual(doc.entities[id]);
    expect(getHvac(loaded)).toEqual(getHvac(doc));
    const good = getHvac(doc);
    expect(hvacErrors(good)).toEqual([]);
    expect(hvacErrors(undefined)).toEqual([]);
    expect(hvacErrors({ ...good, version: 2 })).not.toEqual([]);
    const [main] = good.runOrder as [string];
    const run = good.runs[main];
    expect(
      hvacErrors({
        ...good,
        runs: {
          ...good.runs,
          [main]: { ...run, specId: 'NOPE', systemId: 'NOPE', entityIds: ['x', 'x'], from: { kind: 'run', runId: main, atMm: 1 } },
        },
      }).length,
    ).toBeGreaterThan(3);
    expect(hvacErrors({ ...good, runs: { ...good.runs, [main]: { ...run, section: { shape: 'rect', widthMm: 1, depthMm: 1 } } } })).toEqual(
      [`systems.hvac.runs.${main}.section: shape differs from the run shape`],
    );
    expect(hvacErrors({ ...good, runOrder: [], componentOrder: ['x'], sizing: { NOPE: { method: 'velocity' } } }).length).toBeGreaterThan(
      2,
    );
    const component = Object.values(good.components)[0] as { id: string };
    const terminal = Object.values(good.terminals)[0] as { id: string };
    expect(
      hvacErrors({
        ...good,
        components: { ...good.components, [component.id]: { ...component, runId: 'NOPE' } },
        terminals: { ...good.terminals, [terminal.id]: { ...terminal, systemId: 'NOPE' } },
      }),
    ).toHaveLength(2);
    const raw = JSON.parse(saved) as { document: Record<string, unknown> };
    expect(hvacDocument.restore({ ...raw.document, systems: { hvac: { version: 9 } } })).toEqual({
      ...raw.document,
      systems: { hvac: { version: 9 } },
    });
    expect(hvacDocument.restore({ systems: { hvac: good } })).toEqual({ systems: { hvac: good } });
  });

  it('refuses a direct edit of a duct body and re-derives runs after a spec replace', () => {
    const doc = systemDoc();
    const [id] = [...hvacDocument.derivedEntityIds(doc)] as [string];
    const edited = { ...doc, entities: { ...doc.entities, [id]: { ...doc.entities[id], name: 'x' } as never } };
    expect(hvacDerivationGuard.check(doc, edited, 'test')).toContain('read-only');
    expect(hvacDerivationGuard.check(doc, doc, 'test')).toBeNull();
    const replaced = execute(doc, 'import_hvac_spec', {
      spec: { ...GALV_SPEC, fittings: GALV_SPEC.fittings.map((row) => ({ ...row, radiusFactor: 1 })) },
      replace: true,
    });
    expect(replaced.summary).toContain('re-derived');
    expect(TOOLSETS.hvac).toContain('route_duct');
  });

  it('validates the service port slice', () => {
    const ports = ahuDoc().systems?.ports;
    expect(servicePortErrors(ports)).toEqual([]);
    expect(servicePortErrors(undefined)).toEqual([]);
    expect(servicePortErrors({ version: 1, ports: {}, order: ['x'] })).toEqual(['systems.ports.order: x is not a port']);
    expect(servicePortErrors({ version: 1, ports: { a: {} }, order: [] }).length).toBeGreaterThan(0);
  });
});
