/** The installable objects and their quantities against the document takeoffs (S3P-M11, FR-S3P-42): concrete columns, beams, footings, curved walls, legacy pipes and trays, non-concrete elements, stale runs. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { INSTALLABLE_CATEGORIES, installables, isInstallableId } from '@aec/systems/construction/installables';
import { apply, data } from '../../../helpers/commandAssertions';
import { scene } from './fixtures';

function building(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_slab', {
    boundary: [
      [0, 0],
      [6000, 0],
      [6000, 4000],
      [0, 4000],
    ],
    thickness: 200,
    offset: 3000,
  });
  doc = apply(doc, 'add_column', { location: [0, 0], width: 400, height: 3000 });
  doc = apply(doc, 'add_column', { location: [6000, 0], width: 400, height: 3000, material: 'timber' });
  doc = apply(doc, 'add_beam', { start: [0, 0], end: [6000, 0], width: 300, depth: 500 });
  doc = apply(doc, 'add_beam', { start: [0, 4000], end: [6000, 4000], width: 300, depth: 500, material: 'steel' });
  doc = apply(doc, 'add_footing', { location: [0, 0], width: 1200, length: 1200, thickness: 400 });
  doc = apply(doc, 'add_curved_wall', { start: [0, 5000], through: [1500, 6500], end: [3000, 5000], thickness: 200 });
  doc = apply(doc, 'draw_walls', {
    points: [
      [0, 8000],
      [5000, 8000],
    ],
    height: 3000,
    thickness: 200,
    material: 'brick',
  });
  doc = apply(doc, 'add_pipe_run', {
    points: [
      [0, 0, 500],
      [4000, 0, 500],
    ],
    dn: 100,
  });
  doc = apply(doc, 'add_door', {
    wallId: Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'wall')?.id,
    offset: 1000,
    width: 900,
    height: 2100,
  });
  return doc;
}

describe('installables', () => {
  const doc = building();
  const items = installables(doc);
  const kinds = (kind: string): string[] => [...items.values()].filter((item) => item.kind === kind).map((item) => item.id);

  it('measures concrete only for concrete elements and sums to the takeoff (slab, columns, beams, footing, walls)', () => {
    const lines = data<{ lines: Array<{ unit: string; material: string; category: string; quantity: number }> }>(
      doc,
      'quantity_takeoff',
      {},
    ).lines;
    const concrete = lines
      .filter((line) => line.unit === 'm3' && line.material.includes('concrete') && line.category !== 'stair')
      .reduce((sum, line) => sum + line.quantity, 0);
    const total = [...items.values()].reduce((sum, item) => sum + item.quantities.concreteM3, 0);
    expect(total).toBeCloseTo(concrete, 2);
    const timberColumn = [...items.values()].find((item) => item.kind === 'column' && item.quantities.concreteM3 === 0);
    expect(timberColumn).toBeDefined();
    const steelBeam = kinds('beam')
      .map((id) => items.get(id))
      .find((item) => item?.quantities.concreteM3 === 0);
    expect(steelBeam).toBeDefined();
    expect(kinds('footing')).toHaveLength(1);
    expect(kinds('curvedWall')).toHaveLength(1);
  });

  it('counts a legacy pipe by its length and leaves doors, windows, rooms and grids out', () => {
    const pipe = kinds('pipe');
    expect(pipe).toHaveLength(1);
    expect(items.get(pipe[0] as string)?.quantities.pipeLengthM).toBeCloseTo(4, 6);
    expect([...items.values()].some((item) => item.kind === 'door')).toBe(false);
    expect(INSTALLABLE_CATEGORIES.has('door')).toBe(false);
    const door = Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'door');
    expect(isInstallableId(doc, door?.id as string)).toBe(false);
    expect(isInstallableId(doc, pipe[0] as string)).toBe(true);
    expect(isInstallableId(doc, 'nothing')).toBe(false);
    expect(isInstallableId(doc, 'constructor')).toBe(false);
  });

  it('marks a pipe run that no longer derives as stale with its code and counts nothing for it', () => {
    const s = scene();
    const broken = {
      ...s.doc,
      plant: {
        ...s.doc.plant,
        piping: {
          ...s.doc.plant?.piping,
          runs: { ...s.doc.plant?.piping?.runs, [s.runId]: { ...s.doc.plant?.piping?.runs[s.runId], lineId: 'gone' } },
        },
      },
    } as unknown as CadDocument;
    const item = installables(broken).get(s.runId);
    expect(item?.stale).toBeDefined();
    expect(item?.quantities.pipeLengthM).toBe(0);
    const unsized = installables(s.doc).get(s.ductId);
    expect(unsized?.quantities.ductAreaM2).toBeGreaterThan(0);
    expect(unsized?.stale).toBeUndefined();
  });

  it('flags an unsized duct (auto section) and an unrouted cable and counts nothing for them', () => {
    const s = scene();
    const hvac = s.doc.systems?.hvac;
    const electrical = s.doc.systems?.electrical;
    const runs = Object.fromEntries(Object.entries(hvac?.runs ?? {}).map(([id, run]) => [id, { ...run, section: 'auto' }]));
    const edited = {
      ...s.doc,
      systems: { ...s.doc.systems, hvac: { ...hvac, runs }, electrical: { ...electrical, paths: {} } },
    } as unknown as CadDocument;
    const items = installables(edited);
    expect(items.get(s.ductId)?.stale).toContain('not sized');
    expect(items.get(s.ductId)?.quantities.ductAreaM2).toBe(0);
    expect(items.get(s.cableId)?.stale).toContain('not routed');
    expect(items.get(s.cableId)?.quantities.cableLengthM).toBe(0);
    const held = apply(edited, 'define_work_package', { id: 'IWP-S', kind: 'iwp', members: { objectIds: [s.ductId, s.cableId] } });
    const stale = data<{ findings: Array<{ code: string; objectIds: string[] }> }>(held, 'work_package_report', {}).findings.filter(
      (finding) => finding.code === 'CWP_QUANTITY_STALE',
    );
    expect(stale.map((finding) => finding.objectIds[0]).sort()).toEqual([s.cableId, s.ductId].sort());
  });
});
