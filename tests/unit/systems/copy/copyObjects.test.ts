/** copy_objects_with_relationships (S3P-CPY-01, FR-S3P-40): equipment, the runs between them, supports, spaces; open connections; tags; relationships re-targeted. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getPiping } from '@aec/plant/piping/model';
import { getSupports } from '@aec/systems/supports/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { supportScene } from '../supports/fixtures';
import { equipmentScene } from '../spaces/fixtures';

interface Copied {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  newIds: string[];
  newTags: string[];
  openConnections: Array<{ relation: string; inside: { id: string }; outside: { id: string }; direction: string }>;
  warnings: string[];
  skipped: Array<{ object: string; reason: string }>;
}

const scene = supportScene(13);
const SET = ['P-101', 'V-101', '100-P-1001-CS150'];
const marks = (doc: CadDocument): string[] => Object.values(doc.building?.elements ?? {}).map((element) => element.mark);

describe('copy_objects_with_relationships', () => {
  const result = ok(scene, 'copy_objects_with_relationships', {
    objectIds: SET,
    offset: [0, 0, 0],
    rotationDeg: 0,
    tagMap: { 'P-101': 'P-102', 'V-101': 'V-102' },
  });
  const out = result.data as Copied;

  it('copies the equipment, the line, the run between them', () => {
    expect(out.newTags).toEqual(expect.arrayContaining(['P-102', 'V-102']));
    expect(out.created.map((item) => item.kind).sort()).toEqual(['equipment', 'equipment', 'line', 'run', 'support', 'support', 'support']);
    expect(result.affected.slice(0, out.newIds.length)).toEqual(out.newIds);
    expect(marks(result.document)).toEqual(expect.arrayContaining(['P-102', 'V-102']));
    const piping = getPiping(result.document);
    expect(piping.runOrder).toHaveLength(2);
    const copyRun = piping.runs[out.created.find((item) => item.kind === 'run')?.id as string];
    expect(copyRun?.start.ref).toMatchObject({ kind: 'nozzle' });
    const copiedEquipment = out.created.filter((item) => item.kind === 'equipment').map((item) => item.id);
    expect(copiedEquipment).toContain((copyRun?.start.ref as { equipmentId: string }).equipmentId);
  });

  it('the supports on the copied run come along with new marks and the original is untouched', () => {
    expect(out.created.filter((item) => item.kind === 'support').map((item) => item.tag)).toEqual(['HS-0004', 'HS-0005', 'HS-0006']);
    expect(getSupports(result.document).supportOrder).toHaveLength(2 * getSupports(scene).supportOrder.length);
    expect(getSupports(scene).supportOrder).toHaveLength(3);
  });

  it('is pure', () => {
    const before = JSON.stringify(scene);
    execute(scene, 'copy_objects_with_relationships', { objectIds: SET, offset: [0, 1000] });
    expect(JSON.stringify(scene)).toBe(before);
  });
});

describe('closed sets and open connections', () => {
  it('copies the supports of a copied run', () => {
    const doc = supportScene(13);
    const run = doc.plant?.piping?.runOrder[0] as string;
    const out = data<Copied>(doc, 'copy_objects_with_relationships', { objectIds: [run], offset: [0, 0, 0], tagMap: {} });
    expect(out.created.filter((item) => item.kind === 'support')).toHaveLength(getSupports(doc).supportOrder.length);
    expect(out.created.find((item) => item.kind === 'line')).toBeDefined();
    // the run ends stay open: its nozzles are on equipment that was not copied
    expect(out.warnings.some((warning) => warning.includes('left open'))).toBe(true);
  });

  it('reports the connection that leaves the set', () => {
    const out = data<Copied>(scene, 'copy_objects_with_relationships', { objectIds: ['P-101'], offset: [0, 5000] });
    expect(out.created.map((item) => item.kind)).toEqual(['equipment']);
    expect(out.openConnections).toEqual([expect.objectContaining({ relation: 'connectsTo', direction: 'outsideDependsOnInside' })]);
    expect(out.newTags).toEqual(['P-102']);
  });

  it('moves and rotates the set: points follow the rotation about the centre', () => {
    const doc = apply(createEmptyDocument(), 'add_equipment', {
      name: 'Pump',
      mark: 'P-1',
      location: [1000, 0],
      size: [1000, 500, 800],
      weight: 100,
    });
    const copy = apply(doc, 'add_nozzle', {
      equipment: 'P-1',
      mark: 'N1',
      dn: 100,
      rating: 'CL150',
      location: { on: 'free', position: [500, 0, 400], direction: [1, 0, 0] },
      projection: 100,
    });
    const result = ok(copy, 'copy_objects_with_relationships', {
      objectIds: ['P-1'],
      offset: [0, 0],
      rotationDeg: 90,
      rotationCentre: [0, 0],
    });
    const ports = data<{ ports: Record<string, { position: number[]; direction: number[] }> }>(result.document, 'equipment_ports', {
      equipment: 'P-2',
    }).ports;
    expect(ports['P-2:N1']?.position.map((value) => Math.round(value))).toEqual([0, 1500, 400]);
    expect(ports['P-2:N1']?.direction.map((value) => Math.round(value))).toEqual([0, 1, 0]);
  });

  it('copies spaces: attached ones follow the copied host, free ones become shifted volumes', () => {
    let doc = apply(equipmentScene(), 'attach_space', {
      objectId: 'P-201',
      kind: 'maintenance',
      offset: [0, 0, 0],
      size: [3000, 3000, 3000],
    });
    doc = apply(doc, 'define_space', { name: 'AREA-1', kind: 'area', box: { min: [0, 0, 0], max: [4000, 4000, 4000] } });
    const out = data<Copied>(doc, 'copy_objects_with_relationships', { objectIds: ['P-201', 'AREA-1'], offset: [0, 10000, 0] });
    expect(out.created.filter((item) => item.kind === 'space').map((item) => item.tag)).toHaveLength(2);
    const spaces = Object.values(
      apply(doc, 'copy_objects_with_relationships', { objectIds: ['P-201', 'AREA-1'], offset: [0, 10000, 0] }).systems?.spaces?.spaces ??
        {},
    );
    const free = spaces.find((space) => space.name === 'AREA-2');
    expect(free?.shape).toEqual({ box: { min: [0, 10000, 0], max: [4000, 14000, 4000] } });
  });

  it('refuses unknown objects, bad numbers, a tagMap in use or outside the set', () => {
    expectRefusal(scene, 'copy_objects_with_relationships', { objectIds: ['nope'] }, 'CPY_OBJECT_UNKNOWN', 'objectIds[0]');
    expectRefusal(scene, 'copy_objects_with_relationships', { objectIds: ['P-101'], offset: [Number.NaN, 0] }, 'CMD_INVALID_PARAMS');
    expectRefusal(scene, 'copy_objects_with_relationships', { objectIds: ['P-101'], tagMap: { 'P-101': 'V-101' } }, 'CPY_COPY_FAILED');
    expectRefusal(
      scene,
      'copy_objects_with_relationships',
      { objectIds: ['P-101'], tagMap: { 'V-101': 'V-102' } },
      'CPY_TAG_INVALID',
      'tagMap',
    );
    expectRefusal(scene, 'copy_objects_with_relationships', { objectIds: ['P-101'], tagMap: { 'P-101': 'a b' } }, 'CPY_COPY_FAILED');
    expectRefusal(scene, 'copy_objects_with_relationships', { objectIds: [] }, 'CMD_INVALID_PARAMS');
  });
});
