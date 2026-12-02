/** Built-up (plate) sections WI<h>x<b>x<tw>x<tf> and CAN<D>x<t> (S3P-STR-05): properties, members, steel design, takeoff, fireproofing. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { findProfile, profileOutline, sectionProperties } from '@aec/steel/profiles';
import { apply, data } from '../../helpers/commandAssertions';
import { expectNoOp } from '../../helpers/expectNoOp';
import { check, rowOf } from './steelFixtures';

describe('built-up section designations', () => {
  it('derives a welded I from its plates: area, mass, perimeter and section properties like a rolled I of the same plates', () => {
    const welded = findProfile('WI800x300x10x20');
    expect(welded).toMatchObject({ family: 'WI', shape: 'I', h: 800, b: 300, tw: 10, tf: 20, name: 'WI800x300x10x20' });
    expect(welded?.area).toBeCloseTo(2 * 300 * 20 + 760 * 10, 6);
    expect(welded?.massPerMetre).toBeCloseTo((2 * 300 * 20 + 760 * 10) * 0.00785, 6);
    expect(welded?.perimeter).toBeCloseTo(2 * 800 + 4 * 300 - 20, 6);
    const properties = sectionProperties(welded as NonNullable<typeof welded>);
    expect(properties.inertia).toBeCloseTo((300 * 800 ** 3 - 290 * 760 ** 3) / 12, -3);
    expect(properties.minorInertia).toBeGreaterThan(0);
    expect(profileOutline(welded as NonNullable<typeof welded>).outer.length).toBeGreaterThan(8);
    expect(findProfile(' wi 800 X 300 x10x20 ')).toBe(welded);
  });

  it('derives a can tube from its wall and refuses impossible plates', () => {
    const can = findProfile('CAN600x12');
    expect(can).toMatchObject({ family: 'CAN', shape: 'CHS', h: 600, tw: 12 });
    expect(can?.area).toBeCloseTo((Math.PI / 4) * (600 * 600 - 576 * 576), 6);
    for (const bad of ['WI800x300x10', 'WI20x300x10x20', 'WI800x300x400x20', 'WI0x300x10x20', 'WI9000x300x10x20', 'CAN600x300', 'CAN0x1', 'WI800x300x10x20x1'])
      expect(findProfile(bad), bad).toBeUndefined();
  });
});

describe('built-up members in the model', () => {
  const doc = (): ReturnType<typeof createEmptyDocument> => {
    let next = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    next = apply(next, 'add_steel_member', { profile: 'WI800x300x10x20', start: [0, 0, 4000], end: [12000, 0, 4000] });
    return apply(next, 'add_steel_member', { profile: 'CAN600x12', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
  };

  it('adds members, reports their mass, lists them in the takeoff and the steel design check analyses them', () => {
    const made = doc();
    const beam = made.building?.elementOrder[0] as string;
    const element = made.building?.elements[beam];
    expect(element?.category === 'member' ? element.profile : '').toBe('WI800x300x10x20');
    const lines = data<{ lines: Array<{ key: string; quantity: number }> }>(made, 'quantity_takeoff', {}).lines;
    expect(lines.find((line) => line.key.startsWith('member.WI800x300x10x20.kg'))?.quantity).toBeCloseTo(12 * (2 * 300 * 20 + 760 * 10) * 0.00785, 1);
    const checked = check(made);
    expect(checked.members.length).toBeGreaterThanOrEqual(2);
    const row = rowOf(checked, element?.category === 'member' ? element.mark : '');
    expect(row.profile).toBe('WI800x300x10x20');
  });

  it('refuses an invalid built-up designation like an unknown profile, and accepts it in update_steel_member and fireproofing rules', () => {
    const made = doc();
    const refused = execute(made, 'add_steel_member', { profile: 'WI100x300x10x80', start: [0, 5000, 0], end: [3000, 5000, 0] });
    expectNoOp(refused, made, 'unknown steel profile');
    const beam = made.building?.elementOrder[0] as string;
    const changed = apply(made, 'update_steel_member', { memberId: beam, profile: 'WI900x300x10x25' });
    const element = changed.building?.elements[beam];
    expect(element?.category === 'member' ? element.profile : '').toBe('WI900x300x10x25');
    const wrapped = apply(made, 'add_fireproofing', { rule: { profileFamily: 'WI' }, type: 'box', thicknessMm: 40 });
    expect(Object.keys(wrapped.plant?.fireproofing?.records ?? {})).toHaveLength(1);
  });
});
