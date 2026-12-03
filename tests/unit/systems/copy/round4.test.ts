/** S3P-M10 round 4 regressions (probe-m10c): linked branches follow a replica host, pending links are reported. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getPiping } from '@aec/plant/piping/model';
import { createEmptyDocument } from '@core/model/types';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { withSupportEntities, supportEntityIds } from '@aec/systems/supports/entities';
import { mainDoc } from '../hvac/fixtures';
import { cs150Document } from '../../plant/piping/rteFixtures';
import { supportScene } from '../supports/fixtures';
import { getSupports } from '@aec/systems/supports/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { p1000Params, trapezeScene } from '../supports/trapezeFixtures';
import { routedPumpToVesselWithTee, valveScene } from '../../plant/piping/rteFixtures';

describe('linked runs (probe a, b)', () => {
  it('a branch on a linked run follows its replica host when the source host is edited (no stretch failure)', () => {
    const { doc, line, runId, branchRunId } = routedPumpToVesselWithTee();
    const copied = execute(doc, 'copy_objects_with_relationships', {
      objectIds: ['P-101', 'V-101', line, branchRunId],
      offset: [0, 8000, 0],
      linked: true,
    });
    expect(copied.rejected).not.toBe(true);
    const created = (copied.data as { created: Array<{ kind: string; from: string; id: string }> }).created;
    const hostReplica = created.find((item) => item.from === runId)?.id as string;
    const branchReplica = created.find((item) => item.from === branchRunId)?.id as string;
    expect(hostReplica).toBeDefined();
    expect(branchReplica).toBeDefined();
    const edited = execute(copied.document, 'edit_route', { runId, op: 'move_pi', index: 2, delta: [0, 0, 500] });
    expect(edited.rejected).not.toBe(true);
    expect(edited.summary).not.toContain('RTE_STRETCH_FAILED');
    const runs = getPiping(edited.document).runs;
    expect(runs[hostReplica]?.broken).toBeUndefined();
    expect(runs[branchReplica]?.broken).toBeUndefined();
    const [source, replica] = [runs[branchRunId], runs[branchReplica]];
    expect(replica?.start.point[2]).toBeCloseTo(source?.start.point[2] ?? 0, 3);
    expect(replica?.start.point[1]).toBeCloseTo((source?.start.point[1] ?? 0) + 8000, 3);
  });

  it('a replica that cannot follow is reported once, flagged pending in the relationships and in release_copy_links', () => {
    const { doc, line } = valveScene();
    const copied = execute(doc, 'copy_objects_with_relationships', {
      objectIds: ['P-101', 'V-101', line],
      offset: [0, 8000, 0],
      linked: true,
    });
    const created = (copied.data as { created: Array<{ kind: string; id: string }> }).created;
    const replica = created.find((item) => item.kind === 'run')?.id as string;
    const sourceRun = getPiping(doc).runOrder[0] as string;
    const pump = Object.values(doc.building?.elements ?? {}).find((element) => element.mark === 'P-101');
    const moved = execute(copied.document, 'move_building_element', { elementIds: [pump?.id], delta: [0, 300] });
    const edited = execute(moved.document, 'edit_route', { runId: sourceRun, op: 'move_pi', index: 2, delta: [0, 0, 500] });
    expect(moved.summary).toContain(`copy: ${replica} cannot follow ${sourceRun}`);
    const relations = execute(edited.document, 'object_relationships', { objectId: replica });
    const parents = (relations.data as { parents: Array<{ relation: string; pending?: boolean }> }).parents;
    expect(parents.find((parent) => parent.relation === 'replicaOf')?.pending).toBe(true);
    const released = execute(edited.document, 'release_copy_links', { replicas: [replica] });
    expect((released.data as { released: Array<{ pending: boolean }> }).released[0]?.pending).toBe(true);
    expect(edited.summary).not.toContain('cannot follow');
  });
});

describe('packages with trapezes (probe f)', () => {
  it('requires lists the support component types and an import into a document without them is refused naming them', () => {
    const scene = trapezeScene();
    const doc = apply(scene.doc, 'place_trapeze', p1000Params(scene));
    const packaged = data<{ files: Array<{ content: string }>; requires: Record<string, string[]> }>(doc, 'export_plant_set', {
      objectIds: [scene.runA, scene.runB],
    });
    const types = packaged.requires['supportComponentTypes'] ?? [];
    expect(types.length).toBeGreaterThan(0);
    expect(types).toContain(getSupports(doc).trapezes[getSupports(doc).trapezeOrder[0] as string]?.strut);
    const bare = apply(createEmptyDocument(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
    const refused = expectRefusal(bare, 'import_plant_set', { json: packaged.files[0]?.content }, 'CPY_PACKAGE_MISSING');
    expect(refused.summary).toContain('support component type');
  });
});

describe('later steps after a linked tee (probe b)', () => {
  it('check_piping stays clean of stretch failures after each edit and an unrelated step', () => {
    const { doc, line, runId } = routedPumpToVesselWithTee();
    const copied = execute(doc, 'copy_objects_with_relationships', {
      objectIds: ['P-101', 'V-101', line],
      offset: [0, 8000, 0],
      linked: true,
    });
    for (const index of [1, 2]) {
      const edited = execute(copied.document, 'edit_route', { runId, op: 'move_pi', index, delta: [0, 0, 300] });
      expect(edited.rejected).not.toBe(true);
      const later = execute(edited.document, 'add_level', { name: 'L9', elevation: 9000, height: 3000 });
      for (const checked of [edited.document, later.document])
        expect(execute(checked, 'check_piping', {}).summary).not.toContain('RTE_STRETCH_FAILED');
    }
  });
});

describe('linked supports (probe d)', () => {
  it('support bodies match a fresh derivation after the late run resync, survive save / load and replay', () => {
    const scene = supportScene(13);
    const run = scene.plant?.piping?.runOrder[0] as string;
    const copied = execute(scene, 'copy_objects_with_relationships', { objectIds: [run], offset: [0, 5000, 0], linked: true });
    const edited = execute(copied.document, 'edit_route', { runId: run, op: 'move_pi', index: 0, delta: [0, 0, 200], mode: 'free' });
    expect(edited.rejected).not.toBe(true);
    const fresh = withSupportEntities(edited.document);
    const stale = [...supportEntityIds(edited.document)].filter(
      (id) => JSON.stringify(edited.document.entities[id]) !== JSON.stringify(fresh.entities[id]),
    );
    expect(stale).toEqual([]);
    const loaded = deserializeDocument(serializeDocument(edited.document));
    expect(JSON.stringify(loaded.systems)).toBe(JSON.stringify(edited.document.systems));
    const replayed = execute(edited.document, 'replay_history', {});
    expect(JSON.stringify(getPiping(replayed.document).runs)).toBe(JSON.stringify(getPiping(edited.document).runs));
  });
});

describe('plant sets (probes f, g, i)', () => {
  it('a set of more than 5000 objects in a package is refused with CPY_SET_TOO_LARGE', () => {
    let doc = apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
    doc = apply(doc, 'add_equipment', { name: 'P', mark: 'P-0', location: [0, 0], size: [1000, 500, 800], weight: 10 });
    const packaged = JSON.parse(
      data<{ files: Array<{ content: string }> }>(doc, 'export_plant_set', { objectIds: ['P-0'] }).files[0]?.content ?? '{}',
    );
    const building = packaged.document.building;
    const first = building.elements[Object.keys(building.elements)[0] as string];
    const elements: Record<string, unknown> = {};
    const order: string[] = [];
    for (let k = 0; k < 5001; k += 1) {
      const id = `equipment-${k + 100}`;
      elements[id] = { ...first, id, mark: `Q-${k}`, location: [k * 2000, 0] };
      order.push(id);
    }
    const json = JSON.stringify({
      ...packaged,
      document: { ...packaged.document, building: { ...building, elements, elementOrder: order } },
    });
    expectRefusal(
      apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 }),
      'import_plant_set',
      { json },
      'CPY_SET_TOO_LARGE',
    );
  });

  it('importing the same package twice mints distinct ids and replays to the same document', () => {
    for (const [doc, ids] of [
      [mainDoc(), ['AHU-101']],
      [supportScene(13), [supportScene(13).plant?.piping?.runOrder[0] as string]],
    ] as const) {
      const json = data<{ files: Array<{ content: string }> }>(doc, 'export_plant_set', { objectIds: [...ids] }).files[0]?.content;
      const first = ok(doc, 'import_plant_set', { json, offset: [0, 30000, 0] });
      const second = ok(first.document, 'import_plant_set', { json, offset: [0, 60000, 0] });
      const ids2 = [...Object.keys(second.document.building?.elements ?? {}), ...Object.keys(getPiping(second.document).runs)];
      expect(new Set(ids2).size).toBe(ids2.length);
      const replayed = execute(second.document, 'replay_history', {});
      expect(JSON.stringify(replayed.document.systems)).toBe(JSON.stringify(second.document.systems));
    }
  });

  it('the package does not depend on history length, and a copy without HVAC adds no hvac slice', () => {
    for (const [doc, ids] of [
      [mainDoc(), ['AHU-101']],
      [supportScene(13), [supportScene(13).plant?.piping?.runOrder[0] as string]],
    ] as const) {
      const sha = (d: typeof doc): string =>
        data<{ files: Array<{ sha256: string }> }>(d, 'export_plant_set', { objectIds: [...ids] }).files[0]?.sha256 ?? '';
      expect(sha(apply(doc, 'add_layer', { name: 'Extra' }))).toBe(sha(doc));
    }
    let doc = apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 3000 });
    doc = apply(doc, 'add_equipment', { name: 'Pump', mark: 'P-9', location: [0, 0], size: [1000, 500, 800], weight: 10 });
    expect(
      Object.keys(ok(doc, 'copy_objects_with_relationships', { objectIds: ['P-9'], offset: [0, 5000] }).document.systems ?? {}),
    ).not.toContain('hvac');
  });
});

describe('new kinds (M11 / FU2)', () => {
  it('a run placed in a trench depends on it (relation inTrench), and a copy of the run is not placed in the trench', () => {
    const { doc, runId } = routedPumpToVesselWithTee();
    const withTrench = apply(doc, 'add_trench', {
      name: 'TR-1',
      points: [
        [0, 0],
        [20000, 0],
      ],
      section: { type: 'rectangular', bottomWidth: 600 },
      startInvert: -900,
      endInvert: -900,
      groundElevation: 0,
      contains: [runId],
    });
    const trench = Object.keys(withTrench.civil?.objects ?? {})[0] as string;
    const parents = data<{ parents: Array<{ id: string; relation: string }> }>(withTrench, 'object_relationships', {
      objectId: runId,
      relations: ['inTrench'],
    }).parents;
    expect(parents).toEqual([expect.objectContaining({ id: trench, relation: 'inTrench' })]);
    const copied = ok(withTrench, 'copy_objects_with_relationships', { objectIds: ['P-101', 'V-101', runId], offset: [0, 8000, 0] });
    const replica = (copied.data as { created: Array<{ kind: string; id: string }> }).created.find((item) => item.kind === 'run')
      ?.id as string;
    expect(
      data<{ parents: unknown[] }>(copied.document, 'object_relationships', { objectId: replica, relations: ['inTrench'] }).parents,
    ).toEqual([]);
  });
});
