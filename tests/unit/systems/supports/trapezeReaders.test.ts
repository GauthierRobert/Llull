/** Systems 03 SVC trapezes: check_supports findings, support_loads / bom / drawing rows, posted trapezes, references, clash and derived bodies, persistence, re-derivation. */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { supportsDerivationGuard, supportsDocument } from '@aec/systems/supports/document';
import { getSupports } from '@aec/systems/supports/model';
import { supportsErrors } from '@aec/systems/supports/validate';
import { TOOLSETS } from '@protocol/toolsets';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { BEAM_UNDERSIDE, GAP_MM, IN, LB, PIPE_Z, STRUT_CATALOG, p1000Params, straightLine, trapezeScene } from './trapezeFixtures';
import { cs150Document } from '../../plant/piping/rteFixtures';

interface Check {
  findings: Array<{ code: string; severity: string; message: string; ids: string[] }>;
  supports: Array<Record<string, number | string>>;
  counts: { total: number; byCode: Record<string, number> };
}

const placedScene = (extra: Record<string, unknown> = {}): { doc: CadDocument; id: string; runA: string; runB: string } => {
  const scene = trapezeScene();
  const doc = apply(scene.doc, 'place_trapeze', { ...p1000Params(scene), structureType: 'beam_clamp', ...extra });
  return { doc, id: getSupports(doc).trapezeOrder[0] as string, runA: scene.runA, runB: scene.runB };
};

describe('check_supports on a trapeze', () => {
  it('passes the P1000 of VC-SVC-04 and reports the row the plans read (stress, utilisation, deflection)', () => {
    const { doc } = placedScene();
    const check = data<Check>(doc, 'check_supports', {});
    expect(check.counts.total).toBe(0);
    const row = check.supports[0] as Record<string, number | string>;
    expect(row['type']).toBe('trapeze');
    expect(row['stressMpa']).toBeCloseTo(92.158, 2);
    expect(row['utilisation']).toBeCloseTo(0.5325, 3);
    expect(row['spanOverDeflection']).toBeGreaterThan(489);
    expect(row['governing']).toBe('P1000');
  });

  it('flags overstress, deflection beyond the limit and an undersized rod with stable codes', () => {
    const { doc } = placedScene();
    const scene = trapezeScene();
    const heavy = apply(scene.doc, 'place_trapeze', {
      ...p1000Params(scene),
      services: [
        { runId: scene.runA, alongMm: 5000, loadN: 900 * LB },
        { runId: scene.runB, alongMm: 5000, loadN: 900 * LB },
      ],
      connectorDiameter: '3/8',
    });
    const check = data<Check>(heavy, 'check_supports', {});
    expect(check.counts.byCode).toMatchObject({ HSP_TRAPEZE_OVERSTRESS: 1, HSP_ROD_UNDERSIZED: 1 });
    expect(check.findings.find((finding) => finding.code === 'HSP_ROD_UNDERSIZED')?.message).toContain('3/8');
    const stiff = data<Check>(doc, 'check_supports', { deflectionLimit: 1000 });
    expect(stiff.counts.byCode).toEqual({ HSP_TRAPEZE_DEFLECTION: 1 });
    expect(stiff.findings[0]?.severity).toBe('error');
  });

  it('a 3/8 rod over its size limit (pipes above DN100) is undersized by name', () => {
    const wide = straightLine(straightLine(cs150Document(), '1001', 0, 150).doc, '1002', GAP_MM + 100, 150);
    const first = wide.doc.plant?.piping?.runOrder[0] as string;
    let doc = apply(wide.doc, 'import_support_catalog', { catalog: STRUT_CATALOG });
    doc = apply(doc, 'add_steel_member', {
      start: [5000, -1000, BEAM_UNDERSIDE + 150],
      end: [5000, 1500, BEAM_UNDERSIDE + 150],
      profile: 'IPE300',
    });
    const placed = apply(doc, 'place_trapeze', {
      strut: 'P1000',
      spanMm: 1200,
      services: [
        { runId: first, alongMm: 5000, loadN: 650 * LB },
        { runId: wide.runId, alongMm: 5000, loadN: 0 },
      ],
      connectorDiameter: '3/8',
    });
    const finding = data<Check>(placed, 'check_supports', {}).findings.find((item) => item.code === 'HSP_ROD_UNDERSIZED');
    expect(finding?.message).toContain('limited to DN100');
  });

  it('reports a strut row without section data, ratings without source, and an unknown load', () => {
    const scene = trapezeScene();
    const catalog = {
      id: 'plain',
      components: [
        { type: 'plain', heightMm: 40, ratedLoadN: 1000 },
        { type: 'light_rod', diameter: 'M8', ratedLoadN: 5000 },
      ],
    };
    let doc = apply(scene.doc, 'import_support_catalog', { catalog });
    doc = apply(doc, 'place_trapeze', { ...p1000Params(scene), strut: 'plain', connectorType: 'light_rod' });
    expect(data<Check>(doc, 'check_supports', {}).counts.byCode).toEqual({ HSP_UNVERIFIED_RATING: 2, HSP_TRAPEZE_SECTION_MISSING: 1 });
    const insulated = straightLine(cs150Document(), '1001', 0, 100, PIPE_Z, { insulation: { code: 'H', thickness: 50 } });
    let wet = apply(insulated.doc, 'import_support_catalog', { catalog: STRUT_CATALOG });
    wet = apply(wet, 'add_steel_member', {
      start: [5000, -1000, BEAM_UNDERSIDE + 150],
      end: [5000, 1500, BEAM_UNDERSIDE + 150],
      profile: 'IPE300',
    });
    wet = apply(wet, 'place_trapeze', { strut: 'P1000', spanMm: 600, services: [{ runId: insulated.runId, alongMm: 5000 }] });
    expect(data<Check>(wet, 'check_supports', {}).counts.byCode).toEqual({ HSP_LOAD_UNKNOWN: 1 });
    expect(data<Check>(wet, 'check_supports', { insulationDensityKgM3: 120 }).counts.total).toBe(0);
  });

  it('the structure part is checked against its rating (HSP_OVERLOADED) and the line filter selects trapezes by run', () => {
    const scene = trapezeScene();
    const doc = apply(scene.doc, 'place_trapeze', {
      ...p1000Params(scene),
      services: [
        { runId: scene.runA, alongMm: 5000, loadN: 6000 },
        { runId: scene.runB, alongMm: 5000, loadN: 6000 },
      ],
      structureType: 'beam_clamp',
    });
    expect(data<Check>(doc, 'check_supports', {}).counts.byCode['HSP_OVERLOADED']).toBe(2);
    expect(data<Check>(doc, 'check_supports', { line: scene.runA }).supports).toHaveLength(1);
    const other = straightLine(doc, '1003', 3000);
    expect(data<Check>(other.doc, 'check_supports', { line: other.runId }).supports).toHaveLength(0);
  });

  it('the to-do list wraps it', () => {
    const { doc } = placedScene({ pointLoads: [{ positionMm: 10, loadN: 100000 }] });
    expect(
      data<{ counts: { byProvider: Record<string, number> } }>(doc, 'todo_list', { disciplines: ['supports'] }).counts.byProvider[
        'check_supports'
      ],
    ).toBeGreaterThan(0);
  });
});

describe('support_loads, support_bom, export_support_drawing with a trapeze', () => {
  it('the tributary weight of a service counts the trapeze as a support of its run', () => {
    const scene = trapezeScene();
    const doc = apply(scene.doc, 'place_trapeze', {
      strut: 'P1000',
      spanMm: 914.4,
      services: [
        { runId: scene.runA, alongMm: 5000 },
        { runId: scene.runB, alongMm: 5000 },
      ],
    });
    const loads = data<{ trapezes: Array<{ loadN: number; services: Array<{ spanM: number; loadN: number }> }> }>(doc, 'support_loads', {
      source: 'weight',
      contents: 'water',
    });
    expect(loads.trapezes[0]?.services.map((service) => service.spanM)).toEqual([5, 5]);
    expect(loads.trapezes[0]?.services[0]?.loadN).toBeCloseTo(238.04 * 5, 0);
    expect(loads.trapezes[0]?.loadN).toBeCloseTo(2 * (loads.trapezes[0]?.services[0]?.loadN as number), 6);
    const stress = data<{ trapezes: Array<{ loadN: number | null; services: Array<{ note?: string }> }> }>(doc, 'support_loads', {
      source: 'stress',
      modelId: 'NONE',
    });
    expect(stress.trapezes[0]?.loadN).toBeNull();
    expect(stress.trapezes[0]?.services[0]?.note).toContain('no recorded results');
  });

  it('BOM lists the strut, two rods with their cut length and the clamps; totals count them', () => {
    const { doc } = placedScene();
    const bom = data<{
      rows: Array<{
        type?: string;
        strut?: string;
        components: number;
        items: Array<{ role: string; type: string; diameter?: string; lengthMm?: number }>;
      }>;
      totals: Array<{ component: string; count: number; lengthMm: number }>;
    }>(doc, 'support_bom', {});
    const row = bom.rows[0];
    expect(row).toMatchObject({ type: 'trapeze', strut: 'P1000', components: 5 });
    expect(row?.items.map((item) => item.role)).toEqual(['strut', 'connector', 'structure', 'connector', 'structure']);
    expect(row?.items[1]).toMatchObject({ type: 'rod', diameter: '3/8' });
    expect(row?.items[0]?.lengthMm).toBeCloseTo(36 * IN, 9);
    expect(bom.totals.find((total) => total.component === 'rod 3/8')?.count).toBe(2);
    expect(bom.totals.find((total) => total.component === 'P1000')?.lengthMm).toBeCloseTo(36 * IN, 9);
    expectRefusal(doc, 'support_bom', { line: 'NOPE' }, 'HSP_LINE_UNKNOWN');
  });

  it('one deterministic front-view sheet per trapeze; selectable by id or mark', () => {
    const { doc, id, runA } = placedScene();
    const sheets = data<{ sheets: Array<{ supportId: string; mark: string; filename: string; content: string }> }>(
      doc,
      'export_support_drawing',
      {},
    );
    expect(sheets.sheets.map((sheet) => [sheet.supportId, sheet.filename])).toEqual([[id, 'TZ-0001.svg']]);
    expect(sheets.sheets[0]?.content).toContain('TRAPEZE TZ-0001  P1000 (hung)');
    expect(sheets.sheets[0]?.content).toContain('ROD L = ');
    expect(sheets.sheets[0]?.content).toContain('2 x rod 3/8');
    const again = data<{ sheets: Array<{ content: string }> }>(doc, 'export_support_drawing', { supportId: 'TZ-0001', format: 'dxf' });
    expect(again.sheets[0]?.content).toMatch(/^0\nSECTION/);
    expect(data<{ sheets: unknown[] }>(doc, 'export_support_drawing', { line: runA }).sheets.length).toBe(1);
    expect(data<{ sheets: unknown[] }>(doc, 'export_support_drawing', { supportId: id }).sheets).toHaveLength(1);
  });
});

describe('structure by reference and posted trapezes', () => {
  it('hangs from an elevation plane or a named plane: same rods as the beam', () => {
    const scene = trapezeScene(false);
    const top = PIPE_Z - 114.3 / 2;
    const viaElevation = apply(scene.doc, 'place_trapeze', {
      ...p1000Params(scene),
      reference: { kind: 'elevation', elevationMm: BEAM_UNDERSIDE },
    });
    const row = (
      data<Check>(viaElevation, 'check_supports', {}).supports[0] as unknown as { rods: Array<{ lengthMm: number; bearsOn: string }> }
    ).rods[0];
    expect(row?.lengthMm).toBeCloseTo(BEAM_UNDERSIDE - (top - 41.3), 6);
    expect(row?.bearsOn).toBe('EL 4350');
    const planed = apply(scene.doc, 'add_elevation_plane', { name: 'CEILING', elevationMm: BEAM_UNDERSIDE });
    const viaPlane = apply(planed, 'place_trapeze', { ...p1000Params(scene), reference: { kind: 'plane', plane: 'CEILING' } });
    expect(data<Check>(viaPlane, 'check_supports', {}).supports).toHaveLength(1);
    expectRefusal(
      scene.doc,
      'place_trapeze',
      { ...p1000Params(scene), reference: { kind: 'plane', plane: 'NOPE' } },
      'HSP_REFERENCE_UNKNOWN',
    );
    expectRefusal(
      scene.doc,
      'place_trapeze',
      { ...p1000Params(scene), reference: { kind: 'elevation', elevationMm: 2000 } },
      'HSP_REFERENCE_SIDE',
    );
    expectRefusal(
      scene.doc,
      'place_trapeze',
      { ...p1000Params(scene), reference: { kind: 'elevation', elevationMm: 2910 } },
      'HSP_REFERENCE_SIDE',
    );
  });

  it('a posted trapeze stands on a plane or on steel below, posts = strut underside - plate - plane', () => {
    const scene = trapezeScene(false);
    const posted = {
      ...p1000Params(scene),
      mounting: 'posted',
      structureType: 'base_plate',
      reference: { kind: 'elevation', elevationMm: 0 },
    };
    const result = ok(scene.doc, 'place_trapeze', posted);
    const rods = (result.data as { trapeze: { rods: Array<{ lengthMm: number; type: string; diameter: string }> } }).trapeze.rods;
    expect(rods[0]?.lengthMm).toBeCloseTo(PIPE_Z - 114.3 / 2 - 41.3 - 10, 6);
    expect(rods[0]).toMatchObject({ type: 'post', diameter: '1/2' });
    expect(result.summary).toContain('posts left');
    expectRefusal(scene.doc, 'place_trapeze', { ...posted, reference: { kind: 'elevation', elevationMm: 3500 } }, 'HSP_REFERENCE_SIDE');
    const onSteel = apply(scene.doc, 'add_steel_member', { start: [5000, -1000, 2500], end: [5000, 1500, 2500], profile: 'IPE300' });
    const seated = apply(onSteel, 'place_trapeze', { ...p1000Params(scene), mounting: 'posted' });
    expect(data<Check>(seated, 'check_supports', {}).supports[0]?.['loadN']).toBeCloseTo(600 * LB, 6);
    const lengths = (
      data<Check>(seated, 'check_supports', {}).supports[0] as unknown as { rods: Array<{ lengthMm: number; bearsOn: string }> }
    ).rods;
    expect(lengths[0]?.bearsOn).toContain('IPE300');
    expect(lengths[0]?.lengthMm).toBeCloseTo(PIPE_Z - 114.3 / 2 - 41.3 - 2650, 6);
  });
});

describe('derived bodies, clash, persistence, re-derivation', () => {
  it('a body and clash boxes per trapeze; the clash boxes connect to the runs and the beam', () => {
    const { doc, id, runA, runB } = placedScene();
    expect(doc.entities[`${id}/body`]?.kind).toBe('mesh');
    const bodies = externalBodies(doc).filter((body) => body.group === id);
    expect(bodies.map((body) => body.id)).toEqual([`${id}/strut`, `${id}/rod-0`, `${id}/rod-1`]);
    expect(bodies[0]?.connectedTo).toEqual([runA, runB, 'member-1', 'member-1']);
  });

  it('omits the body from saved files and re-derives it on load; the guard refuses a direct edit', () => {
    const { doc, id } = placedScene();
    expect([...supportsDocument.derivedEntityIds(doc)]).toEqual([`${id}/body`]);
    const saved = serializeDocument(doc);
    expect(JSON.parse(saved).document.entities[`${id}/body`]).toBeUndefined();
    const loaded = deserializeDocument(saved);
    expect(loaded.entities[`${id}/body`]).toEqual(doc.entities[`${id}/body`]);
    expect(getSupports(loaded).trapezes).toEqual(getSupports(doc).trapezes);
    const edited = { ...doc, entities: { ...doc.entities, [`${id}/body`]: { ...doc.entities[`${id}/body`], name: 'x' } as never } };
    expect(supportsDerivationGuard.check(doc, edited, 'test')).toContain('read-only');
    expect(execute(doc, 'set_entity_name', { id: `${id}/body`, name: 'x' }).summary).toMatch(/read-only|rejected|derived/);
  });

  it('a trapeze that no longer resolves is reported by name and loses its body, sheet and BOM row', () => {
    const { doc, id } = placedScene();
    const gone = apply(doc, 'delete_building_element', { elementIds: ['member-1'] });
    expect(gone.entities[`${id}/body`]).toBeUndefined();
    const check = data<Check>(gone, 'check_supports', {});
    expect(check.findings.map((finding) => finding.code)).toEqual(['HSP_NO_STEEL']);
    expect(data<{ skipped: Array<{ supportId: string }> }>(gone, 'export_support_drawing', {}).skipped.map((row) => row.supportId)).toEqual(
      [id],
    );
    expect(data<{ rows: unknown[] }>(gone, 'support_bom', {}).rows).toEqual([]);
    expect(
      data<{ trapezes: Array<{ note: string }> }>(gone, 'support_loads', { source: 'weight', contents: 'water' }).trapezes[0]?.note,
    ).toContain('HSP_NO_STEEL');
    expect(externalBodies(gone).filter((body) => body.group === id)).toEqual([]);
  });

  it('validates the slice: old files, bad ids, memberId with reference, shapes', () => {
    const { doc, id } = placedScene();
    const good = getSupports(doc);
    expect(supportsErrors(good)).toEqual([]);
    const trapeze = good.trapezes[id] as NonNullable<(typeof good.trapezes)[string]>;
    const withTrapeze = (change: Record<string, unknown>): unknown => ({ ...good, trapezes: { [id]: { ...trapeze, ...change } } });
    expect(supportsErrors(withTrapeze({ id: 'x' }))).not.toEqual([]);
    expect(supportsErrors(withTrapeze({ memberId: 'a', reference: { kind: 'elevation', elevationMm: 1 } }))).toEqual([
      `systems.supports.trapezes.${id}: memberId and reference are exclusive`,
    ]);
    expect(supportsErrors(withTrapeze({ spanMm: 0 }))).not.toEqual([]);
    expect(supportsErrors(withTrapeze({ services: [] }))).not.toEqual([]);
    expect(supportsErrors({ ...good, trapezeOrder: [] })).toEqual([`systems.supports.trapezeOrder: ${id} is missing`]);
    const { trapezes: _ignored, trapezeOrder: _order, ...old } = good;
    expect(supportsErrors(old)).toEqual([]);
    expect(TOOLSETS.supports).toContain('place_trapeze');
  });
});
