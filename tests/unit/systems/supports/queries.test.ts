/** Gap 12 S3P-M5: support_loads (weight, insulation, stress), check_supports, support_bom, export_support_drawing, clash bodies, persistence and the guard. */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { externalBodies } from '@aec/industrial/clash/clashSources';
import { supportsDerivationGuard, supportsDocument } from '@aec/systems/supports/document';
import { getSupports } from '@aec/systems/supports/model';
import { supportsErrors } from '@aec/systems/supports/validate';
import { stressLoad } from '@aec/systems/supports/loads';
import { resolveSupport } from '@aec/systems/supports/resolve';
import { TOOLSETS } from '@protocol/toolsets';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { HANGERS, placed, supportScene } from './fixtures';

const hung = (): CadDocument => apply(supportScene(), 'place_supports', HANGERS);

interface Loads {
  supports: Array<{ mark: string; loadN: number | null; spanM: number; momentNm?: number; note?: string }>;
}

describe('support_loads', () => {
  it('tributary weight loads (empty, water, density), refusals', () => {
    const doc = hung();
    const water = data<Loads>(doc, 'support_loads', { line: HANGERS.line, source: 'weight', contents: 'water' }).supports;
    expect(water.map((row) => row.spanM)).toEqual([4, 4, 6.6]);
    expect(water[0]?.loadN).toBeCloseTo(952.17, 2);
    const empty = data<Loads>(doc, 'support_loads', { source: 'weight', contents: 'empty' }).supports;
    expectRefusal(doc, 'support_loads', { source: 'weight' }, 'HSP_LOAD_INPUT');
    expect(empty[0]?.loadN).toBeCloseTo(16.0755 * 4 * 9.80665, 2);
    const oil = data<Loads>(doc, 'support_loads', { source: 'weight', contents: { densityKgM3: 800 } }).supports;
    expect(oil[0]?.loadN).toBeLessThan(water[0]?.loadN as number);
    expectRefusal(doc, 'support_loads', { line: 'NOPE', source: 'weight', contents: 'water' }, 'HSP_LINE_UNKNOWN');
    expectRefusal(doc, 'support_loads', { source: 'stress' }, 'HSP_LOAD_INPUT');
    const stress = data<Loads>(doc, 'support_loads', { source: 'stress', modelId: 'NONE' }).supports;
    expect(stress[0]?.note).toContain('no recorded results');
  });

  it('reads a recorded stress reaction through the support map', () => {
    const doc = hung();
    const resolved = resolveSupport(doc, placed(doc)[0] as never);
    if (!resolved.ok) throw new Error(resolved.reason);
    const recorded = {
      ...doc,
      plant: {
        ...doc.plant,
        stress: {
          modelOrder: ['M'],
          models: {
            M: {
              recorded: {
                supportLoads: [{ nodeId: 'N1', supportIds: ['ps-1'], case: 'SUS', forceN: [0, 0, -1200], momentNmm: [0, 0, 0] }],
              },
            },
          },
        },
      },
    } as unknown as CadDocument;
    expect(stressLoad(recorded, resolved, 4, 'M', 'ps-1', undefined).loadN).toBe(1200);
    expect(stressLoad(recorded, resolved, 4, 'M', 'ps-1', 'OPE').note).toContain('no recorded load');
    expect(stressLoad(recorded, resolved, 4, 'M', undefined, undefined).note).toContain('not mapped');
    const rows = data<Loads>(recorded, 'support_loads', {
      source: 'stress',
      modelId: 'M',
      stressSupportIds: { 'HS-0001': 'ps-1' },
    }).supports;
    expect(rows[0]?.loadN).toBe(1200);
  });

  it('an insulated line needs an insulation density; a trunnion adds its moment', () => {
    const doc = apply(
      supportScene(12, (actions) => {
        const line = actions[6]?.params as Record<string, unknown>;
        line['insulation'] = { code: 'H', thickness: 50 };
        const catalog = actions[11]?.params?.['catalog'] as { components: Array<Record<string, unknown>> };
        catalog.components.push({ type: 'trunnion', leverMm: 500, heightMm: 60, ratedLoadN: 20000, source: 'maker' });
        actions.push({
          command: 'define_support_assembly',
          params: {
            id: 'TR',
            slots: [
              { role: 'pipe', componentType: 'trunnion' },
              { role: 'connector', componentType: 'rod' },
              { role: 'structure', componentType: 'beam_clamp' },
            ],
            restraint: 'hanger',
          },
        });
      }),
      'place_supports',
      { ...HANGERS, line: 'line-7.1', assemblyId: 'TR' },
    );
    const missing = data<Loads>(doc, 'support_loads', { source: 'weight', contents: 'empty' }).supports;
    expect(missing[0]).toMatchObject({ loadN: null, note: expect.stringContaining('insulationDensityKgM3') });
    const rows = data<Loads>(doc, 'support_loads', { source: 'weight', contents: 'water', insulationDensityKgM3: 120 }).supports;
    expect(rows[0]?.momentNm).toBeCloseTo((rows[0]?.loadN as number) * 0.5, 9);
    expect(data<{ counts: { byCode: Record<string, number> } }>(doc, 'check_supports', {}).counts.byCode['HSP_LOAD_UNKNOWN']).toBe(3);
  });
});

describe('check_supports', () => {
  it('passes at water weight, flags overload and unverified ratings', () => {
    const doc = hung();
    expect(data<{ counts: { total: number } }>(doc, 'check_supports', { line: HANGERS.line }).counts.total).toBe(0);
    const heavy = data<{ findings: Array<{ code: string }>; counts: { byCode: Record<string, number> } }>(doc, 'check_supports', {
      contents: { densityKgM3: 60000 },
    });
    expect(heavy.counts.byCode['HSP_OVERLOADED']).toBeGreaterThanOrEqual(3);
    const unsourced = apply(
      supportScene(12, (actions) => {
        const catalog = actions[11]?.params?.['catalog'] as { components: Array<Record<string, unknown>> };
        delete catalog.components[1]?.['source'];
      }),
      'place_supports',
      HANGERS,
    );
    expect(
      data<{ counts: { byCode: Record<string, number> } }>(unsourced, 'check_supports', {}).counts.byCode['HSP_UNVERIFIED_RATING'],
    ).toBe(3);
    expectRefusal(doc, 'check_supports', { line: 'NOPE' }, 'HSP_LINE_UNKNOWN');
    const todo = data<{ counts: { byProvider: Record<string, number> } }>(unsourced, 'todo_list', { disciplines: ['supports'] });
    expect(todo.counts.byProvider['check_supports']).toBe(3);
  });
});

describe('support_bom and export_support_drawing', () => {
  it('BOM rows per support with the rod length, totals by component', () => {
    const bom = data<{
      rows: Array<{ components: number; items: Array<{ role: string; lengthMm?: number }> }>;
      totals: Array<{ component: string; count: number; lengthMm: number }>;
    }>(hung(), 'support_bom', { line: HANGERS.line });
    expect(bom.rows).toHaveLength(3);
    expect(bom.rows[0]?.items.find((item) => item.role === 'connector')?.lengthMm).toBeCloseTo(652.85, 6);
    expect(bom.totals).toEqual([
      { component: 'pipe_clamp', count: 3, lengthMm: 0 },
      { component: 'rod M10', count: 3, lengthMm: expect.closeTo(3 * 652.85, 6) },
      { component: 'beam_clamp', count: 3, lengthMm: 0 },
    ]);
    expectRefusal(hung(), 'support_bom', { line: 'NOPE' }, 'HSP_LINE_UNKNOWN');
  });

  it('one deterministic sheet per support, SVG or DXF; a support that no longer resolves is skipped', () => {
    const doc = hung();
    const svg = data<{ sheets: Array<{ content: string; filename: string; scale: number }> }>(doc, 'export_support_drawing', {});
    expect(svg.sheets.map((sheet) => sheet.filename)).toEqual(['HS-0001.svg', 'HS-0002.svg', 'HS-0003.svg']);
    expect(svg.sheets[0]?.content).toContain('BOS EL +5000 IPE300 SB1');
    expect(svg.sheets[0]?.content).toContain('CL EL +4200');
    expect(data<{ sheets: Array<{ content: string }> }>(doc, 'export_support_drawing', {}).sheets[0]?.content).toBe(svg.sheets[0]?.content);
    const dxf = data<{ sheets: Array<{ content: string }> }>(doc, 'export_support_drawing', { supportId: 'HS-0002', format: 'dxf' });
    expect(dxf.sheets).toHaveLength(1);
    expect(dxf.sheets[0]?.content).toMatch(/^0\nSECTION\n2\nENTITIES/);
    expect(dxf.sheets[0]?.content).toContain('CIRCLE');
    expect(data<{ sheets: unknown[] }>(doc, 'export_support_drawing', { line: HANGERS.line }).sheets).toHaveLength(3);
    expectRefusal(doc, 'export_support_drawing', { supportId: 'NOPE' }, 'HSP_SUPPORT_UNKNOWN');
    expectRefusal(doc, 'export_support_drawing', { line: 'NOPE' }, 'HSP_LINE_UNKNOWN');
    const gone = apply(doc, 'delete_building_element', { elementIds: ['member-1'] });
    expect(data<{ skipped: unknown[] }>(gone, 'export_support_drawing', {}).skipped).toHaveLength(1);
  });

  it('draws a rest from below', () => {
    const doc = apply(
      supportScene(12, (actions) => {
        actions.push(
          { command: 'add_steel_member', params: { start: [-1500, 2800, 3500], end: [1500, 2800, 3500], profile: 'IPE300' } },
          {
            command: 'import_support_catalog',
            params: { catalog: { id: 'rest', components: [{ type: 'shoe', heightMm: 100, ratedLoadN: 8000, source: 'maker' }] } },
          },
          {
            command: 'define_support_assembly',
            params: {
              id: 'SHOE',
              slots: [
                { role: 'pipe', componentType: 'shoe' },
                { role: 'structure', componentType: 'shoe' },
              ],
              restraint: 'rest',
            },
          },
        );
      }),
      'place_supports',
      { line: HANGERS.line, assemblyId: 'SHOE', at: [{ leg: 1, distance: 2800 }] },
    );
    const sheet = data<{ sheets: Array<{ content: string }> }>(doc, 'export_support_drawing', {}).sheets[0]?.content;
    expect(sheet).toContain('TOS EL +3650');
    expect(sheet).toContain('LEG L = ');
  });
});

describe('clash, persistence, guard', () => {
  it('clash bodies per support part, connected to the run and the member', () => {
    const doc = hung();
    const id = placed(doc)[0]?.id as string;
    const bodies = externalBodies(doc).filter((body) => body.group === id);
    expect(bodies.map((body) => body.id)).toEqual([`${id}/pipe-part`, `${id}/connector`, `${id}/structure-part`]);
    expect(bodies[0]?.connectedTo).toEqual(['run-8.1', 'member-1']);
  });

  it('omits bodies from saved files and re-derives them; rejects malformed slices', () => {
    const doc = hung();
    const ids = [...supportsDocument.derivedEntityIds(doc)];
    expect(ids).toHaveLength(3);
    const saved = serializeDocument(doc);
    for (const id of ids) expect(JSON.parse(saved).document.entities[id]).toBeUndefined();
    const loaded = deserializeDocument(saved);
    for (const id of ids) expect(loaded.entities[id]).toEqual(doc.entities[id]);
    const good = getSupports(doc);
    expect(supportsErrors(good)).toEqual([]);
    expect(supportsErrors(undefined)).toEqual([]);
    expect(supportsErrors({ ...good, version: 2 })).not.toEqual([]);
    const [first] = good.supportOrder as [string];
    expect(
      supportsErrors({ ...good, supports: { ...good.supports, [first]: { ...good.supports[first], assemblyId: 'NOPE' } } }),
    ).toHaveLength(1);
    expect(supportsErrors({ ...good, supports: { x: { ...good.supports[first], id: 'x' } }, supportOrder: ['x'] })).toEqual([
      'systems.supports.supports.x: support ids start with hsup-',
    ]);
    expect(supportsErrors({ ...good, assemblyOrder: [] })).toEqual(['systems.supports.assemblyOrder: RH-1 is missing']);
    const raw = JSON.parse(saved) as { document: Record<string, unknown> };
    const broken = { ...raw.document, systems: { supports: { version: 9 } } };
    expect(supportsDocument.restore(broken)).toBe(broken);
    expect(TOOLSETS.supports).toContain('place_supports');
  });

  it('refuses a direct edit of a support body', () => {
    const doc = hung();
    const [id] = [...supportsDocument.derivedEntityIds(doc)] as [string];
    const edited = { ...doc, entities: { ...doc.entities, [id]: { ...doc.entities[id], name: 'x' } as never } };
    expect(supportsDerivationGuard.check(doc, edited, 'test')).toContain('read-only');
    expect(supportsDerivationGuard.check(doc, doc, 'test')).toBeNull();
    expect(execute(doc, 'set_entity_name', { id, name: 'x' }).summary).toMatch(/read-only|rejected|derived/);
  });
});
