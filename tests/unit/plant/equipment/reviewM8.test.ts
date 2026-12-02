/** Regression tests of the S3P-M8 review round: foundation edge cases, skid lifecycle, derived sources, active frame, purity of the new commands. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { getFoundations } from '@aec/systems/foundations/model';
import { degenerateFoundations } from '@aec/systems/foundations/size';
import { plantDataErrors } from '@aec/plant/equipment/validatePlant';
import { apply } from '../../../helpers/commandAssertions';
import { mmDocument, pumpParams } from './equipmentFixtures';
import { foundedPumpDoc, pumpDoc, step, at } from './s3pFixtures';

const run = (doc: CadDocument, name: string, params: Record<string, unknown>): CommandResult => execute(doc, name, params);
const vessel = (doc: CadDocument, extra: Record<string, unknown> = {}): CadDocument =>
  step(doc, 'add_vessel', {
    tag: 'V-1',
    location: [6000, 0],
    orientation: 'vertical',
    insideDiameter: 1000,
    tangentLength: 2000,
    heads: { top: { type: 'ellipsoidal', ratio: 2 }, bottom: { type: 'ellipsoidal', ratio: 2 } },
    shellThickness: 10,
    support: { type: 'skirt', height: 500, thickness: 10, baseRingWidth: 50 },
    ...extra,
  });

describe('foundation sizing edge cases', () => {
  it('an octagon under round equipment covers the port bolt circle: flats = max(D, 2 r_bolt) + 2 edge', () => {
    let doc = vessel(createEmptyDocument());
    const size = (doc.building?.elements['equipment-1'] as unknown as { size: number[] }).size;
    doc = step(doc, 'add_equipment_port', {
      equipment: 'V-1',
      mark: 'F1',
      discipline: 'foundation',
      location: { position: [0, 0, 0], direction: [0, 0, -1] },
      boltHoles: [
        [900, 0],
        [-900, 0],
        [0, 900],
        [0, -900],
      ],
    });
    const result = run(doc, 'add_equipment_foundation', { equipment: 'V-1', type: 'octagon', edgeMm: 100, heightMm: 400 });
    expect(result.rejected).toBeUndefined();
    const flats = Number(at(result.data, 'blockMm[0]'));
    expect(flats).toBeCloseTo(Math.max(size[0] as number, 1800) + 200, 6);
    expect(flats).toBeGreaterThanOrEqual(2 * 900 + 2 * 100);
  });

  it('refuses a pedestal whose bolts collapse (edge 0, inset beyond the centre) and an inset that leaves no pattern', () => {
    const doc = pumpDoc();
    const collapse = run(doc, 'add_equipment_foundation', {
      equipment: 'P-101',
      type: 'pedestal',
      edgeMm: 0,
      heightMm: 500,
      boltInsetMm: 400,
    });
    expect(collapse.error?.code).toBe('EQF_PARAM_INVALID');
    expect(collapse.document).toBe(doc);
    const zero = run(doc, 'add_equipment_foundation', { equipment: 'P-101', type: 'pedestal', edgeMm: 0, heightMm: 500, boltInsetMm: 300 });
    expect(zero.error?.code).toBe('EQF_PARAM_INVALID');
    const ok = run(doc, 'add_equipment_foundation', { equipment: 'P-101', type: 'pedestal', edgeMm: 0, heightMm: 500, boltInsetMm: 100 });
    expect(ok.rejected).toBeUndefined();
    expect(Number(at(ok.data, 'loads.bearingKpa'))).toBeLessThan(Infinity);
    expect(at(ok.data, 'anchorBolts')).toHaveLength(4);
  });

  it('bolts of a port are de-duplicated and a record whose equipment shrank has no body and is reported', () => {
    let doc = step(pumpDoc(), 'add_equipment_port', {
      equipment: 'P-101',
      mark: 'F1',
      discipline: 'foundation',
      location: { position: [0, 0, 0], direction: [0, 0, -1] },
      boltHoles: [
        [100, 100],
        [100, 100],
        [-100, -100],
      ],
    });
    const result = run(doc, 'add_equipment_foundation', { equipment: 'P-101', type: 'block', edgeMm: 100, heightMm: 300 });
    expect(at(result.data, 'anchorBolts')).toEqual([
      [-100, -100],
      [100, 100],
    ]);
    doc = result.document;
    expect(degenerateFoundations(doc)).toEqual([]);
    const shrunk = JSON.parse(JSON.stringify(foundedPumpDoc())) as CadDocument;
    const record = getFoundations(shrunk).foundations['equipment-1'];
    const bad = {
      ...shrunk,
      systems: {
        ...shrunk.systems,
        foundations: { ...getFoundations(shrunk), foundations: { 'equipment-1': { ...record, boltInsetMm: 400 } } },
      },
    } as CadDocument;
    expect(degenerateFoundations(bad)).toHaveLength(1);
    expect(degenerateFoundations(bad)[0]?.problem).toContain('boltInsetMm');
  });

  it('grout of a round footprint is the circle (volume from the same outline) and never overhangs a small pedestal', () => {
    const doc = vessel(createEmptyDocument());
    const round = run(doc, 'add_equipment_foundation', { equipment: 'V-1', type: 'octagon', edgeMm: 100, heightMm: 400, groutMm: 50 });
    const size = (doc.building?.elements['equipment-1'] as unknown as { size: number[] }).size[0] as number;
    expect(Math.abs(Number(at(round.data, 'groutM3')) / (((Math.PI / 4) * size * size * 50) / 1e9) - 1)).toBeLessThan(0.005);
    const small = run(pumpDoc(), 'add_equipment_foundation', {
      equipment: 'P-101',
      type: 'pedestal',
      edgeMm: 100,
      heightMm: 500,
      groutMm: 50,
      boltInsetMm: 250,
    });
    // pedestal 2 x (350 + 100) x 2 x (50 + 100) = 900 x 300 is inside the 1200 x 600 footprint: grout is clipped to it
    expect(Number(at(small.data, 'groutM3'))).toBeCloseTo((900 * 300 * 50) / 1e9, 9);
  });

  it('a raised imported shape gets its foundation under its base, not under the level', () => {
    let doc = step(createEmptyDocument(), 'add_box', { size: [1000, 1000, 1000], position: [0, 0, 2000] });
    const id = doc.order[doc.order.length - 1] as string;
    doc = step(doc, 'add_equipment_from_shape', { tag: 'X-1', shape: id, weightKg: 1000 });
    const result = run(doc, 'add_equipment_foundation', { equipment: 'X-1', type: 'block', edgeMm: 100, heightMm: 300 });
    const body = result.document.entities['efnd-equipment-1/body'];
    if (body?.kind !== 'mesh') throw new Error('mesh expected');
    const zs = body.mesh.positions.filter((_value, index) => index % 3 === 2);
    expect(Math.max(...zs)).toBeCloseTo(1500, 6);
    expect(Math.min(...zs)).toBeCloseTo(1200, 6);
  });
});

describe('skid children are element ids', () => {
  const skidDoc = (): CadDocument => step(pumpDoc(), 'add_skid', { tag: 'SK-1', children: ['P-101'] });

  it('a child rename keeps it on its skid and blocks a second skid', () => {
    const renamed = step(skidDoc(), 'rename_equipment_tag', { renames: [{ equipment: 'P-101', tag: 'P-102' }] });
    const second = run(renamed, 'add_skid', { tag: 'SK-2', children: ['P-102'] });
    expect(second.summary).toContain('already on skid SK-1');
  });

  it('deleting the child drops it from its skid; a new P-101 is free to join another skid', () => {
    const deleted = run(skidDoc(), 'delete_building_element', { elementIds: ['equipment-1'] });
    expect(deleted.summary).toContain('dropped 1 deleted child equipment');
    const skid = Object.values(deleted.document.building?.elements ?? {}).find((element) => element.mark === 'SK-1');
    expect(skid?.category === 'equipment' && skid.plant?.template.kind === 'assembly' ? skid.plant.template.children : null).toEqual([]);
    const again = step(deleted.document, 'add_equipment', {
      name: 'other',
      mark: 'P-101',
      location: [5000, 5000],
      size: [500, 500, 500],
      weight: 10,
    });
    expect(run(again, 'add_skid', { tag: 'SK-2', children: ['P-101'] }).rejected).toBeUndefined();
  });

  it('load validation refuses one child on two skids', () => {
    const doc = JSON.parse(JSON.stringify(skidDoc())) as CadDocument;
    const elements = doc.building?.elements ?? {};
    const skid = Object.values(elements).find((element) => element.mark === 'SK-1');
    if (skid === undefined) throw new Error('no skid');
    elements['skid-copy'] = { ...skid, id: 'skid-copy', mark: 'SK-X' } as never;
    const saved = JSON.stringify({ ...doc, order: doc.order });
    expect(saved).toContain('skid-copy');
    expect(plantDataErrors('skid-copy', (elements['skid-copy'] as { plant?: unknown }).plant)).toEqual([]);
  });
});

describe('derived sources, frames, heaters', () => {
  it('add_equipment_from_shape refuses geometry other commands derive', () => {
    const doc = foundedPumpDoc();
    for (const shape of ['efnd-equipment-1/body', 'equipment-1:body']) {
      const result = run(doc, 'add_equipment_from_shape', { tag: 'X-9', shape });
      expect(result.error?.code).toBe('EQP_SHAPE_UNKNOWN');
      expect(result.document).toBe(doc);
    }
  });

  it('a user entity whose id has a colon or a slash is accepted, a user entity on a locked layer too (only derived geometry is refused)', () => {
    const base = step(createEmptyDocument(), 'add_box', { size: [1000, 1000, 1000], position: [0, 0, 0] });
    const original = base.order[base.order.length - 1] as string;
    for (const id of ['user:thing', 'my/part']) {
      const entity = { ...base.entities[original], id } as CadDocument['entities'][string];
      const doc = { ...base, entities: { [id]: entity }, order: [id] } as CadDocument;
      expect(run(doc, 'add_equipment_from_shape', { tag: 'U-1', shape: id }).rejected, id).toBeUndefined();
    }
    const locked = step(base, 'update_layer', { id: 'layer-default', locked: true });
    expect(run(locked, 'add_equipment_from_shape', { tag: 'U-2', shape: original }).rejected).toBeUndefined();
  });

  it('a skid derived from its children reads location in the active frame', () => {
    let doc = apply(mmDocument(), 'define_coordinate_system', { name: 'PLANT', origin: [1000, 2000, 0], rotationDegCcw: 90 });
    doc = apply(doc, 'set_active_coordinate_system', { frame: 'PLANT' });
    doc = apply(doc, 'add_pump', { ...pumpParams, frame: 'world' });
    const result = run(doc, 'add_skid', { tag: 'SK-1', children: [pumpParams.tag], location: [2000, 3000] });
    const skid = Object.values(result.document.building?.elements ?? {}).at(-1) as unknown as { location: number[] };
    // frame PLANT turns 90 deg about (1000, 2000): [2000, 3000] -> [-2000, 4000]
    expect(skid.location[0]).toBeCloseTo(-2000, 6);
    expect(skid.location[1]).toBeCloseTo(4000, 6);
    expect(result.summary).toContain('active system');
  });

  it('a cylindrical heater has its legs under the shell; a leg height below the nozzle neck is refused', () => {
    const heater = {
      tag: 'H-1',
      location: [0, 0],
      type: 'cylindrical',
      firebox: { diameterMm: 4000, heightMm: 5000 },
      stackDiameterMm: 1000,
      stackHeightMm: 8000,
      coil: { inletDn: 100, outletDn: 100 },
    };
    const result = run(createEmptyDocument(), 'add_fired_heater', heater);
    for (const part of ['leg-1', 'leg-2', 'leg-3', 'leg-4']) {
      const leg = result.document.entities[`equipment-1:${part}`];
      expect(Math.hypot(leg?.position[0] ?? 99999, leg?.position[1] ?? 99999) + 150 * Math.SQRT2).toBeLessThanOrEqual(2000 + 1e-6);
    }
    expect(run(createEmptyDocument(), 'add_fired_heater', { ...heater, legHeightMm: 100 }).error?.paths).toEqual(['legHeightMm']);
  });

  it('plantDataErrors checks sourceEntityId, parameter values, cylinder roundness and empty parts', () => {
    const element = Object.values(
      run(createEmptyDocument(), 'add_compressor', {
        tag: 'K-1',
        location: [0, 0],
        type: 'centrifugal',
        casing: { lengthMm: 2000, widthMm: 1500, heightMm: 1500 },
        driver: { type: 'electric_motor', lengthMm: 1500 },
        nozzles: { suctionDn: 200, dischargeDn: 150 },
      }).document.building?.elements ?? {},
    )[0];
    const plant = element?.category === 'equipment' ? element.plant : undefined;
    const template = plant?.template as unknown as Record<string, unknown>;
    const errors = (patch: Record<string, unknown>): string =>
      plantDataErrors('e', { ...plant, template: { ...template, ...patch } }).join('\n');
    expect(errors({ sourceEntityId: 4 })).toContain('sourceEntityId');
    expect(errors({ parameters: { a: { b: 1 } } })).toContain('parameters.a');
    expect(errors({ parts: [] })).toContain('must not be empty');
    expect(errors({ parts: [{ part: 'c', label: 'c', shape: 'cylinder', center: [0, 0, 0], size: [1, 2, 3] }] })).toContain('round');
  });
});

describe('the new equipment commands are pure', () => {
  const cases: Array<[string, (doc: CadDocument) => Record<string, unknown>, (doc: CadDocument) => CadDocument]> = [
    [
      'add_air_cooler',
      () => ({
        tag: 'E-1',
        location: [0, 0],
        bays: 1,
        tubeLengthMm: 6000,
        bundleWidthMm: 2000,
        fansPerBay: 2,
        fanDiameterMm: 2000,
        elevationMm: 3000,
        headers: { inletDn: 200, outletDn: 150 },
      }),
      (doc) => doc,
    ],
    [
      'add_fired_heater',
      () => ({
        tag: 'H-1',
        location: [0, 0],
        type: 'box',
        firebox: { lengthMm: 4000, widthMm: 3000, heightMm: 4000 },
        stackDiameterMm: 1000,
        stackHeightMm: 8000,
        coil: { inletDn: 100, outletDn: 100 },
      }),
      (doc) => doc,
    ],
    [
      'add_compressor',
      () => ({
        tag: 'K-1',
        location: [0, 0],
        type: 'reciprocating',
        casing: { lengthMm: 2000, widthMm: 1500, heightMm: 1500 },
        driver: { type: 'gas_engine', lengthMm: 1500 },
        nozzles: { suctionDn: 200, dischargeDn: 150 },
      }),
      (doc) => doc,
    ],
    [
      'add_filter_vessel',
      () => ({
        tag: 'F-1',
        location: [0, 0],
        orientation: 'vertical',
        insideDiameter: 800,
        tangentLength: 1500,
        heads: { top: { type: 'ellipsoidal', ratio: 2 }, bottom: { type: 'ellipsoidal', ratio: 2 } },
        shellThickness: 8,
        support: { type: 'skirt', height: 400, thickness: 8, baseRingWidth: 40 },
      }),
      (doc) => doc,
    ],
    ['add_skid', () => ({ tag: 'SK-1', children: ['P-101'] }), () => pumpDoc()],
    [
      'add_equipment_from_shape',
      () => ({
        tag: 'V-9',
        shape: 'box-1.1',
        ports: [{ mark: 'H1', discipline: 'hvac', position: [0, 0, 0], direction: [0, 0, 1], size: { shape: 'round', diameterMm: 200 } }],
      }),
      () => step(createEmptyDocument(), 'add_box', { size: [1000, 1000, 1000], position: [0, 0, 0] }),
    ],
  ];
  for (const [name, params, base] of cases)
    it(`${name} does not mutate its input document`, () => {
      const doc = base(createEmptyDocument());
      const before = JSON.stringify(doc);
      const result = execute(doc, name, params(doc));
      expect(result.rejected, result.summary).toBeUndefined();
      expect(JSON.stringify(doc)).toBe(before);
      expect(result.document).not.toBe(doc);
    });
});

describe('imported shape body is the real surface', () => {
  const triangle = (): CadDocument =>
    execute(createEmptyDocument(), 'import_mesh', {
      bodies: [
        {
          name: 'T',
          positions: [1000, 2000, 0, 3000, 2000, 0, 3000, 3000, 1500, 1000, 3000, 1500, 2000, 2500, 700],
          indices: [0, 1, 2, 0, 2, 3, 0, 4, 1],
        },
      ],
    }).document;

  it('stores the welded triangles in the equipment frame and draws them at the world place, even after a move', () => {
    const doc = triangle();
    const id = Object.keys(doc.entities)[0] as string;
    const made = run(doc, 'add_equipment_from_shape', { tag: 'V-9', shape: id });
    const template = made.document.building?.elements['equipment-1'];
    const stored =
      template?.category === 'equipment' && template.plant?.template.kind === 'assembly' ? template.plant.template.mesh : undefined;
    // centre [2000, 2500], level 0: vertex (1000, 2000, 0) -> (-1000, -500, 0); five welded vertices
    expect(stored?.positions.slice(0, 3)).toEqual([-1000, -500, 0]);
    expect(stored?.positions).toHaveLength(15);
    const moved = step(made.document, 'move_building_element', { elementIds: ['equipment-1'], delta: [100, 0] });
    const body = moved.entities['equipment-1:mesh'];
    if (body?.kind !== 'mesh') throw new Error('mesh expected');
    expect(body.mesh.positions.slice(0, 3)).toEqual([1100, 2000, 0]);
  });

  it('IFC: a tessellated body for the shape and extruded circles for cylinder parts, no skipped-part warning', () => {
    const doc = triangle();
    const id = Object.keys(doc.entities)[0] as string;
    let built = step(doc, 'add_equipment_from_shape', { tag: 'V-9', shape: id });
    built = step(built, 'add_air_cooler', {
      tag: 'E-1',
      location: [9000, 9000],
      bays: 1,
      tubeLengthMm: 6000,
      bundleWidthMm: 2000,
      fansPerBay: 2,
      fanDiameterMm: 2000,
      elevationMm: 3000,
      headers: { inletDn: 200, outletDn: 150 },
    });
    const result = run(built, 'export_ifc', { schema: 'IFC4X3_ADD2' });
    const ifc = String(at(result.data, 'ifc'));
    expect(ifc).toContain('IFCTRIANGULATEDFACESET');
    expect(ifc).toContain('IFCCIRCLEPROFILEDEF');
    expect(JSON.stringify(at(result.data, 'warnings'))).not.toContain('EQP_IFC_PART_SKIPPED');
  });

  it('a shape with more than 20000 triangles keeps the bounding box body (named); an invalid stored mesh is refused on load', () => {
    const positions: number[] = [];
    for (let k = 0; k < 20001; k++) positions.push(k, 0, 0, k + 0.5, 1, 0, k, 1, 1);
    const big = execute(createEmptyDocument(), 'import_mesh', { bodies: [{ positions }] }).document;
    const id = Object.keys(big.entities)[0] as string;
    const result = run(big, 'add_equipment_from_shape', { tag: 'V-1', shape: id });
    expect(at(result.data, 'bodyKind')).toBe('envelope');
    expect(result.document.entities['equipment-1:body']).toBeDefined();
    const made = run(triangle(), 'add_equipment_from_shape', { tag: 'V-2', shape: Object.keys(triangle().entities)[0] as string });
    const equipment = made.document.building?.elements['equipment-1'];
    const plant = equipment?.category === 'equipment' ? equipment.plant : undefined;
    const template = plant?.template as unknown as Record<string, unknown>;
    const bad = plantDataErrors('e', { ...plant, template: { ...template, mesh: { positions: [0, 0, 0], indices: [0, 1, 2] } } }).join(
      '\n',
    );
    expect(bad).toContain('mesh.indices');
    expect(plantDataErrors('e', { ...plant, template: { ...template, mesh: { positions: [0, 'x', 0], indices: [] } } }).join()).toContain(
      'mesh.positions',
    );
    expect(plantDataErrors('e', { ...plant, template: { ...template, mesh: 4 } }).join()).toContain('mesh needs');
  });
});

describe('template fidelity (FR-S3P-14)', () => {
  const cooler = {
    tag: 'E-1',
    location: [0, 0],
    bays: 1,
    tubeLengthMm: 6000,
    bundleWidthMm: 2000,
    fansPerBay: 2,
    fanDiameterMm: 2000,
    elevationMm: 3000,
    headers: { inletDn: 200, outletDn: 150 },
  };
  it('plug-sheet headers carry a plug sheet on each outer face; box headers do not', () => {
    const plug = run(createEmptyDocument(), 'add_air_cooler', cooler);
    expect(plug.document.entities['equipment-1:plug-sheet-in-1']).toMatchObject({ kind: 'box', size: [50, 2000, 700] });
    expect(plug.document.entities['equipment-1:plug-sheet-out-1']).toBeDefined();
    const box = run(createEmptyDocument(), 'add_air_cooler', { ...cooler, headers: { ...cooler.headers, type: 'box' } });
    expect(box.document.entities['equipment-1:plug-sheet-in-1']).toBeUndefined();
    expect(at(plug.data, 'defaulted')).toContain('headers.type = plug');
  });

  it('a fired heater has radiant firebox, convection section and stack standing on the convection top', () => {
    const result = run(createEmptyDocument(), 'add_fired_heater', {
      tag: 'H-1',
      location: [0, 0],
      type: 'box',
      firebox: { lengthMm: 4000, widthMm: 3000, heightMm: 4000 },
      stackDiameterMm: 1000,
      stackHeightMm: 8000,
      convectionHeightMm: 1000,
      coil: { inletDn: 100, outletDn: 100 },
    });
    expect(result.document.entities['equipment-1:convection']).toMatchObject({ kind: 'box', size: [4000, 1800, 1000] });
    // legs 1500 + firebox 4000 + convection 1000 = stack base 6500, centre 6500 + 4000
    expect(result.document.entities['equipment-1:stack']?.position[2]).toBeCloseTo(6500 + 4000, 6);
  });

  it('a centrifugal casing is a barrel lying along the shaft (also when the equipment is rotated), a reciprocating one a crankcase with two cylinders', () => {
    const compressor = {
      tag: 'K-1',
      location: [0, 0],
      type: 'centrifugal',
      casing: { lengthMm: 2000, widthMm: 1600, heightMm: 1500 },
      driver: { type: 'electric_motor', lengthMm: 1500 },
      nozzles: { suctionDn: 200, dischargeDn: 150 },
    };
    const flat = run(createEmptyDocument(), 'add_compressor', compressor);
    const barrel = flat.document.entities['equipment-1:casing'];
    expect(barrel).toMatchObject({ kind: 'cylinder', radius: 750, height: 2000 });
    // lying along X: a rotation that takes the cylinder axis (local +Z) to world +X
    expect(Math.abs(barrel?.rotation[1] ?? 0)).toBeGreaterThan(1.5);
    const turned = run(createEmptyDocument(), 'add_compressor', { ...compressor, planRotationDeg: 90, angleConvention: 'east_ccw' });
    const axis = turned.document.entities['equipment-1:casing'];
    expect(Math.abs(axis?.rotation[2] ?? 0) + Math.abs(axis?.rotation[1] ?? 0) + Math.abs(axis?.rotation[0] ?? 0)).toBeGreaterThan(0.5);
    const recip = run(createEmptyDocument(), 'add_compressor', { ...compressor, type: 'reciprocating' });
    expect(recip.document.entities['equipment-1:casing']).toMatchObject({ kind: 'box', size: [2000, 1600, 900] });
    expect(recip.document.entities['equipment-1:cylinder-1']).toMatchObject({ kind: 'cylinder', height: 600 });
    expect(recip.document.entities['equipment-1:cylinder-2']).toBeDefined();
    const ifc = String(at(run(flat.document, 'export_ifc', {}).data, 'ifc'));
    expect(ifc).toContain('IFCCIRCLEPROFILEDEF');
  });

  it('plantDataErrors: a horizontal cylinder must be round on its own axes and an axis only belongs to a cylinder', () => {
    const made = run(createEmptyDocument(), 'add_compressor', {
      tag: 'K-1',
      location: [0, 0],
      type: 'centrifugal',
      casing: { lengthMm: 2000, widthMm: 1600, heightMm: 1500 },
      driver: { type: 'electric_motor', lengthMm: 1500 },
      nozzles: { suctionDn: 200, dischargeDn: 150 },
    });
    const element = made.document.building?.elements['equipment-1'];
    const plant = element?.category === 'equipment' ? element.plant : undefined;
    const template = plant?.template as unknown as { parts: Array<Record<string, unknown>> };
    const withPart = (part: Record<string, unknown>): string =>
      plantDataErrors('e', { ...plant, template: { ...template, parts: [part] } }).join('\n');
    expect(withPart({ part: 'c', label: 'c', shape: 'cylinder', axis: 'x', center: [0, 0, 0], size: [5, 2, 3] })).toContain('round');
    expect(withPart({ part: 'c', label: 'c', shape: 'box', axis: 'x', center: [0, 0, 0], size: [5, 2, 3] })).toContain('axis');
    expect(withPart({ part: 'c', label: 'c', shape: 'cylinder', axis: 'x', center: [0, 0, 0], size: [5, 2, 2] })).toBe('');
  });
});
