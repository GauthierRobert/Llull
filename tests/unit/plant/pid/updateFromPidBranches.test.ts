/** update_from_pid: legacy pipes, non-vessel equipment, unit conversions, sub-equipment, field and scope limits, spec and line number changes (S3P-INT-01). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { getPiping } from '@aec/plant/piping/model';
import { barGauge, degreesC } from '@aec/plant/pid/link3d/updatePlan';
import { apply, data } from '../../../helpers/commandAssertions';
import { cs150Document } from '../piping/rteFixtures';
import { separatorParams } from '../equipment/equipmentFixtures';
import { FEED_PUMP, runSteps } from './authoringFixtures';

interface Answer {
  changes: Array<{ kind: string; tag: string; status: string; changes: Array<{ field: string; from: unknown; to: unknown }> }>;
  unapplied: Array<{ kind: string; tag: string; field: string; reason: string }>;
  counts: { applied: number; refused: number; upToDate: number; unapplied: number };
}
const LINE = '100-P-1001-A1';

function base(): CadDocument {
  let doc = runSteps(FEED_PUMP).doc;
  const specs = cs150Document();
  doc = { ...doc, plant: { ...doc.plant, ...specs.plant }, units: 'mm' } as CadDocument;
  return doc;
}
const routed = (doc: CadDocument, lineNumber = LINE): CadDocument =>
  apply(doc, 'create_pipeline', { service: 'P', sequence: '1001', spec: 'CS150', dn: 100, lineNumber });

describe('update_from_pid branches', () => {
  it('reports a legacy pipe run as not applicable', () => {
    const doc = apply(base(), 'add_pipe_run', {
      points: [
        [0, 0, 100],
        [3000, 0, 100],
      ],
      line: LINE,
      dn: 100,
    });
    const answer = data<Answer>(doc, 'update_from_pid', {});
    expect(answer.unapplied[0]).toMatchObject({ kind: 'line', field: '*' });
    expect(answer.unapplied[0]?.reason).toContain('convert_pipe_run');
  });

  it('applies a changed line number given with other spacing and a P&ID piping class naming a known spec', () => {
    let doc = routed(base(), '100-P-1001-a1');
    doc = apply(doc, 'update_pid_item', { item: LINE, set: { pipingClass: 'CS150', lineNumber: '100-P-1001-A1' } });
    const answer = data<Answer>(doc, 'update_from_pid', { normaliseTags: true });
    const fields = answer.changes.flatMap((entry) => entry.changes.map((change) => change.field));
    expect(fields).toContain('lineNumber');
    const next = apply(doc, 'update_from_pid', {});
    expect(Object.values(getPiping(next).lines)[0]?.lineNumber).toBe(LINE);
  });

  it('refuses an unknown piping class per line and reports it with the reason', () => {
    const doc = routed(base());
    const answer = data<Answer>(doc, 'update_from_pid', {});
    expect(answer.counts.refused).toBe(1);
    expect(answer.unapplied.some((entry) => entry.field === 'spec')).toBe(true);
  });

  it('reports equipment design data of non-vessel equipment, bad units and a zero pressure', () => {
    let doc = apply(base(), 'add_equipment', { name: 'Tank', mark: 'T-101', location: [0, 0], size: [1000, 1000, 1000], weight: 1 });
    doc = apply(doc, 'update_pid_item', { item: 'T-101', set: { attributes: { DesignPressure: { value: 6, unit: 'barg' } } } });
    const plain = data<Answer>(doc, 'update_from_pid', { scope: 'equipment' });
    expect(plain.unapplied[0]).toMatchObject({ kind: 'equipment', field: 'designConditions' });
    let vessel = apply(base(), 'add_vessel', { ...separatorParams, tag: 'T-101' });
    vessel = apply(vessel, 'update_pid_item', {
      item: 'T-101',
      set: { attributes: { DesignPressure: { value: 6, unit: 'bar' }, DesignTemperature: { value: 5, unit: 'lightyear' } } },
    });
    const units = data<Answer>(vessel, 'update_from_pid', { scope: 'equipment' });
    expect(units.unapplied.map((entry) => entry.field).sort()).toEqual(['designPressure', 'designTemperature']);
    const zero = apply(vessel, 'update_pid_item', { item: 'T-101', set: { attributes: { DesignPressure: { value: 0, unit: 'barg' } } } });
    expect(data<Answer>(zero, 'update_from_pid', { scope: 'equipment' }).unapplied.some((entry) => entry.reason.includes('> 0'))).toBe(
      true,
    );
    const same = apply(vessel, 'update_pid_item', {
      item: 'T-101',
      set: { attributes: { DesignPressure: { value: 1, unit: 'MPag' }, DesignTemperature: { value: 150, unit: 'degC' } } },
    });
    expect(data<Answer>(same, 'update_from_pid', { scope: 'equipment' }).counts.upToDate).toBe(1);
  });

  it('reads sub-equipment attributes, text quantities and limits by fields and scope', () => {
    let doc = apply(base(), 'add_vessel', { ...separatorParams, tag: 'T-101' });
    doc = apply(doc, 'update_pid_item', {
      item: 'T-101',
      set: { attributes: { DesignPressure: '6 barg', DesignTemperature: '120 degC' } },
    });
    const full = execute(doc, 'update_from_pid', { scope: 'equipment' });
    expect((full.data as Answer).changes[0]?.changes).toHaveLength(2);
    const none = data<Answer>(doc, 'update_from_pid', { scope: 'equipment', fields: ['spec'] });
    expect(none.changes).toEqual([]);
    expect(data<Answer>(doc, 'update_from_pid', { scope: 'lines' }).changes).toEqual([]);
    const text = apply(doc, 'update_pid_item', { item: 'T-101', set: { attributes: { DesignPressure: 'about six' } } });
    expect(data<Answer>(text, 'update_from_pid', { scope: 'equipment' }).changes[0]?.changes.map((change) => change.field)).toEqual([
      'designTempC',
    ]);
  });

  it('converts units: gauge pressures, assumeGauge, temperatures', () => {
    expect(barGauge({ value: 1000, unit: 'kPag' }, false)).toBeCloseTo(10);
    expect(barGauge({ value: 1, unit: 'MPa g' }, false)).toBeCloseTo(10);
    expect(barGauge({ value: 100, unit: 'psig' }, false)).toBeCloseTo(6.89476);
    expect(typeof barGauge({ value: 1, unit: 'MPa' }, false)).toBe('string');
    expect(barGauge({ value: 1, unit: 'MPa' }, true)).toBeCloseTo(10);
    expect(typeof barGauge({ value: 1, unit: 'furlong' }, true)).toBe('string');
    expect(degreesC({ value: 100, unit: 'degC' })).toBe(100);
    expect(degreesC({ value: 373.15, unit: 'K' })).toBeCloseTo(100);
    expect(degreesC({ value: 212, unit: '°F' })).toBeCloseTo(100);
    expect(typeof degreesC({ value: 1, unit: 'rankine' })).toBe('string');
  });
});
