/** Slab composition and boundaries by reference (S3P-STR-06): set_slab_layers, add_slab layers, add_slab_by_boundary, re-derivation, takeoff per layer, IFC layer set. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { buildingErrors } from '@aec/building/validate';
import { regenerateBuilding } from '@aec/building/evaluate/evaluateElements';
import type { SlabElement } from '@aec/building/types';
import type { TakeoffLine } from '@aec/building/quantities/takeoffBasics';
import type { IfcExport } from '@aec/building/exchange/ifcBuild';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { apply } from '../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { rawBuilding } from './elementEdits';

const BUILD_UP = [
  { material: 'floor finish', thickness: 10, function: 'finish' },
  { material: 'cement screed', thickness: 60, function: 'screed' },
  { material: 'EPS', thickness: 80, function: 'insulation' },
  { material: 'concrete C30', thickness: 200, function: 'structure' },
];

const slabOf = (doc: CadDocument, id = 'slab-1'): SlabElement => {
  const element = doc.building?.elements[id];
  if (element?.category !== 'slab') throw new Error(id);
  return element;
};

/** Grids: A x=0, B x=6000 (vertical), 1 y=0, 2 y=8000 (horizontal). Ids grid-1..grid-4 in that order. */
function gridDoc(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_grid_line', { start: [0, -2000], end: [0, 10000], label: 'A' });
  doc = apply(doc, 'add_grid_line', { start: [6000, -2000], end: [6000, 10000], label: 'B' });
  doc = apply(doc, 'add_grid_line', { start: [-2000, 0], end: [8000, 0], label: '1' });
  doc = apply(doc, 'add_grid_line', { start: [-2000, 8000], end: [8000, 8000], label: '2' });
  return doc;
}

const LOOP = [
  { kind: 'grid', gridId: 'grid-1' },
  { kind: 'grid', gridId: 'grid-3' },
  { kind: 'grid', gridId: 'grid-2' },
  { kind: 'grid', gridId: 'grid-4' },
];

const bbox = (slab: SlabElement): number[] => {
  const xs = slab.boundary.map((point) => point[0]);
  const ys = slab.boundary.map((point) => point[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

describe('set_slab_layers and add_slab composition', () => {
  const base = (): CadDocument =>
    apply(apply(createEmptyDocument(), 'set_units', { units: 'mm' }), 'add_slab', {
      boundary: [
        [0, 0],
        [5000, 0],
        [5000, 4000],
        [0, 4000],
      ],
      thickness: 200,
    });

  it('sets a type and layers from the top face down; thickness is the sum, the material the structure layer; top face stays', () => {
    const doc = base();
    const result = execute(doc, 'set_slab_layers', { slabIds: ['slab-1'], slabType: 'composite floor', layers: BUILD_UP });
    expect(result.summary).toBe(
      'Set a 4-layer build-up (350 total: 10 floor finish + 60 cement screed + 80 EPS + 200 concrete C30) on SL1, type "composite floor".',
    );
    expect(result.affected[0]).toBe('slab-1');
    expect(slabOf(result.document)).toMatchObject({ thickness: 350, material: 'concrete C30', slabType: 'composite floor', offset: 0 });
    const entity = result.document.entities[slabOf(result.document).entityIds[0] as string] as unknown as {
      mesh?: { positions: number[] };
    };
    expect(entity).toBeDefined();
    expectPure(doc, () => execute(doc, 'set_slab_layers', { slabIds: ['slab-1'], layers: BUILD_UP }));
  });

  it('keeps layers when only the type changes, clears them with null, clears the type with null', () => {
    const layered = apply(base(), 'set_slab_layers', { slabIds: ['slab-1'], slabType: 'a', layers: BUILD_UP });
    const retyped = execute(layered, 'set_slab_layers', { slabIds: ['slab-1'], slabType: 'b' });
    expect(retyped.summary).toBe('Set the type of SL1 to "b".');
    expect(slabOf(retyped.document)).toMatchObject({ slabType: 'b', thickness: 350 });
    expect(slabOf(retyped.document).layers).toHaveLength(4);
    const cleared = execute(retyped.document, 'set_slab_layers', { slabIds: ['slab-1'], layers: null, slabType: null });
    expect(cleared.summary).toBe('Removed the build-up of SL1 and its type.');
    expect(slabOf(cleared.document).layers).toBeUndefined();
    expect(slabOf(cleared.document).slabType).toBeUndefined();
    expect(slabOf(cleared.document).thickness).toBe(350);
    const unset = execute(retyped.document, 'set_slab_layers', { slabIds: ['slab-1'], slabType: null });
    expect(unset.summary).toBe('Set the type of SL1 (removed).');
  });

  it.each([
    [{ slabIds: ['slab-9'], layers: BUILD_UP }, /must list existing slabs/],
    [{ slabIds: ['slab-1', 'slab-9'], layers: BUILD_UP }, /must list existing slabs/],
    [{ slabIds: ['slab-1'] }, /give slabType and \/ or layers/],
    [{ slabIds: ['slab-1'], layers: [] }, /1-12/],
    [{ slabIds: ['slab-1'], layers: [{ material: 'x', thickness: 0 }] }, /thickness > 0/],
    [{ slabIds: ['slab-1'], layers: [{ material: ' ', thickness: 5 }] }, /material/],
    [{ slabIds: ['slab-1'], layers: [{ material: 'x', thickness: 5, function: 'glue' }] }, /invalid params/],
    [{ slabIds: ['slab-1'], slabType: 'x'.repeat(61) }, /invalid params/],
    [{ slabIds: 'slab-1', layers: BUILD_UP }, /invalid params/],
  ])('refuses %j', (params, message) => {
    const doc = base();
    expectNoOp(execute(doc, 'set_slab_layers', params), doc, undefined);
    expect(execute(doc, 'set_slab_layers', params).summary).toMatch(message);
  });

  it('add_slab takes layers directly; a thickness that disagrees with their sum is refused', () => {
    const doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    const boundary = [
      [0, 0],
      [5000, 0],
      [5000, 4000],
    ];
    const made = execute(doc, 'add_slab', { boundary, layers: BUILD_UP, slabType: 'slab on grade', role: 'foundation' });
    expect(slabOf(made.document)).toMatchObject({ thickness: 350, slabType: 'slab on grade', role: 'foundation' });
    expect(made.summary).toContain('thickness 350 mm (10 floor finish + 60 cement screed + 80 EPS + 200 concrete C30)');
    expect(execute(doc, 'add_slab', { boundary, layers: BUILD_UP, thickness: 350 }).affected.length).toBeGreaterThan(0);
    expectNoOp(execute(doc, 'add_slab', { boundary, layers: BUILD_UP, thickness: 200 }), doc, "differs from the layers' total 350");
    expectNoOp(execute(doc, 'add_slab', { boundary, layers: [{ material: 'x', thickness: -1 }] }), doc, 'thickness > 0');
  });

  it('takeoff reports area and volume per layer material; the volumes add up to the slab volume', () => {
    const doc = apply(base(), 'set_slab_layers', { slabIds: ['slab-1'], layers: BUILD_UP });
    const lines = (execute(doc, 'quantity_takeoff', {}).data as { lines: TakeoffLine[] }).lines;
    const volume = (material: string): number => lines.find((line) => line.key === `slab-floor.${material}.m3`)?.quantity as number;
    expect(volume('cement screed')).toBeCloseTo(20 * 0.06, 6);
    expect(volume('EPS')).toBeCloseTo(20 * 0.08, 6);
    expect(volume('concrete C30')).toBeCloseTo(20 * 0.2, 6);
    expect(lines.find((line) => line.key === 'slab-floor.EPS.m2')?.quantity).toBeCloseTo(20, 6);
    expect(['floor finish', 'cement screed', 'EPS', 'concrete C30'].reduce((sum, material) => sum + volume(material), 0)).toBeCloseTo(
      20 * 0.35,
      6,
    );
  });

  it('IFC: an IfcMaterialLayerSet with the layers bottom-up (reverse of the listed order) and a usage along Z', () => {
    const doc = apply(base(), 'set_slab_layers', { slabIds: ['slab-1'], slabType: 'composite floor', layers: BUILD_UP });
    const ifc = (execute(doc, 'export_ifc', {}).data as IfcExport).ifc;
    expect(ifc.match(/IFCMATERIALLAYER\(/g)).toHaveLength(4);
    expect(ifc).toContain('IFCMATERIALLAYERSET((');
    expect(ifc).toContain("'composite floor'");
    expect(ifc).toContain('IFCMATERIALLAYERSETUSAGE(');
    expect(ifc).toContain('.AXIS3.,.POSITIVE.');
    const layerNames = [...ifc.matchAll(/IFCMATERIALLAYER\(#\d+,[\d.]+,\$,'([^']+)'/g)].map((match) => match[1]);
    expect(layerNames).toEqual(['concrete C30', 'EPS', 'cement screed', 'floor finish']);
    const plain = (execute(base(), 'export_ifc', {}).data as IfcExport).ifc;
    expect(plain).not.toContain('IFCMATERIALLAYERSET');
  });

  it('validates type and layers on load', () => {
    const doc = apply(base(), 'set_slab_layers', { slabIds: ['slab-1'], slabType: 't', layers: BUILD_UP });
    expect(buildingErrors(doc.building)).toEqual([]);
    const broken = rawBuilding(doc);
    broken.elements['slab-1']!['thickness'] = 400;
    expect(buildingErrors(broken)).toEqual([expect.stringMatching(/add up to the slab thickness/)]);
    broken.elements['slab-1']!['layers'] = 'x';
    expect(buildingErrors(broken)).toEqual([expect.stringMatching(/layers must be/)]);
    const noFunction = rawBuilding(doc);
    delete (noFunction.elements['slab-1']!['layers'] as Array<Record<string, unknown>>)[0]!['function'];
    expect(buildingErrors(noFunction)).toEqual([expect.stringMatching(/needs a function/)]);
    const badType = rawBuilding(doc);
    badType.elements['slab-1']!['slabType'] = 5;
    expect(buildingErrors(badType)).toEqual([expect.stringMatching(/slabType/)]);
  });
});

describe('add_slab_by_boundary', () => {
  it('builds the outline from grid lines; offsets move edges (0 on the line, negative inside, positive outside)', () => {
    const doc = gridDoc();
    const exact = execute(doc, 'add_slab_by_boundary', { edges: LOOP });
    expect(exact.summary).toContain('from 4 referenced edge(s) (grid-1, grid-3, grid-2, grid-4): area 48.00 m²');
    expect(bbox(slabOf(exact.document))).toEqual([0, 0, 6000, 8000]);
    expect(slabOf(exact.document).edges).toHaveLength(4);
    const outside = apply(doc, 'add_slab_by_boundary', { edges: LOOP.map((edge) => ({ ...edge, offset: 300 })) });
    expect(bbox(slabOf(outside))).toEqual([-300, -300, 6300, 8300]);
    const inside = apply(doc, 'add_slab_by_boundary', { edges: LOOP.map((edge) => ({ ...edge, offset: -250 })), thickness: 150 });
    expect(bbox(slabOf(inside))).toEqual([250, 250, 5750, 7750]);
    expect(slabOf(inside).thickness).toBe(150);
    const mixed = apply(doc, 'add_slab_by_boundary', { edges: LOOP.map((edge, index) => ({ ...edge, offset: index === 1 ? 500 : 0 })) });
    expect(bbox(slabOf(mixed))).toEqual([0, -500, 6000, 8000]);
  });

  it('accepts members and fixed lines as edges and takes the level from a member', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_level', { name: 'Deck', elevation: 3000, height: 3000, makeActive: false });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [6000, 0, 0], levelId: 'level-1' });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [6000, -500, 0], end: [6000, 7000, 0], levelId: 'level-1' });
    const result = execute(doc, 'add_slab_by_boundary', {
      edges: [
        { kind: 'member', memberId: 'member-1', offset: -150 },
        { kind: 'member', memberId: 'member-2' },
        { kind: 'line', start: [7000, 5000], end: [-1000, 5000] },
        { kind: 'line', start: [0, 9000], end: [0, -9000], offset: -100 },
      ],
    });
    const slab = slabOf(result.document);
    expect(slab.levelId).toBe('level-1');
    expect(bbox(slab)).toEqual([100, 150, 6000, 5000]);
    expect(slab.edges?.map((edge) => edge.kind)).toEqual(['member', 'member', 'line', 'line']);
  });

  it('follows a moved grid axis and an edited member (re-derived on every regeneration), keeps references', () => {
    const doc = apply(gridDoc(), 'add_slab_by_boundary', { edges: LOOP });
    const moved = apply(doc, 'move_building_element', { elementIds: ['grid-2'], delta: [1500, 0] });
    expect(bbox(slabOf(moved))).toEqual([0, 0, 7500, 8000]);
    expect(slabOf(moved).edges).toEqual(slabOf(doc).edges);
    const regenerated = regenerateBuilding(moved, moved.building as NonNullable<typeof moved.building>);
    expect(bbox(slabOf(regenerated))).toEqual([0, 0, 7500, 8000]);
    let withMember = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    withMember = apply(withMember, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [6000, 0, 0] });
    withMember = apply(withMember, 'add_grid_line', { start: [0, -2000], end: [0, 10000] });
    withMember = apply(withMember, 'add_grid_line', { start: [6000, -2000], end: [6000, 10000] });
    withMember = apply(withMember, 'add_grid_line', { start: [-2000, 8000], end: [8000, 8000] });
    withMember = apply(withMember, 'add_slab_by_boundary', {
      edges: [
        { kind: 'grid', gridId: 'grid-1' },
        { kind: 'member', memberId: 'member-1' },
        { kind: 'grid', gridId: 'grid-2' },
        { kind: 'grid', gridId: 'grid-3' },
      ],
    });
    const edited = apply(withMember, 'update_steel_member', { memberId: 'member-1', start: [0, 1000, 0], end: [6000, 1000, 0] });
    expect(bbox(slabOf(edited))).toEqual([0, 1000, 6000, 8000]);
  });

  it('repairs a stale stored outline on load / replay (regenerate re-derives it)', () => {
    const doc = apply(gridDoc(), 'add_slab_by_boundary', { edges: LOOP });
    const stale = rawBuilding(doc);
    stale.elements['slab-1']!['boundary'] = [
      [1, 1],
      [2, 1],
      [2, 2],
      [1, 2],
    ];
    const loaded = regenerateBuilding(doc, stale as unknown as NonNullable<typeof doc.building>);
    expect(bbox(slabOf(loaded))).toEqual([0, 0, 6000, 8000]);
  });

  it('freezes an edge whose reference is deleted in place, the slab keeps its shape', () => {
    const doc = apply(gridDoc(), 'add_slab_by_boundary', { edges: LOOP.map((edge) => ({ ...edge, offset: 100 })) });
    const before = slabOf(doc).boundary;
    const deleted = apply(doc, 'delete_building_element', { elementIds: ['grid-3'] });
    slabOf(deleted).boundary.forEach((point, index) => {
      expect(point[0]).toBeCloseTo((before[index] as readonly number[])[0] as number, 6);
      expect(point[1]).toBeCloseTo((before[index] as readonly number[])[1] as number, 6);
    });
    expect(slabOf(deleted).edges?.map((edge) => edge.kind)).toEqual(['grid', 'line', 'grid', 'grid']);
    const moved = apply(deleted, 'move_building_element', { elementIds: ['grid-2'], delta: [1000, 0] });
    expect(bbox(slabOf(moved))).toEqual([-100, -100, 7100, 8100]);
  });

  it('move_building_element of the slab alone detaches its references; with every referenced grid it keeps them', () => {
    const doc = apply(gridDoc(), 'add_slab_by_boundary', { edges: LOOP });
    const alone = apply(doc, 'move_building_element', { elementIds: ['slab-1'], delta: [100, 0] });
    expect(slabOf(alone).edges).toBeUndefined();
    expect(bbox(slabOf(alone))).toEqual([100, 0, 6100, 8000]);
    const together = apply(doc, 'move_building_element', {
      elementIds: ['slab-1', 'grid-1', 'grid-2', 'grid-3', 'grid-4'],
      delta: [100, 0],
    });
    expect(slabOf(together).edges).toHaveLength(4);
    expect(bbox(slabOf(together))).toEqual([100, 0, 6100, 8000]);
    const withLine = apply(doc, 'add_slab_by_boundary', {
      edges: [
        { kind: 'line', start: [0, 0], end: [4000, 0] },
        { kind: 'line', start: [4000, 0], end: [4000, 3000] },
        { kind: 'line', start: [4000, 3000], end: [0, 3000] },
        { kind: 'line', start: [0, 3000], end: [0, 0] },
      ],
      offset: -500,
    });
    const shifted = apply(withLine, 'move_building_element', { elementIds: ['slab-2'], delta: [10, 20] });
    expect(slabOf(shifted, 'slab-2').edges?.[0]).toMatchObject({ kind: 'line', start: [10, 20] });
  });

  it('a copy on another level keeps grid edges and drops member edges', () => {
    let doc = gridDoc();
    doc = apply(doc, 'add_level', { name: 'Ground', elevation: 0, height: 3000, makeActive: false });
    doc = apply(doc, 'add_level', { name: 'Upper', elevation: 3000, height: 3000, makeActive: false });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [6000, 0, 0], levelId: 'level-1' });
    doc = apply(doc, 'add_slab_by_boundary', { edges: LOOP, levelId: 'level-1' });
    doc = apply(doc, 'add_slab_by_boundary', {
      edges: [
        { kind: 'member', memberId: 'member-1' },
        { kind: 'grid', gridId: 'grid-2' },
        { kind: 'line', start: [0, 0], end: [6000, 6000] },
      ],
      levelId: 'level-1',
    });
    const copied = apply(doc, 'copy_level_elements', { sourceLevelId: 'level-1', targetLevelIds: ['level-2'], categories: ['slab'] });
    const slabs = Object.values(copied.building?.elements ?? {}).filter(
      (element): element is SlabElement => element.category === 'slab' && element.levelId === 'level-2',
    );
    expect(slabs.map((slab) => slab.edges !== undefined)).toEqual([true, false]);
  });

  it('refuses unusable input with a no-op', () => {
    const doc = gridDoc();
    const two = LOOP.slice(0, 2);
    expectNoOp(execute(doc, 'add_slab_by_boundary', { edges: two }), doc, 'give 3-64 edges');
    expectNoOp(
      execute(doc, 'add_slab_by_boundary', { edges: [...LOOP.slice(0, 3), { kind: 'grid', gridId: 'grid-9' }] }),
      doc,
      'no grid axis / steel member',
    );
    expectNoOp(execute(doc, 'add_slab_by_boundary', { edges: [LOOP[0], LOOP[0], LOOP[1]] }), doc, 'do not form a closed loop');
    expectNoOp(execute(doc, 'add_slab_by_boundary', { edges: LOOP.map((edge) => ({ ...edge, offset: -4000 })) }), doc, 'collapses');
    expectNoOp(execute(doc, 'add_slab_by_boundary', { edges: LOOP, levelId: 'level-9' }), doc, 'level');
    expectNoOp(execute(doc, 'add_slab_by_boundary', { edges: LOOP, thickness: -5 }), doc, 'thickness must be > 0');
    expectNoOp(execute(doc, 'add_slab_by_boundary', { edges: LOOP, layers: [{ material: 'x', thickness: 0 }] }), doc, 'thickness > 0');
    expectNoOp(execute(doc, 'add_slab_by_boundary', { edges: LOOP, offset: 0, role: 'wall' }), doc, 'invalid params');
    expectNoOp(
      execute(doc, 'add_slab_by_boundary', { edges: LOOP.map((edge) => ({ ...edge, offset: 1e12 })) }),
      doc,
      'offsets must be finite',
    );
    const withColumn = apply(doc, 'add_steel_member', {
      profile: 'HEA200',
      role: 'column',
      start: [3000, 3000, 0],
      end: [3000, 3000, 3000],
    });
    expectNoOp(
      execute(withColumn, 'add_slab_by_boundary', { edges: [{ kind: 'member', memberId: 'member-1' }, LOOP[1], LOOP[2]] }),
      withColumn,
      'non-vertical',
    );
  });

  it('refuses a twin, is pure, and layered boundary slabs carry the composition', () => {
    const doc = apply(gridDoc(), 'add_slab_by_boundary', { edges: LOOP, layers: BUILD_UP, slabType: 'screeded floor' });
    expect(slabOf(doc)).toMatchObject({ thickness: 350, slabType: 'screeded floor', material: 'concrete C30' });
    expectNoOp(execute(doc, 'add_slab_by_boundary', { edges: LOOP }), doc, 'already');
    expectPure(doc, () => execute(doc, 'add_slab_by_boundary', { edges: LOOP.map((edge) => ({ ...edge, offset: 50 })) }));
  });

  it('validates edges on load with the command bounds', () => {
    const doc = apply(gridDoc(), 'add_slab_by_boundary', { edges: LOOP });
    expect(buildingErrors(doc.building)).toEqual([]);
    const mutate = (edit: (slab: Record<string, unknown>) => void): unknown => {
      const copy = rawBuilding(doc);
      edit(copy.elements['slab-1']!);
      return copy;
    };
    expect(buildingErrors(mutate((slab) => (slab['edges'] = 'x')))[0]).toMatch(/edges must be 3-64/);
    expect(buildingErrors(mutate((slab) => (slab['edges'] = [{}, {}, {}, {}]))).join()).toMatch(/needs a finite offset/);
    expect(buildingErrors(mutate((slab) => ((slab['edges'] as unknown[])[0] = { kind: 'grid', offset: 0 }))).join()).toMatch(
      /needs a gridId/,
    );
    expect(buildingErrors(mutate((slab) => ((slab['edges'] as unknown[])[0] = { kind: 'member', offset: 0 }))).join()).toMatch(
      /needs a memberId/,
    );
    expect(buildingErrors(mutate((slab) => ((slab['edges'] as unknown[])[0] = { kind: 'line', offset: 0 }))).join()).toMatch(
      /start and end/,
    );
    expect(buildingErrors(mutate((slab) => ((slab['edges'] as unknown[])[0] = { kind: 'blob', offset: 0 }))).join()).toMatch(
      /kind must be/,
    );
    expect(buildingErrors(mutate((slab) => ((slab['edges'] as unknown[]) = (slab['edges'] as unknown[]).slice(0, 3)))).join()).toMatch(
      /one entry per boundary vertex/,
    );
    expect(buildingErrors(mutate((slab) => ((slab['edges'] as unknown[])[1] = 3))).join()).toMatch(/is not an object/);
  });
});

describe('save and load', () => {
  it('a layered boundary slab survives a save / load round trip: same stored fields, same derived body, and a second regeneration changes nothing', () => {
    const doc = apply(gridDoc(), 'add_slab_by_boundary', {
      edges: LOOP.map((edge) => ({ ...edge, offset: 100 })),
      layers: BUILD_UP,
      slabType: 'screeded floor',
    });
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(slabOf(loaded)).toEqual(slabOf(doc));
    expect(loaded.entities[slabOf(loaded).entityIds[0] as string]).toEqual(doc.entities[slabOf(doc).entityIds[0] as string]);
    const again = regenerateBuilding(loaded, loaded.building as NonNullable<typeof loaded.building>);
    expect(again.building).toEqual(loaded.building);
    expect(again.entities).toEqual(loaded.entities);
  });
});
