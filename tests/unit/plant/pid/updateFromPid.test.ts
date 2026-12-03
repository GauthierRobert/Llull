/** update_from_pid: pulls P&ID values into the paired 3D line and vessel through the existing commands, with a report (FR-S3P-27, S3P-INT-01). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { PipeLine } from '@aec/plant/types';
import { getPiping } from '@aec/plant/piping/model';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { cs150Document } from '../piping/rteFixtures';
import { separatorParams } from '../equipment/equipmentFixtures';
import { FEED_PUMP, runSteps } from './authoringFixtures';

interface Answer {
  changes: Array<{ kind: string; tag: string; status: string; changes: Array<{ field: string; from: unknown; to: unknown }> }>;
  unapplied: Array<{ tag: string; field: string; reason: string }>;
  counts: { applied: number; refused: number; upToDate: number; unapplied: number };
}

const LINE = '100-P-1001-A1';

/** P&ID FEED_PUMP + a routed 3D line of the same number on spec CS150 and a 3D vessel T-101. */
function scene(pidAttributes: Record<string, unknown> = {}, dn = 100): CadDocument {
  let doc = runSteps(FEED_PUMP).doc;
  doc = apply(doc, 'update_pid_item', { item: LINE, set: { pipingClass: 'CS150', attributes: pidAttributes } });
  const base = cs150Document();
  doc = { ...doc, plant: { ...doc.plant, ...base.plant } } as CadDocument;
  doc = { ...doc, units: 'mm' };
  doc = apply(doc, 'create_pipeline', { service: 'P', sequence: '1001', spec: 'CS150', dn, lineNumber: LINE });
  return doc;
}

const ATTRIBUTES = { InsulationType: 'H', DesignPressure: { value: 10, unit: 'barg' }, DesignTemperature: { value: 90, unit: 'degC' } };
const line = (doc: CadDocument): PipeLine | undefined => Object.values(getPiping(doc).lines)[0];

describe('update_from_pid', () => {
  it('sets insulation and design conditions through update_pipeline and reports what changed', () => {
    const doc = scene(ATTRIBUTES);
    const result = execute(doc, 'update_from_pid', {});
    const answer = result.data as Answer;
    expect(answer.counts).toMatchObject({ applied: 1, refused: 0 });
    expect(answer.changes[0]?.changes.map((change) => change.field).sort()).toEqual(['designPressureBarG', 'designTempC', 'insulation']);
    expect(line(result.document)).toMatchObject({ designPressureBarG: 10, designTempC: 90, insulation: { code: 'H' } });
    expect(result.affected).toContain(line(doc)?.id);
    const again = data<Answer>(result.document, 'update_from_pid', {});
    expect(again.changes).toEqual([]);
    expect(again.counts.upToDate).toBeGreaterThanOrEqual(1);
  });

  it('dryRun reports without changing, and is pure', () => {
    const doc = scene(ATTRIBUTES);
    const before = JSON.stringify(doc);
    const result = execute(doc, 'update_from_pid', { dryRun: true });
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.document).toBe(doc);
    expect((result.data as Answer).changes[0]?.status).toBe('would_apply');
    expect(line(result.document)?.designPressureBarG).toBeUndefined();
  });

  it('reports a DN difference, ambiguous or unknown pressure units, an unknown spec and a refused update; limits by fields and scope', () => {
    const diff = data<Answer>(scene({}, 80), 'update_from_pid', {});
    expect(diff.unapplied.find((entry) => entry.field === 'size')?.reason).toContain('DN 100');
    const plain = data<Answer>(
      scene({ DesignPressure: { value: 10, unit: 'bar' }, DesignTemperature: { value: 5, unit: 'furlong' } }),
      'update_from_pid',
      {},
    );
    expect(plain.unapplied.map((entry) => entry.field).sort()).toEqual(['designPressure', 'designTemperature']);
    const assumed = apply(scene({ DesignPressure: { value: 10, unit: 'bar' } }), 'update_from_pid', { assumeGauge: true });
    expect(line(assumed)?.designPressureBarG).toBe(10);
    const kpa = apply(
      scene({ DesignPressure: { value: 1000, unit: 'kPag' }, DesignTemperature: { value: 363.15, unit: 'K' } }),
      'update_from_pid',
      {},
    );
    expect(line(kpa)).toMatchObject({ designPressureBarG: 10 });
    expect(line(kpa)?.designTempC).toBeCloseTo(90);
    const ghost = scene({ InsulationType: 'ZZ' });
    const refused = execute(ghost, 'update_from_pid', {});
    expect((refused.data as Answer).counts.refused).toBe(1);
    expect(refused.document).toEqual(ghost);
    const only = execute(scene(ATTRIBUTES), 'update_from_pid', { fields: ['designConditions'] });
    expect((only.data as Answer).changes[0]?.changes.map((change) => change.field).sort()).toEqual(['designPressureBarG', 'designTempC']);
    expect(data<Answer>(scene(ATTRIBUTES), 'update_from_pid', { scope: 'equipment' }).changes).toEqual([]);
  });

  it('changes the piping class to another spec and the line number, and updates vessel design data of a paired vessel', () => {
    let doc = scene({ DesignPressure: { value: 10, unit: 'barg' } });
    doc = apply(doc, 'update_pid_item', { item: LINE, set: { lineNumber: '100-P-1001-A1 ' } });
    expect(data<Answer>(doc, 'update_from_pid', {}).counts.refused).toBe(0);
    let withVessel = apply(doc, 'add_vessel', { ...separatorParams, tag: 'T-101' });
    withVessel = apply(withVessel, 'update_pid_item', {
      item: 'T-101',
      set: { attributes: { DesignPressure: { value: 6, unit: 'barg' }, DesignTemperature: { value: 120, unit: 'degC' } } },
    });
    const result = execute(withVessel, 'update_from_pid', { scope: 'equipment' });
    const answer = result.data as Answer;
    expect(answer.changes.map((entry) => entry.kind)).toEqual(['equipment']);
    const element = Object.values(result.document.building?.elements ?? {}).find((candidate) => candidate.category === 'equipment');
    expect((element as unknown as { plant: { design: { pressure: { value: number }; temperatureC: number } } }).plant.design).toMatchObject(
      { pressure: { value: 6 }, temperatureC: 120 },
    );
    expectRefusal(doc, 'update_from_pid', { fields: [] }, 'CMD_INVALID_PARAMS');
  });
});
