/** S3P-EQP-10: place_equipment_relative / release_placement_constraint; the equipment follows its reference (grid intersection, steel member, equipment, port). */
import { describe, expect, it } from 'vitest';
import type { CommandResult } from '@core/commands/types';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getPlacement } from '@aec/systems/placement/model';
import { placementErrors } from '@aec/systems/placement/validate';
import { apply } from '../../../helpers/commandAssertions';
import { PLAN_FOUNDATION, placementDoc, pumpDoc, step, at } from './s3pFixtures';

const run = (doc: CadDocument, name: string, params: Record<string, unknown>): CommandResult => execute(doc, name, params);
const location = (doc: CadDocument, tag: string): number[] => {
  const element = Object.values(doc.building?.elements ?? {}).find((candidate) => candidate.mark === tag);
  if (element?.category !== 'equipment') throw new Error(`no ${tag}`);
  return [...element.location];
};

describe('place_equipment_relative', () => {
  it('equipment reference: B-1 is 3000 mm in +X of A-1 and follows when A-1 moves', () => {
    const doc = placementDoc();
    expect(location(doc, 'B-1')).toEqual([3000, 0]);
    const moved = step(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [500, 200] });
    expect(location(moved, 'B-1')).toEqual([3500, 200]);
    const body = moved.entities['equipment-2:body'];
    expect(body?.position[0]).toBeCloseTo(3500, 6);
    expect(body?.position[1]).toBeCloseTo(200, 6);
  });

  it('moving the constrained equipment by hand leaves the constraint; it snaps back when the reference next moves', () => {
    const hand = step(placementDoc(), 'move_building_element', { elementIds: ['equipment-2'], delta: [0, 700] });
    expect(location(hand, 'B-1')).toEqual([3000, 700]);
    expect(getPlacement(hand).constraintOrder).toEqual(['equipment-2']);
    const again = step(hand, 'move_building_element', { elementIds: ['equipment-1'], delta: [100, 0] });
    expect(location(again, 'B-1')).toEqual([3100, 0]);
  });

  it('port reference: along the nozzle direction (pump suction faces -X)', () => {
    let doc = apply(createEmptyDocument(), 'add_pump', {
      tag: 'P-1',
      location: [2000, 3000],
      standard: 'iso_2858',
      size: '65-40-250',
      api610Type: 'OH1',
      weightKg: 800,
    });
    doc = step(doc, 'add_equipment', { name: 'Pot', mark: 'T-1', location: [0, 0], size: [500, 500, 500], weight: 50 });
    const ports = (
      execute(doc, 'equipment_ports', { equipment: 'P-1' }).data as { ports: Record<string, { position: number[]; direction: number[] }> }
    ).ports;
    const suction = ports['P-1:SUC'] as { position: number[]; direction: number[] };
    const result = run(doc, 'place_equipment_relative', {
      equipment: 'T-1',
      reference: { port: 'P-1:SUC' },
      alongPortMm: 1500,
      offsetMm: [0, 100],
    });
    expect(result.rejected, result.summary).toBeUndefined();
    const [ux, uy] = [suction.direction[0] as number, suction.direction[1] as number];
    const norm = Math.hypot(ux, uy);
    const placed = location(result.document, 'T-1');
    expect(placed[0]).toBeCloseTo((suction.position[0] as number) + (ux / norm) * 1500, 6);
    expect(placed[1]).toBeCloseTo((suction.position[1] as number) + (uy / norm) * 1500 + 100, 6);
    const moved = step(result.document, 'move_building_element', {
      elementIds: [doc.building?.elementOrder[0] as string],
      delta: [0, 1000],
    });
    expect(location(moved, 'T-1')[1]).toBeCloseTo((placed[1] as number) + 1000, 6);
  });

  it('member reference: the start, end or middle of a steel member; follows it when it moves', () => {
    let doc = step(pumpDoc(), 'add_steel_member', { profile: 'IPE300', start: [5000, 0, 3000], end: [9000, 0, 3000], role: 'beam' });
    const member = Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'member');
    const id = member?.id as string;
    doc = step(doc, 'place_equipment_relative', {
      equipment: 'P-101',
      reference: { member: { member: id, at: 'middle' } },
      offsetMm: [0, 1000],
    });
    expect(location(doc, 'P-101')).toEqual([7000, 1000]);
    const moved = step(doc, 'move_building_element', { elementIds: [id], delta: [1000, 500] });
    expect(location(moved, 'P-101')).toEqual([8000, 1500]);
    const end = run(doc, 'place_equipment_relative', { equipment: 'P-101', reference: { member: { member: id, at: 'end' } } });
    expect(location(end.document, 'P-101')).toEqual([9000, 0]);
  });

  it('grid reference: the intersection of a radial grid line and circle', () => {
    let doc = apply(createEmptyDocument(), 'add_radial_grid', {
      name: 'G',
      centre: [1000, 1000],
      anglesDeg: [0, 90],
      radiiMm: [2000, 4000],
      labels: ['A', 'B'],
    });
    doc = step(doc, 'add_equipment', { name: 'T', mark: 'T-1', location: [0, 0], size: [500, 500, 500], weight: 10 });
    const result = run(doc, 'place_equipment_relative', {
      equipment: 'T-1',
      reference: { grid: { grid: 'G', angleLabel: 'B', radiusMm: 4000 } },
      offsetMm: [10, 0],
    });
    expect(location(result.document, 'T-1')[0]).toBeCloseTo(1010, 6);
    expect(location(result.document, 'T-1')[1]).toBeCloseTo(5000, 6);
    const bad = run(doc, 'place_equipment_relative', {
      equipment: 'T-1',
      reference: { grid: { grid: 'G', angleLabel: 'B', radiusMm: 999 } },
    });
    expect(bad.error?.code).toBe('EPC_REFERENCE_UNKNOWN');
  });

  it('ports and the foundation follow the constrained equipment', () => {
    let doc = placementDoc();
    doc = step(doc, 'add_equipment_foundation', { ...PLAN_FOUNDATION, equipment: 'B-1' });
    const moved = step(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [1000, 0] });
    const body = moved.entities['efnd-equipment-2/body'];
    if (body?.kind !== 'mesh') throw new Error('mesh expected');
    const xs = body.mesh.positions.filter((_value, index) => index % 3 === 0);
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(4000, 6);
  });

  it('chains settle in creation order; cycles are refused; a second call replaces the constraint', () => {
    let doc = placementDoc();
    doc = step(doc, 'add_equipment', { name: 'C', mark: 'C-1', location: [50000, 0], size: [500, 500, 500], weight: 10 });
    doc = step(doc, 'place_equipment_relative', { equipment: 'C-1', reference: { equipment: 'B-1' }, offsetMm: [0, 2000] });
    expect(location(doc, 'C-1')).toEqual([3000, 2000]);
    const moved = step(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [100, 0] });
    expect(location(moved, 'B-1')).toEqual([3100, 0]);
    expect(location(moved, 'C-1')).toEqual([3100, 2000]);
    const cycle = run(doc, 'place_equipment_relative', { equipment: 'A-1', reference: { equipment: 'C-1' } });
    expect(cycle.error?.code).toBe('EPC_CYCLE');
    expect(run(doc, 'place_equipment_relative', { equipment: 'A-1', reference: { equipment: 'A-1' } }).error?.code).toBe('EPC_CYCLE');
    const replaced = run(doc, 'place_equipment_relative', { equipment: 'B-1', reference: { equipment: 'A-1' }, offsetMm: [0, 4000] });
    expect(at(replaced.data, 'replaced')).toBe(true);
    expect(getPlacement(replaced.document).constraintOrder).toEqual(['equipment-2', 'equipment-3']);
  });

  it('deleting the reference or the constrained equipment releases the constraint, release keeps the equipment where it is', () => {
    const doc = placementDoc();
    const refGone = run(doc, 'delete_building_element', { elementIds: ['equipment-1'] });
    expect(refGone.summary).toContain('released B-1, its reference is gone');
    expect(getPlacement(refGone.document).constraintOrder).toEqual([]);
    expect(location(refGone.document, 'B-1')).toEqual([3000, 0]);
    const own = run(doc, 'delete_building_element', { elementIds: ['equipment-2'] });
    expect(getPlacement(own.document).constraintOrder).toEqual([]);
    const released = run(doc, 'release_placement_constraint', { equipment: 'B-1' });
    expect(getPlacement(released.document).constraintOrder).toEqual([]);
    const after = step(released.document, 'move_building_element', { elementIds: ['equipment-1'], delta: [100, 0] });
    expect(location(after, 'B-1')).toEqual([3000, 0]);
    expect(run(released.document, 'release_placement_constraint', { equipment: 'B-1' }).error?.code).toBe('EPC_NO_CONSTRAINT');
    expect(run(doc, 'release_placement_constraint', { equipment: 'NOPE' }).error?.code).toBe('EPC_EQUIPMENT_UNKNOWN');
  });

  it('refuses unknown equipment, no / several reference kinds, alongPortMm without a port, bad offsets; the document is unchanged', () => {
    const doc = placementDoc();
    const attempt = (params: Record<string, unknown>): CommandResult =>
      run(doc, 'place_equipment_relative', { equipment: 'B-1', ...params });
    expect(attempt({ equipment: 'NOPE', reference: { equipment: 'A-1' } }).error?.code).toBe('EPC_EQUIPMENT_UNKNOWN');
    expect(attempt({ reference: {} }).error?.code).toBe('EPC_REFERENCE_INVALID');
    expect(attempt({ reference: { equipment: 'A-1', port: 'A-1:X' } }).error?.code).toBe('EPC_REFERENCE_INVALID');
    expect(attempt({ reference: { equipment: 'A-1' }, alongPortMm: 10 }).error?.code).toBe('EPC_REFERENCE_INVALID');
    expect(attempt({ reference: { equipment: 'NOPE' } }).error?.code).toBe('EPC_REFERENCE_UNKNOWN');
    expect(attempt({ reference: { port: 'A-1:NOPE' } }).error?.code).toBe('EPC_REFERENCE_UNKNOWN');
    expect(attempt({ reference: { port: 'nocolon' } }).error?.code).toBe('EPC_REFERENCE_UNKNOWN');
    expect(attempt({ reference: { member: { member: 'none', at: 'start' } } }).error?.code).toBe('EPC_REFERENCE_UNKNOWN');
    expect(attempt({ reference: { grid: { grid: 'G', radiusMm: 1 } } }).error?.code).toBe('EPC_REFERENCE_INVALID');
    expect(attempt({ reference: { equipment: 'A-1' }, offsetMm: [1, Number.NaN] }).rejected).toBe(true);
    const result = attempt({ reference: { equipment: 'NOPE' } });
    expect(result.document).toBe(doc);
  });

  it('is pure; the slice validates (order list, bad kind)', () => {
    const doc = placementDoc();
    const before = JSON.stringify(doc);
    run(doc, 'place_equipment_relative', { equipment: 'A-1', reference: { equipment: 'B-1' } });
    expect(JSON.stringify(doc)).toBe(before);
    const slice = JSON.parse(JSON.stringify(getPlacement(doc))) as Record<string, unknown>;
    expect(placementErrors(slice)).toEqual([]);
    expect(placementErrors(undefined)).toEqual([]);
    expect(placementErrors({ ...slice, constraintOrder: [] }).join()).toContain('missing');
    const record = (slice['constraints'] as Record<string, Record<string, unknown>>)['equipment-2'];
    expect(
      placementErrors({ ...slice, constraints: { 'equipment-2': { ...record, reference: { kind: 'wall' } } } }).length,
    ).toBeGreaterThan(0);
  });
});
