/** Systems 02 ELC (S3P-M3): containment specs, route_containment (bends, partitions, tiers), convert_cable_tray, delete_containment_run, derived bodies. */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { FILL_RULES, PULLING_RULES, conduitFillLimit } from '@aec/systems/electrical/rules/ruleSets';
import { getElectrical } from '@aec/systems/electrical/model';
import { apply, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../../helpers/expectNoOp';
import { CONDUIT_SPEC, LADDER_SPEC, equipmentDoc, run, trayDoc, withSpec } from './fixtures';

const route = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  specId: 'LADDER-300',
  type: 'ladder',
  widthMm: 300,
  segregation: 'lv_power',
  from: { point: [0, 0, 4000] },
  legs: [
    { direction: '+X', length: 5000 },
    { direction: '+Y', length: 4000 },
  ],
  ...overrides,
});

describe('import_containment_spec / approve_containment_spec', () => {
  it('stores a spec with its fill limit and source, then reports an identical re-import as a no-op', () => {
    const doc = withSpec(createEmptyDocument());
    const spec = getElectrical(doc).specs['LADDER-300']!;
    expect(spec).toMatchObject({ status: 'approved', fillLimit: 0.4, fittings: ['bend'], conduitSizes: [] });
    expect(getElectrical(doc).specOrder).toEqual(['LADDER-300']);
    expectNoOp(execute(doc, 'import_containment_spec', { spec: LADDER_SPEC }), doc, 'already imported');
  });

  it('refuses malformed specs with ELC_SPEC_INVALID naming the field', () => {
    const doc = createEmptyDocument();
    expectRefusal(doc, 'import_containment_spec', { spec: { ...LADDER_SPEC, trayTypes: ['ladder'] } }, 'ELC_SPEC_INVALID');
    expectRefusal(doc, 'import_containment_spec', { spec: { ...LADDER_SPEC, widthsMm: [] } }, 'ELC_SPEC_INVALID', 'widthsMm');
    expectRefusal(
      doc,
      'import_containment_spec',
      { spec: { ...LADDER_SPEC, fillLimitSource: undefined } },
      'ELC_SPEC_INVALID',
      'fillLimitSource',
    );
    expectRefusal(doc, 'import_containment_spec', { spec: { ...CONDUIT_SPEC, conduitSizes: [] } }, 'ELC_SPEC_INVALID', 'conduitSizes');
    expectRefusal(doc, 'import_containment_spec', { spec: { ...LADDER_SPEC, id: 'bad id' } }, 'ELC_SPEC_INVALID');
  });

  it('refuses other content under an existing id unless replace is given', () => {
    const doc = withSpec(createEmptyDocument());
    const changed = { ...LADDER_SPEC, verticalBendRadiusMm: 450 };
    expectRefusal(doc, 'import_containment_spec', { spec: changed }, 'ELC_SPEC_INVALID', 'spec.id');
    const replaced = apply(doc, 'import_containment_spec', { spec: changed, replace: true });
    expect(getElectrical(replaced).specs['LADDER-300']?.verticalBendRadiusMm).toBe(450);
    expect(getElectrical(replaced).specOrder).toEqual(['LADDER-300']);
  });

  it('approves a draft with a recorded reason; unknown spec, empty reason and a second approval are refused / no-ops', () => {
    const draft = apply(createEmptyDocument(), 'import_containment_spec', { spec: { ...LADDER_SPEC, status: undefined } });
    expect(getElectrical(draft).specs['LADDER-300']?.status).toBe('draft');
    expectRefusal(draft, 'approve_containment_spec', { specId: 'NOPE', reason: 'x' }, 'ELC_SPEC_UNKNOWN');
    expectRefusal(draft, 'approve_containment_spec', { specId: 'LADDER-300', reason: '  ' }, 'ELC_SPEC_INVALID', 'reason');
    const approved = apply(draft, 'approve_containment_spec', { specId: 'LADDER-300', reason: 'reviewed 2026-12-01' });
    expect(getElectrical(approved).specs['LADDER-300']).toMatchObject({ status: 'approved', approvalReason: 'reviewed 2026-12-01' });
    expectNoOp(execute(approved, 'approve_containment_spec', { specId: 'LADDER-300', reason: 'again' }), approved, 'already approved');
  });

  it('is pure', () => {
    const doc = createEmptyDocument();
    expectPure(doc, () => execute(doc, 'import_containment_spec', { spec: LADDER_SPEC }));
  });
});

describe('bundled rule sets', () => {
  const rulesets = path.resolve(__dirname, '../../../../docs/systems/02-electrical/validation/data/rulesets');
  const read = (file: string): Record<string, { value: unknown; source: string; grade: string }> =>
    (
      JSON.parse(readFileSync(path.join(rulesets, file), 'utf8')) as {
        values: Record<string, { value: unknown; source: string; grade: string }>;
      }
    ).values;

  it('equal the docs rule-set files value, source and grade (TR-ELC-09)', () => {
    const fill = read('fill_rules.json');
    for (const [key, rule] of Object.entries(FILL_RULES))
      expect(fill[key], key).toMatchObject({ value: rule.value, source: rule.source, grade: rule.grade });
    const pulling = read('pulling.json');
    for (const [key, rule] of Object.entries(PULLING_RULES))
      expect(pulling[key], key).toMatchObject({ value: rule.value, source: rule.source, grade: rule.grade });
  });

  it('picks the NEC conduit limit by conductor count', () => {
    expect([1, 2, 3, 7].map((n) => conduitFillLimit(n).limit)).toEqual([0.53, 0.31, 0.4, 0.4]);
  });
});

describe('route_containment', () => {
  it('routes the SC-S3P-02 ladder: two segments, one 90 degree horizontal bend of the spec radius, read-only bodies', () => {
    const doc = trayDoc();
    const placed = run(doc);
    expect(placed).toMatchObject({ type: 'ladder', widthMm: 300, classes: ['lv_power'], start: [0, 0, 4000] });
    expect(placed.entityIds).toEqual([`${placed.id}/seg-0`, `${placed.id}/seg-1`, `${placed.id}/bend-1`]);
    for (const id of placed.entityIds) {
      expect(doc.entities[id]?.kind).toBe('mesh');
      expect(doc.order).toContain(id);
    }
    expect(doc.layers['layer-electrical-containment']).toBeDefined();
    const result = ok(doc, 'check_electrical', {});
    expect(result.summary).toContain('no findings');
  });

  it('reports the bend plane and radius per turn, and takes the vertical radius for vertical turns', () => {
    const doc = withSpec(equipmentDoc(), { ...LADDER_SPEC, horizontalBendRadiusMm: 300, verticalBendRadiusMm: 600 });
    const result = ok(
      doc,
      'route_containment',
      route({
        legs: [
          { direction: '+X', length: 5000 },
          { direction: '+Z', length: 3000 },
          { direction: '+Y', length: 4000 },
        ],
      }),
    );
    const bends = (result.data as { bends: Array<{ plane: string; radiusMm: number; angleDeg: number }> }).bends;
    expect(bends.map((bend) => [bend.plane, bend.radiusMm])).toEqual([
      ['vertical', 600],
      ['vertical', 600],
    ]);
    const flat = ok(doc, 'route_containment', route());
    expect((flat.data as { bends: Array<{ plane: string; radiusMm: number }> }).bends).toEqual([
      expect.objectContaining({ plane: 'horizontal', radiusMm: 300 }),
    ]);
  });

  it('refuses a turn the spec has no bend for (ELC_NO_FITTING) and a leg shorter than its tangents (ELC_ROUTE_INVALID)', () => {
    const noRadius = withSpec(equipmentDoc(), { ...LADDER_SPEC, horizontalBendRadiusMm: undefined });
    expectRefusal(noRadius, 'route_containment', route(), 'ELC_NO_FITTING');
    const noBend = withSpec(equipmentDoc(), { ...LADDER_SPEC, fittings: [] });
    expectRefusal(noBend, 'route_containment', route(), 'ELC_NO_FITTING');
    const doc = withSpec(equipmentDoc());
    expectRefusal(
      doc,
      'route_containment',
      route({
        legs: [
          { direction: '+X', length: 200 },
          { direction: '+Y', length: 4000 },
        ],
      }),
      'ELC_ROUTE_INVALID',
      'legs',
    );
    expectRefusal(
      doc,
      'route_containment',
      route({
        legs: [
          { direction: '+X', length: 2000 },
          { direction: '-X', length: 2000 },
        ],
      }),
      'ELC_ROUTE_INVALID',
    );
    expectRefusal(doc, 'route_containment', route({ legs: [{ direction: '+X', length: 0 }] }), 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'route_containment', route({ legs: [] }), 'ELC_ROUTE_INVALID', 'legs');
  });

  it('checks type, width, conduit size, barriers / classes, direction and start against the spec', () => {
    const doc = withSpec(withSpec(equipmentDoc()), CONDUIT_SPEC);
    expectRefusal(doc, 'route_containment', route({ widthMm: 275 }), 'ELC_ROUTE_INVALID', 'type');
    expectRefusal(doc, 'route_containment', route({ type: 'conduit', size: '2' }), 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'route_containment', route({ specId: 'EMT', type: 'ladder' }), 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'route_containment', route({ specId: 'NOPE' }), 'ELC_SPEC_UNKNOWN');
    expectRefusal(doc, 'route_containment', route({ segregation: undefined }), 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'route_containment', route({ barriers: [300], classes: ['lv_power', 'data'] }), 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'route_containment', route({ barriers: [150, 100], classes: ['lv_power', 'data', 'control'] }), 'ELC_ROUTE_INVALID');
    expectRefusal(
      doc,
      'route_containment',
      route({ from: { point: [0, 0, 4000], direction: [0, 1, 0] } }),
      'ELC_ROUTE_INVALID',
      'legs.0.direction',
    );
    expectRefusal(doc, 'route_containment', route({ from: { direction: [1, 0, 0] } }), 'ELC_ROUTE_INVALID', 'from');
    expectRefusal(doc, 'route_containment', route({ from: { point: [0, 0, 0], direction: [0, 0, 0] } }), 'ELC_ROUTE_INVALID', 'from');
    expectRefusal(doc, 'route_containment', route({ from: { port: 'MCC-1:N9' } }), 'ELC_ROUTE_INVALID', 'from');
  });

  it('refuses a non-mm document', () => {
    const doc = withSpec(apply(equipmentDoc(), 'set_units', { units: 'm' }));
    expectRefusal(doc, 'route_containment', route(), 'ELC_UNITS_UNSUPPORTED');
  });

  it('partitions a run with barriers (n + 1 classes) and rejects a wrong class count', () => {
    const doc = withSpec(equipmentDoc());
    const result = apply(
      doc,
      'route_containment',
      route({ segregation: undefined, barriers: [100, 200], classes: ['lv_power', 'control', 'data'] }),
    );
    expect(run(result)).toMatchObject({ barriers: [100, 200], classes: ['lv_power', 'control', 'data'] });
  });

  it('stacks tiers as separate runs offset by the pitch; vertical legs cannot be tiered', () => {
    const doc = withSpec(equipmentDoc());
    const tiered = apply(doc, 'route_containment', route({ tiers: { count: 3, pitchMm: 400 } }));
    const runs = getElectrical(tiered).runOrder.map((id) => getElectrical(tiered).runs[id]!);
    expect(runs.map((r) => r.start[2])).toEqual([4000, 4400, 4800]);
    expect(runs.map((r) => r.tierOf)).toEqual([undefined, runs[0]!.id, runs[0]!.id]);
    expectRefusal(
      doc,
      'route_containment',
      route({ tiers: { count: 2, pitchMm: 400 }, legs: [{ direction: '+Z', length: 3000 }] }),
      'ELC_TIERS_UNSUPPORTED',
    );
    expectRefusal(doc, 'route_containment', route({ tiers: { count: 2, pitchMm: 0 } }), 'ELC_ROUTE_INVALID', 'tiers');
  });

  it('routes a conduit run (circular body from the conduit size)', () => {
    const doc = withSpec(withSpec(equipmentDoc()), CONDUIT_SPEC);
    const conduit = apply(doc, 'route_containment', route({ specId: 'EMT', type: 'conduit', size: '1', widthMm: undefined }));
    expect(run(conduit)).toMatchObject({ type: 'conduit', size: '1' });
    expect(run(conduit).entityIds).toHaveLength(3);
  });

  it('starts at an equipment nozzle port, along its direction', () => {
    const nozzle = apply(equipmentDoc(), 'add_nozzle', {
      equipment: 'MCC-1',
      mark: 'N1',
      dn: 100,
      rating: 'CL150',
      facing: 'RF',
      location: { on: 'free', position: [0, 0, 2200], direction: [0, 0, 1] },
      projection: 150,
    });
    const doc = withSpec(nozzle);
    const routed = apply(
      doc,
      'route_containment',
      route({
        from: { port: 'MCC-1:N1' },
        legs: [
          { direction: '+Z', length: 1500 },
          { direction: '+X', length: 4000 },
        ],
      }),
    );
    expect(run(routed).start).toEqual([0, 0, 2200]);
    expectRefusal(
      doc,
      'route_containment',
      route({ from: { port: 'MCC-1:N1' }, legs: [{ direction: '+X', length: 4000 }] }),
      'ELC_ROUTE_INVALID',
      'legs.0.direction',
    );
  });

  it('is pure and deterministic (a second run of the same step gives the same ids)', () => {
    const doc = withSpec(equipmentDoc());
    expectPure(doc, () => execute(doc, 'route_containment', route()));
    const [a, b] = [execute(doc, 'route_containment', route()), execute(doc, 'route_containment', route())];
    expect(a.document.entities).toEqual(b.document.entities);
  });

  it('refuses direct edits of the derived bodies (guard) and re-derives the bodies after a spec edit', () => {
    const doc = trayDoc();
    const id = run(doc).entityIds[0]!;
    const edited = execute(doc, 'delete_entities', { ids: [id] });
    expect(edited.rejected).toBe(true);
    expect(edited.summary).toContain('derived geometry');
    const respec = execute(doc, 'import_containment_spec', { spec: { ...LADDER_SPEC, horizontalBendRadiusMm: 600 }, replace: true });
    expect(respec.rejected).toBeUndefined();
    expect(respec.document.entities[`${run(doc).id}/bend-1`]).not.toEqual(doc.entities[`${run(doc).id}/bend-1`]);
    const broken = execute(doc, 'import_containment_spec', { spec: { ...LADDER_SPEC, horizontalBendRadiusMm: undefined }, replace: true });
    expect(getElectrical(broken.document).runs[run(doc).id]?.broken?.code).toBe('ELC_NO_FITTING');
    expect(broken.document.entities[`${run(doc).id}/seg-0`]).toBeUndefined();
    expect(broken.summary).toContain('now broken');
  });
});

describe('convert_cable_tray / delete_containment_run', () => {
  const legacy = (): ReturnType<typeof createEmptyDocument> => {
    let doc = withSpec(equipmentDoc());
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [0, 0, 4000],
        [5000, 0, 4000],
        [5000, 4000, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    return apply(doc, 'add_cable_tray', {
      points: [
        [0, 5000, 3000],
        [3000, 5000, 3000],
      ],
      width: 275,
      system: 'data',
    });
  };

  it('converts legacy trays to runs keeping the map, skips converted ones, refuses a width the spec lacks', () => {
    const doc = legacy();
    expectRefusal(doc, 'convert_cable_tray', { specId: 'LADDER-300', all: true, segregation: 'lv_power' }, 'ELC_CONVERT_NO_SIZE');
    const converted = apply(doc, 'convert_cable_tray', {
      specId: 'LADDER-300',
      elementIds: ['tray-1'],
      classBySystem: { power: 'lv_power' },
    });
    const slice = getElectrical(converted);
    expect(slice.converted['tray-1']).toHaveLength(1);
    expect(slice.runs[slice.runOrder[0]!]).toMatchObject({ type: 'tray', widthMm: 300, classes: ['lv_power'] });
    expect(slice.runs[slice.runOrder[0]!]!.legs).toHaveLength(2);
    expect(Object.keys(converted.building?.elements ?? {})).toContain('tray-1');
    const again = execute(converted, 'convert_cable_tray', { specId: 'LADDER-300', elementIds: ['tray-1'], segregation: 'lv_power' });
    expectNoOp(again, converted, 'nothing to convert');
  });

  it('refuses unknown spec / element, a missing class, no selection and a non-mm document', () => {
    const doc = legacy();
    expectRefusal(doc, 'convert_cable_tray', { specId: 'X', all: true }, 'ELC_SPEC_UNKNOWN');
    expectRefusal(
      doc,
      'convert_cable_tray',
      { specId: 'LADDER-300', elementIds: ['tray-9'], segregation: 'lv_power' },
      'ELC_ROUTE_INVALID',
    );
    expectRefusal(doc, 'convert_cable_tray', { specId: 'LADDER-300', elementIds: ['tray-1'] }, 'ELC_ROUTE_INVALID');
    expectRefusal(doc, 'convert_cable_tray', { specId: 'LADDER-300' }, 'ELC_ROUTE_INVALID');
    expectRefusal(
      apply(doc, 'set_units', { units: 'm' }),
      'convert_cable_tray',
      { specId: 'LADDER-300', all: true },
      'ELC_UNITS_UNSUPPORTED',
    );
    const noRadius = apply(doc, 'import_containment_spec', { spec: { ...LADDER_SPEC, horizontalBendRadiusMm: undefined }, replace: true });
    expectRefusal(
      noRadius,
      'convert_cable_tray',
      { specId: 'LADDER-300', elementIds: ['tray-1'], segregation: 'lv_power' },
      'ELC_NO_FITTING',
    );
  });

  it('deletes a run with its tiers and bodies; unknown run is refused; the conversion map forgets it', () => {
    const doc = withSpec(equipmentDoc());
    const tiered = apply(doc, 'route_containment', route({ tiers: { count: 2, pitchMm: 400 } }));
    const first = getElectrical(tiered).runOrder[0]!;
    const removed = apply(tiered, 'delete_containment_run', { runId: first });
    expect(getElectrical(removed).runOrder).toEqual([]);
    expect(Object.keys(removed.entities).filter((id) => id.includes('/'))).toEqual([]);
    expectRefusal(removed, 'delete_containment_run', { runId: first }, 'ELC_ROUTE_INVALID');
    const converted = apply(legacy(), 'convert_cable_tray', { specId: 'LADDER-300', elementIds: ['tray-1'], segregation: 'lv_power' });
    const gone = apply(converted, 'delete_containment_run', { runId: getElectrical(converted).runOrder[0]! });
    expect(getElectrical(gone).converted).toEqual({});
  });
});

describe('purity of the remaining commands', () => {
  it('approve_containment_spec, convert_cable_tray, delete_containment_run and cable_schedule leave their input untouched', () => {
    const draft = apply(createEmptyDocument(), 'import_containment_spec', { spec: { ...LADDER_SPEC, status: undefined } });
    expectPure(draft, () => execute(draft, 'approve_containment_spec', { specId: 'LADDER-300', reason: 'reviewed' }));
    const legacy = apply(withSpec(equipmentDoc()), 'add_cable_tray', {
      points: [
        [0, 0, 4000],
        [5000, 0, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    expectPure(legacy, () => execute(legacy, 'convert_cable_tray', { specId: 'LADDER-300', all: true, segregation: 'lv_power' }));
    const doc = trayDoc();
    expectPure(doc, () => execute(doc, 'delete_containment_run', { runId: run(doc).id }));
    expectPure(doc, () => execute(doc, 'cable_schedule', { allowanceMm: 1500 }));
  });
});
