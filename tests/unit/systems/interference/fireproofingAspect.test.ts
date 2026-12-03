/** Fireproofing is the insulation aspect of its steel host in the interference run (FR-S3P-45): 50 mm of protection around a 150 x 300 IPE300 beam grows its box to 250 x 400. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { aspectBodies } from '@aec/systems/interference/aspectSources';
import { apply, ok } from '../../../helpers/commandAssertions';

const base = (): CadDocument => {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_steel_member', { start: [0, 0, 3000], end: [4000, 0, 3000], profile: 'IPE300' });
  // 25 mm clear of the beam flange (beam half width 75): inside the 50 mm protection, outside the steel.
  return apply(doc, 'add_equipment', {
    name: 'Skid',
    mark: 'K-1',
    location: [2000, 600],
    size: [1000, 1000, 3200],
    weight: 100,
    clearance: 0,
  });
};
const records = (doc: CadDocument): Array<{ pair: string[]; aspects: string[]; severity: string }> =>
  (ok(doc, 'run_interference_check', {}).data as { records: Array<{ pair: string[]; aspects: string[]; severity: string }> }).records;

describe('fireproofing insulation aspect', () => {
  it('without protection the equipment beside the beam does not interfere', () => {
    expect(records(base())).toEqual([]);
  });

  it('with protection it is a severe physical x insulation hit on the host, and the envelope is not a clash', () => {
    const doc = apply(base(), 'add_fireproofing', { memberIds: ['member-1'], type: 'box', thicknessMm: 50 });
    const envelope = aspectBodies(doc).find((body) => body.id.endsWith('/fireproofing'));
    expect(envelope?.box.half.map((value) => Math.round(value))).toEqual(
      [125, 200, 2000].map((value, index) => (index === 0 ? 125 : value)),
    );
    expect(records(doc)).toMatchObject([{ pair: ['equipment-1', 'member-1'], aspects: ['physical', 'insulation'], severity: 'severe' }]);
    expect(ok(doc, 'check_clashes', {}).summary).toMatch(/No clashes/);
  });

  it('steel that touches the protected member is connected by design and never hits it; no envelope without a record or in metres', () => {
    let doc = apply(base(), 'add_fireproofing', { memberIds: ['member-1'], type: 'box', thicknessMm: 50 });
    doc = apply(doc, 'add_steel_member', { start: [2000, 100, 3000], end: [2000, 2000, 3000], profile: 'IPE300' });
    expect(records(doc).filter((record) => record.pair.every((id) => id.startsWith('member')))).toEqual([]);
    expect(aspectBodies(base()).some((body) => body.id.endsWith('/fireproofing'))).toBe(false);
    expect(aspectBodies(apply(doc, 'set_units', { units: 'm' }))).toEqual([]);
  });

  it('is pure', () => {
    const doc = apply(base(), 'add_fireproofing', { memberIds: ['member-1'], type: 'box', thicknessMm: 50 });
    const before = JSON.stringify(doc);
    execute(doc, 'run_interference_check', {});
    expect(JSON.stringify(doc)).toBe(before);
  });
});
