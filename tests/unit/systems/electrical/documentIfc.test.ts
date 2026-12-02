/** S3P-M3: persistence (derived bodies omitted and re-derived, malformed slices rejected), replay determinism, check_clashes and export_ifc of runs and cables. */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { electricalDocument } from '@aec/systems/electrical/document';
import { getElectrical } from '@aec/systems/electrical/model';
import { electricalErrors } from '@aec/systems/electrical/validate';
import { TOOLSETS } from '@protocol/toolsets';
import { apply, data } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { CONDUIT_SPEC, cableParams, equipmentDoc, routedDoc, run, trayDoc, withSpec } from './fixtures';

describe('electrical document extension', () => {
  it('omits the run bodies from saved files and re-derives them on load; slice and paths round-trip', () => {
    const doc = routedDoc();
    const ids = run(doc).entityIds;
    expect(ids).toHaveLength(3);
    const saved = serializeDocument(doc);
    for (const id of ids) expect(JSON.parse(saved).document.entities[id]).toBeUndefined();
    const loaded = deserializeDocument(saved);
    for (const id of ids) expect(loaded.entities[id]).toEqual(doc.entities[id]);
    expect(getElectrical(loaded)).toEqual(getElectrical(doc));
    expect(loaded.layers['layer-electrical-containment']).toBeDefined();
    expect(electricalDocument.derivedEntityIds(doc)).toEqual(new Set(ids));
  });

  it('rejects malformed slices on validation and leaves an invalid or absent slice unrestored', () => {
    const good = getElectrical(routedDoc());
    expect(electricalErrors(undefined)).toEqual([]);
    expect(electricalErrors(good)).toEqual([]);
    const runId = good.runOrder[0]!;
    const cableId = good.cableOrder[0]!;
    const bad = (patch: object): string[] => electricalErrors({ ...good, ...patch });
    expect(bad({ version: 2 })[0]).toContain('systems.electrical.version');
    expect(bad({ runs: { [runId]: { ...good.runs[runId]!, specId: 'GONE' } } })[0]).toContain('spec GONE does not exist');
    expect(bad({ runs: { [runId]: { ...good.runs[runId]!, classes: ['lv_power', 'data'] } } })[0]).toContain('class(es)');
    expect(bad({ runs: { [runId]: { ...good.runs[runId]!, legs: [] } } }).length).toBeGreaterThan(0);
    expect(bad({ cables: { [cableId]: { ...good.cables[cableId]!, odMm: -1 } } })[0]).toContain('odMm');
    expect(bad({ paths: { ghost: good.paths[cableId]! } })[0]).toContain('no such cable');
    expect(bad({ runOrder: ['ghost'] })[0]).toContain('runOrder');
    expect(bad({ specOrder: ['ghost'] })[0]).toContain('specOrder');
    expect(bad({ cableOrder: ['ghost'] })[0]).toContain('cableOrder');
    expect(electricalErrors('nope').length).toBeGreaterThan(0);
    const raw = JSON.parse(JSON.stringify(routedDoc())) as Record<string, unknown>;
    expect(electricalDocument.validate({ systems: { electrical: { version: 1 } } }).length).toBeGreaterThan(0);
    expect(electricalDocument.validate({})).toEqual([]);
    expect(electricalDocument.restore({ systems: { electrical: { version: 1 } } })).toEqual({ systems: { electrical: { version: 1 } } });
    expect(electricalDocument.restore({})).toEqual({});
    expect(electricalDocument.restore({ ...raw, entities: null })).toEqual({ ...raw, entities: null });
  });

  it('survives replay: the same ids, entities, runs, cables and paths', () => {
    const doc = routedDoc();
    const replayed = execute(doc, 'replay_history', {}).document;
    expect(getElectrical(replayed)).toEqual(getElectrical(doc));
    expect(replayed.entities).toEqual(doc.entities);
  });

  it('is a toolset of its own listing the commands', () => {
    expect(TOOLSETS.electrical).toEqual(
      expect.arrayContaining([
        'import_containment_spec',
        'route_containment',
        'route_cables',
        'cable_schedule',
        'check_electrical',
        'electrical_takeoff',
        'convert_cable_tray',
      ]),
    );
  });
});

describe('check_clashes sees containment bodies', () => {
  it('a steel beam through the tray clashes with the run segment (kind hard)', () => {
    const beam = apply(trayDoc(), 'add_steel_member', {
      role: 'beam',
      start: [3000, -1000, 4000],
      end: [3000, 1000, 4000],
      profile: 'IPE200',
    });
    const clashes = data<{ clashes: Array<{ a: string; b: string; kind: string }> }>(beam, 'check_clashes', {}).clashes;
    expect(clashes.some((clash) => [clash.a, clash.b].some((id) => id.startsWith(`${run(beam).id}/seg-0`)))).toBe(true);
  });

  it('a document without runs adds no bodies; a non-mm document adds none', () => {
    const doc = equipmentDoc();
    expect(data<{ clashes: unknown[] }>(doc, 'check_clashes', {}).clashes).toEqual([]);
    const metres = apply(trayDoc(), 'set_units', { units: 'm' });
    expect(data<{ clashes: unknown[] }>(metres, 'check_clashes', {}).clashes).toEqual([]);
  });
});

describe('export_ifc: containment and cables', () => {
  interface Exported {
    ifc: string;
    productCount: number;
    electrical: {
      segmentCount: number;
      fittingCount: number;
      cableCount: number;
      systemCount: number;
      connectionCount: number;
      brokenRuns: string[];
    };
  }
  const exported = (doc: CadDocument): Exported => data<Exported>(doc, 'export_ifc', {});
  const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

  it('maps segments to IfcCableCarrierSegment, bends to IfcCableCarrierFitting BEND, cables to IfcCableSegment, one system per class, cable-in-carrier relations', () => {
    const result = exported(routedDoc());
    expect(result.electrical).toMatchObject({
      segmentCount: 2,
      fittingCount: 1,
      cableCount: 1,
      systemCount: 1,
      connectionCount: 2,
      brokenRuns: [],
    });
    expect(count(result.ifc, /=IFCCABLECARRIERSEGMENT\(.*\.CABLELADDERSEGMENT\.\);/g)).toBe(2);
    expect(count(result.ifc, /=IFCCABLECARRIERFITTING\(.*\.BEND\.\);/g)).toBe(1);
    expect(count(result.ifc, /=IFCCABLESEGMENT\(.*\.CABLESEGMENT\.\);/g)).toBe(1);
    expect(count(result.ifc, /=IFCRELCONNECTSELEMENTS\(/g)).toBe(2);
    expect(result.ifc).toContain("IFCDISTRIBUTIONSYSTEM('");
    expect(result.ifc).toContain("'lv_power'");
    expect(result.ifc).toContain('Pset_llullElectrical');
    expect(exported(routedDoc()).ifc).toBe(exported(routedDoc()).ifc);
  });

  it('conduit is CONDUITSEGMENT with a round profile, trunking CABLETRUNKINGSEGMENT, tray / basket CABLETRAYSEGMENT', () => {
    let doc = withSpec(withSpec(equipmentDoc()), CONDUIT_SPEC);
    const base = { segregation: 'lv_power', from: { point: [0, 0, 4000] }, legs: [{ direction: '+X', length: 3000 }] };
    doc = apply(doc, 'route_containment', { ...base, specId: 'EMT', type: 'conduit', size: '1' });
    doc = apply(doc, 'route_containment', { ...base, specId: 'LADDER-300', type: 'trunking', widthMm: 300 });
    doc = apply(doc, 'route_containment', { ...base, specId: 'LADDER-300', type: 'basket', widthMm: 150, from: { point: [0, 0, 4500] } });
    const { ifc } = exported(doc);
    expect(count(ifc, /\.CONDUITSEGMENT\.\);/g)).toBe(1);
    expect(count(ifc, /\.CABLETRUNKINGSEGMENT\.\);/g)).toBe(1);
    expect(count(ifc, /\.CABLETRAYSEGMENT\.\);/g)).toBe(1);
    expect(ifc).toMatch(/IFCCIRCLEPROFILEDEF\(\.AREA\.,\$,#\d+,16\.5\)/);
  });

  it('skips a run that does not derive and names it; unrouted cables and non-mm documents export nothing', () => {
    const doc = routedDoc();
    const electrical = getElectrical(doc);
    const runId = electrical.runOrder[0]!;
    const broken: CadDocument = {
      ...doc,
      systems: { ...doc.systems, electrical: { ...electrical, runs: { [runId]: { ...electrical.runs[runId]!, specId: 'GONE' } } } },
    };
    expect(exported(broken).electrical.brokenRuns).toEqual([runId]);
    const unrouted = apply(trayDoc(), 'import_cable_list', { rows: [cableParams('Z-1')] });
    expect(exported(unrouted).electrical.cableCount).toBe(0);
    expect(exported(apply(routedDoc(), 'set_units', { units: 'm' })).electrical.segmentCount).toBe(0);
  });

  it('is pure', () => {
    const doc = routedDoc();
    expectPure(doc, () => execute(doc, 'export_ifc', {}));
  });
});
