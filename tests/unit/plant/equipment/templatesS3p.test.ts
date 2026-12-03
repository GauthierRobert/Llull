/**
 * Gap 12 S3P-M8, FR-S3P-14 / 16, VC-S3P-16: air cooler, fired heater, compressor, filter vessel, skid and equipment from an imported shape. Each is tagged equipment
 * (nozzles as ports, weights, datasheet, check, clash, IFC) of the assembly template.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { EquipmentElement } from '@aec/building/types';
import { plantDataErrors } from '@aec/plant/equipment/validatePlant';
import type { CommandResult } from '@core/commands/types';
import { pumpDoc, step, type Loose, at } from './s3pFixtures';

const run = (doc: CadDocument, name: string, params: Record<string, unknown>): CommandResult => execute(doc, name, params);
const out = (result: CommandResult): Loose => result.data as Loose;
const equipment = (doc: CadDocument, tag: string): EquipmentElement => {
  const found = Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'equipment' && element.mark === tag);
  if (found?.category !== 'equipment') throw new Error(`no equipment ${tag}`);
  return found;
};
const entitiesOf = (doc: CadDocument, id: string): string[] => Object.keys(doc.entities).filter((key) => key.startsWith(`${id}:`));

const COOLER = {
  tag: 'E-201',
  location: [0, 12000],
  bays: 2,
  tubeLengthMm: 9000,
  bundleWidthMm: 3000,
  fansPerBay: 2,
  fanDiameterMm: 3600,
  elevationMm: 8000,
  headers: { inletDn: 200, outletDn: 150 },
  weightKg: 42000,
} as const;
const COMPRESSOR = {
  tag: 'K-301',
  location: [12000, 0],
  type: 'centrifugal',
  casing: { lengthMm: 2500, widthMm: 1800, heightMm: 1600 },
  driver: { type: 'electric_motor', lengthMm: 2200 },
  nozzles: { suctionDn: 300, dischargeDn: 250 },
  weightKg: 18000,
} as const;
const HEATER = {
  tag: 'H-101',
  location: [-8000, 0],
  type: 'box',
  firebox: { lengthMm: 6000, widthMm: 3000, heightMm: 5000 },
  stackDiameterMm: 1200,
  stackHeightMm: 15000,
  coil: { inletDn: 150, outletDn: 200 },
} as const;

describe('add_air_cooler', () => {
  it('VC-S3P-16: 2 bays make 4 header nozzles (inlet DN200 / outlet DN150), vertical on the header tops', () => {
    const result = run(createEmptyDocument(), 'add_air_cooler', COOLER);
    expect(result.rejected).toBeUndefined();
    expect(out(result)['ports']).toEqual(['E-201:I1', 'E-201:O1', 'E-201:I2', 'E-201:O2']);
    expect(at(out(result), 'warnings[0].code')).toBe('EQP_FAN_WIDER_THAN_BUNDLE');
    const element = equipment(result.document, 'E-201');
    const ports = out(run(result.document, 'equipment_ports', { equipment: 'E-201' }))['ports'] as Record<string, Loose>;
    expect(ports['E-201:I1']).toMatchObject({ dn: 200, discipline: 'piping', direction: [0, 0, 1], service: 'inlet' });
    expect(ports['E-201:O2']).toMatchObject({ dn: 150, service: 'outlet' });
    // bundles 700 high from 8000; header centre x = -(4500 + 200); inlet face at 8700 + 200
    expect(at(ports, 'E-201:I1.position[2]')).toBe(8900);
    expect(at(ports, 'E-201:I1.position[0]')).toBe(-4700);
    expect(at(ports, 'E-201:I1.position[1]')).toBe(12000 - 1500);
    expect(at(ports, 'E-201:I2.position[1]')).toBe(12000 + 1500);
    expect(element.weight).toBe(42000);
    expect(element.size[0]).toBe(9900);
    // the 3600 mm fan rings overhang the 3000 mm bays by 300 mm each side
    expect(element.size[1]).toBeCloseTo(6600, 6);
    expect(element.size[2]).toBe(8700);
  });

  it('derives bundles, headers, plenums, fan rings and columns; induced draft puts the fans above', () => {
    const forced = run(createEmptyDocument(), 'add_air_cooler', COOLER).document;
    const ids = entitiesOf(forced, 'equipment-1');
    for (const part of ['bundle-1', 'header-in-2', 'header-out-1', 'plenum-2', 'fan-ring-1-2', 'column-1a', 'nozzle-I1'])
      expect(ids).toContain(`equipment-1:${part}`);
    expect(forced.entities['equipment-1:fan-ring-2-1']).toMatchObject({ kind: 'cylinder', radius: 1800, height: 300 });
    const induced = run(createEmptyDocument(), 'add_air_cooler', { ...COOLER, draft: 'induced' });
    const ring = induced.document.entities['equipment-1:fan-ring-1-1'];
    expect(ring?.position[2]).toBeGreaterThan(8700);
    expect(equipment(induced.document, 'E-201').size[2]).toBeGreaterThan(9000);
  });

  it('refuses fans that do not fit, forced fans below the floor, duplicate tags and unknown ratings', () => {
    const empty = createEmptyDocument();
    const wide = run(empty, 'add_air_cooler', { ...COOLER, fansPerBay: 4 });
    expect(wide.error?.code).toBe('EQP_PARAM_INVALID');
    expect(wide.document).toBe(empty);
    expect(run(empty, 'add_air_cooler', { ...COOLER, elevationMm: 1000 }).error?.code).toBe('EQP_PARAM_INVALID');
    expect(run(empty, 'add_air_cooler', { ...COOLER, rating: 'XX' }).error?.code).toBe('EQP_RATING_UNKNOWN');
    const doc = run(empty, 'add_air_cooler', COOLER).document;
    expect(run(doc, 'add_air_cooler', COOLER).error?.code).toBe('EQP_TAG_DUPLICATE');
  });
});

describe('add_fired_heater', () => {
  it('box heater: firebox on legs, stack, 2 default burners and the coil nozzles', () => {
    const result = run(createEmptyDocument(), 'add_fired_heater', HEATER);
    expect(out(result)['ports']).toEqual(['H-101:B1', 'H-101:B2', 'H-101:CI', 'H-101:CO']);
    expect(out(result)['defaulted']).toContain('burners = 2 x DN150');
    const element = equipment(result.document, 'H-101');
    expect(element.size[2]).toBe(1500 + 5000 + 1250 + 15000);
    expect(element.weight).toBe(0);
    const ports = out(run(result.document, 'equipment_ports', {}))['ports'] as Record<string, Loose>;
    expect(at(ports, 'H-101:B1.direction')).toEqual([0, 0, -1]);
    expect(ports['H-101:CI']).toMatchObject({ dn: 150, service: 'coil inlet', direction: [-1, 0, 0] });
    expect(at(ports, 'H-101:CO.position[0]')).toBe(-8000 + 3000 + 200);
  });

  it('cylindrical heater with 3 burners of DN100 and custom legs', () => {
    const result = run(createEmptyDocument(), 'add_fired_heater', {
      ...HEATER,
      type: 'cylindrical',
      firebox: { diameterMm: 4000, heightMm: 8000 },
      burners: { count: 3, dn: 100 },
      legHeightMm: 2000,
      weightKg: 90000,
    });
    expect(out(result)['burners']).toBe(3);
    expect(entitiesOf(result.document, 'equipment-1')).toContain('equipment-1:firebox');
    expect(result.document.entities['equipment-1:firebox']).toMatchObject({ kind: 'cylinder', radius: 2000, height: 8000 });
    expect(equipment(result.document, 'H-101').weight).toBe(90000);
  });

  it('refuses a box without length / width and a cylinder without diameter, with the param path', () => {
    const empty = createEmptyDocument();
    const box = run(empty, 'add_fired_heater', { ...HEATER, firebox: { heightMm: 5000 } });
    expect(box.error?.code).toBe('EQP_PARAM_INVALID');
    expect(box.error?.paths).toEqual(['firebox.lengthMm']);
    const round = run(empty, 'add_fired_heater', { ...HEATER, type: 'cylindrical', firebox: { heightMm: 5000 } });
    expect(round.error?.paths).toEqual(['firebox.diameterMm']);
  });
});

describe('add_compressor', () => {
  it('centrifugal: S1 side suction DN300, D1 vertical discharge DN250, driver and casing on a default skid, clearance 1500', () => {
    const result = run(createEmptyDocument(), 'add_compressor', COMPRESSOR);
    expect(out(result)['ports']).toEqual(['K-301:S1', 'K-301:D1']);
    expect(out(result)['skid']).toEqual({ lengthMm: 4850 + 600, widthMm: 1800 + 600, heightMm: 250 });
    expect(out(result)['maintenanceEnvelope']).toEqual({ clearance: 1500 });
    const element = equipment(result.document, 'K-301');
    expect(element.clearance).toBe(1500);
    expect(element.size).toEqual([5450, 2400, 250 + 1600]);
    const ports = out(run(result.document, 'equipment_ports', {}))['ports'] as Record<string, Loose>;
    expect(ports['K-301:S1']).toMatchObject({ dn: 300, direction: [0, 1, 0] });
    expect(ports['K-301:D1']).toMatchObject({ dn: 250, direction: [0, 0, 1] });
    expect(element.plant?.template).toMatchObject({ kind: 'assembly', type: 'compressor', rotating: true });
  });

  it('reciprocating on an explicit skid with custom driver size and clearance', () => {
    const result = run(createEmptyDocument(), 'add_compressor', {
      ...COMPRESSOR,
      type: 'reciprocating',
      skid: { lengthMm: 7000, widthMm: 3000, heightMm: 400 },
      driver: { type: 'gas_engine', lengthMm: 3000, widthMm: 1500, heightMm: 1200 },
      clearance: 2000,
    });
    const ports = out(run(result.document, 'equipment_ports', {}))['ports'] as Record<string, Loose>;
    expect(at(ports, 'K-301:S1.direction')).toEqual([0, 0, 1]);
    expect(equipment(result.document, 'K-301').size).toEqual([7000, 3000, 400 + 1600]);
    expect(equipment(result.document, 'K-301').clearance).toBe(2000);
    expect(out(result)['defaulted']).not.toContain('clearance = 1500 mm (maintenance envelope)');
  });

  it('refuses a duplicate tag and an unknown DN rating', () => {
    const doc = run(createEmptyDocument(), 'add_compressor', COMPRESSOR).document;
    expect(run(doc, 'add_compressor', COMPRESSOR).error?.code).toBe('EQP_TAG_DUPLICATE');
    expect(run(createEmptyDocument(), 'add_compressor', { ...COMPRESSOR, nozzles: { suctionDn: 7, dischargeDn: 250 } }).error?.code).toBe(
      'EQP_RATING_UNKNOWN',
    );
  });
});

describe('add_filter_vessel', () => {
  const VESSEL = {
    tag: 'F-101',
    location: [0, 0],
    orientation: 'vertical',
    insideDiameter: 800,
    tangentLength: 1500,
    heads: { top: { type: 'ellipsoidal', ratio: 2 }, bottom: { type: 'ellipsoidal', ratio: 2 } },
    shellThickness: 8,
    support: { type: 'skirt', height: 400, thickness: 8, baseRingWidth: 40 },
  } as const;

  it('is a vessel named after its filter type, with the vessel weights and nozzles', () => {
    const result = run(createEmptyDocument(), 'add_filter_vessel', { ...VESSEL, filterType: 'strainer' });
    expect(result.rejected).toBeUndefined();
    const element = equipment(result.document, 'F-101');
    expect(element.name).toBe('strainer F-101');
    expect(element.plant?.template.kind).toBe('vessel');
    expect(out(result)['filterType']).toBe('strainer');
    const plain = run(createEmptyDocument(), 'add_filter_vessel', { ...VESSEL, name: 'Basket filter' });
    expect(equipment(plain.document, 'F-101').name).toBe('Basket filter');
    expect(out(plain)['filterType']).toBe('filter');
    const same = run(createEmptyDocument(), 'add_vessel', VESSEL);
    expect(equipment(same.document, 'F-101').weight).toBe(element.weight);
  });

  it('refuses a duplicate tag and a bad level like add_vessel', () => {
    const doc = run(createEmptyDocument(), 'add_filter_vessel', VESSEL).document;
    expect(run(doc, 'add_filter_vessel', VESSEL).error?.code).toBe('EQP_TAG_DUPLICATE');
    expect(run(doc, 'add_filter_vessel', { ...VESSEL, tag: 'F-2', levelId: 'nope' }).error?.code).toBe('EQP_PARAM_INVALID');
  });
});

describe('add_skid', () => {
  const twoMachines = (): CadDocument =>
    step(
      step(createEmptyDocument(), 'add_equipment', { name: 'Pump', mark: 'P-1', location: [0, 0], size: [1200, 600, 800], weight: 650 }),
      'add_equipment',
      { name: 'Motor', mark: 'M-1', location: [1500, 0], size: [800, 600, 700], weight: 400 },
    );

  it('derives the footprint from its children + margin, centred on them (world frame)', () => {
    const result = run(twoMachines(), 'add_skid', { tag: 'SK-1', children: ['P-1', 'M-1'], weightKg: 1500 });
    expect(result.rejected).toBeUndefined();
    // children span x -600..1900, y -300..300: 2500 x 600 + 2 x 300
    expect(out(result)['lengthMm']).toBe(3100);
    expect(out(result)['widthMm']).toBe(1200);
    expect(out(result)['children']).toEqual([
      { tag: 'P-1', id: 'equipment-1', weightKg: 650 },
      { tag: 'M-1', id: 'equipment-2', weightKg: 400 },
    ]);
    const skid = equipment(result.document, 'SK-1');
    expect(skid.location).toEqual([650, 0]);
    expect(skid.weight).toBe(1500);
    expect(skid.plant?.template).toMatchObject({ kind: 'assembly', type: 'skid', children: ['equipment-1', 'equipment-2'] });
  });

  it('takes an explicit size and location; derived size honours the plan rotation', () => {
    const explicit = run(createEmptyDocument(), 'add_skid', {
      tag: 'SK-2',
      location: [1000, 1000],
      lengthMm: 3000,
      widthMm: 2000,
      heightMm: 300,
    });
    expect(equipment(explicit.document, 'SK-2').size).toEqual([3000, 2000, 300]);
    const rotated = run(twoMachines(), 'add_skid', { tag: 'SK-3', children: ['P-1'], planRotationDeg: 90, marginMm: 0 });
    expect(out(rotated)['lengthMm']).toBeCloseTo(600, 6);
    expect(out(rotated)['widthMm']).toBeCloseTo(1200, 6);
  });

  it('refuses unknown / skid / already carried children, no size, a frame with a derived size', () => {
    const doc = twoMachines();
    expect(run(doc, 'add_skid', { tag: 'SK', children: ['NOPE'] }).error?.code).toBe('EQP_NOT_FOUND');
    expect(run(doc, 'add_skid', { tag: 'SK' }).error?.code).toBe('EQP_PARAM_INVALID');
    expect(run(doc, 'add_skid', { tag: 'SK', children: ['P-1'], frame: 'local' }).error?.code).toBe('EQP_PARAM_INVALID');
    expect(run(doc, 'add_skid', { tag: 'SK', lengthMm: 1000, widthMm: 1000 }).error?.paths).toEqual(['location']);
    const withSkid = run(doc, 'add_skid', { tag: 'SK-1', children: ['P-1'] }).document;
    const again = run(withSkid, 'add_skid', { tag: 'SK-2', children: ['P-1'] });
    expect(again.summary).toContain('already on skid SK-1');
    const nested = run(withSkid, 'add_skid', { tag: 'SK-3', children: ['SK-1'] });
    expect(nested.summary).toContain('a skid does not carry a skid');
  });
});

describe('add_equipment_from_shape', () => {
  const triangleBody = (): CadDocument =>
    execute(createEmptyDocument(), 'import_mesh', {
      bodies: [
        {
          name: 'Vendor skid',
          // a 2000 x 1000 x 1500 block as two boxes' worth of corner triangles: the bounds are what matters
          positions: [1000, 2000, 0, 3000, 2000, 0, 3000, 3000, 1500, 1000, 3000, 1500, 2000, 2500, 700],
          indices: [0, 1, 2, 0, 2, 3, 0, 4, 1],
        },
      ],
    }).document;
  const meshId = (doc: CadDocument): string => Object.keys(doc.entities)[0] as string;
  const PARAMS = {
    tag: 'V-9',
    shape: 'mesh-1.1',
    weightKg: 5000,
    ports: [
      { mark: 'N1', discipline: 'piping', position: [-1000, 0, 1500], direction: [0, 0, 1], size: { dn: 100, rating: 'CL300' } },
      { mark: 'H1', discipline: 'hvac', position: [0, 500, 1500], direction: [0, 1, 0], size: { shape: 'round', diameterMm: 300 } },
      { mark: 'E1', discipline: 'cableway', position: [1000, 0, 500], direction: [1, 0, 0] },
      {
        mark: 'F1',
        discipline: 'foundation',
        position: [0, 0, 0],
        direction: [0, 0, -1],
        boltHoles: [
          [-800, -300],
          [800, 300],
        ],
      },
    ],
  };

  it('envelope body from the bounds of the mesh, piping nozzle and service ports in the equipment frame', () => {
    const doc = triangleBody();
    const result = run(doc, 'add_equipment_from_shape', PARAMS);
    expect(result.rejected).toBeUndefined();
    const element = equipment(result.document, 'V-9');
    expect(element.location).toEqual([2000, 2500]);
    expect(element.size).toEqual([2000, 1000, 1500]);
    expect(element.weight).toBe(5000);
    expect(element.plant?.template).toMatchObject({ kind: 'assembly', type: 'imported', sourceEntityId: meshId(doc), rotating: false });
    expect(out(result)['ports']).toEqual(['V-9:N1', 'V-9:H1', 'V-9:E1', 'V-9:F1']);
    expect(out(result)['servicePorts']).toEqual(['V-9:H1', 'V-9:E1', 'V-9:F1']);
    const ports = out(run(result.document, 'equipment_ports', { equipment: 'V-9' }))['ports'] as Record<string, Loose>;
    expect(ports['V-9:N1']).toMatchObject({ discipline: 'piping', dn: 100, rating: 'CL300', position: [1000, 2500, 1500] });
    expect(ports['V-9:H1']).toMatchObject({
      discipline: 'hvac',
      position: [2000, 3000, 1500],
      section: { shape: 'round', diameterMm: 300 },
    });
    expect(at(ports, 'V-9:F1.boltHoles')).toEqual([
      [-800, -300],
      [800, 300],
    ]);
    expect(result.document.entities[meshId(doc)]).toBe(doc.entities[meshId(doc)]);
    const body = result.document.entities['equipment-1:mesh'];
    if (body?.kind !== 'mesh') throw new Error('mesh body expected');
    expect(body.mesh.positions).toContain(1000);
    expect(body.mesh.indices).toHaveLength(9);
    expect(result.document.entities['equipment-1:envelope']).toBeUndefined();
    expect(out(result)['bodyKind']).toBe('mesh');
    // the foundation reads the foundation port of the imported equipment
    const founded = run(result.document, 'add_equipment_foundation', { equipment: 'V-9', type: 'block', edgeMm: 100, heightMm: 500 });
    expect(out(founded)['anchorSource']).toBe('port');
    expect(out(founded)['anchorBolts']).toEqual([
      [-800, -300],
      [800, 300],
    ]);
  });

  it('refuses unknown / 2D / generated shapes, duplicate marks, piping without DN and bad service ports; the document is unchanged', () => {
    const doc = triangleBody();
    expect(run(doc, 'add_equipment_from_shape', { ...PARAMS, shape: 'nope' }).error?.code).toBe('EQP_SHAPE_UNKNOWN');
    const line = step(doc, 'draw_polyline', {
      points: [
        [0, 0],
        [10, 0],
      ],
    });
    const lineId = Object.keys(line.entities).find((id) => id.startsWith('line'));
    expect(run(line, 'add_equipment_from_shape', { ...PARAMS, shape: lineId }).error?.code).toBe('EQP_SHAPE_UNKNOWN');
    const generated = pumpDoc();
    expect(run(generated, 'add_equipment_from_shape', { tag: 'G-1', shape: 'equipment-1:body' }).error?.code).toBe('EQP_SHAPE_UNKNOWN');
    const duplicate = run(doc, 'add_equipment_from_shape', { ...PARAMS, ports: [PARAMS.ports[0], PARAMS.ports[0]] });
    expect(duplicate.error?.code).toBe('EQP_NOZZLE_MARK_DUPLICATE');
    const noDn = run(doc, 'add_equipment_from_shape', {
      ...PARAMS,
      ports: [{ mark: 'N1', discipline: 'piping', position: [0, 0, 0], direction: [0, 0, 1] }],
    });
    expect(noDn.error?.paths).toEqual(['ports.0.size.dn']);
    const mixed = run(doc, 'add_equipment_from_shape', {
      ...PARAMS,
      ports: [
        { mark: 'N1', discipline: 'piping', position: [0, 0, 0], direction: [0, 0, 1], size: { dn: 100, rating: 'CL150' } },
        { mark: 'N2', discipline: 'piping', position: [0, 0, 0], direction: [0, 0, 1], size: { dn: 100, rating: 'CL300' } },
      ],
    });
    expect(mixed.error?.code).toBe('EQP_PARAM_INVALID');
    const badPort = run(doc, 'add_equipment_from_shape', {
      ...PARAMS,
      ports: [{ mark: 'H1', discipline: 'hvac', position: [0, 0, 0], direction: [0, 0, 1] }],
    });
    expect(badPort.error?.code).toBe('PRT_INVALID');
    expect(badPort.document).toBe(doc);
    expect(run(doc, 'add_equipment_from_shape', { ...PARAMS, tag: 'T 1' }).error?.code).toBe('EQP_PARAM_INVALID');
  });

  it('default rating CL150 is reported; a shape without ports is plain equipment', () => {
    const result = run(triangleBody(), 'add_equipment_from_shape', {
      tag: 'V-1',
      shape: 'mesh-1.1',
      ports: [{ mark: 'N1', discipline: 'piping', position: [0, 0, 1500], direction: [0, 0, 1], size: { dn: 80 } }],
    });
    expect(out(result)['defaulted']).toContain('rating = CL150');
    const bare = run(triangleBody(), 'add_equipment_from_shape', { tag: 'V-2', shape: 'mesh-1.1', rotating: true });
    expect(out(bare)['ports']).toEqual([]);
    expect(equipment(bare.document, 'V-2').plant?.template).toMatchObject({ rotating: true });
  });
});

describe('assembly equipment shares the 03 EQP surfaces', () => {
  const doc = (): CadDocument => run(createEmptyDocument(), 'add_compressor', COMPRESSOR).document;
  const bare = (): CadDocument => run(createEmptyDocument(), 'add_compressor', { ...COMPRESSOR, weightKg: undefined }).document;

  it('equipment_weights and equipment_cog use the given weight; without one they refuse EQP_DESIGN_DATA_MISSING', () => {
    const weights = out(run(doc(), 'equipment_weights', { equipment: 'K-301', include: ['body', 'nozzles'] }));
    expect(weights['body']).toEqual({ emptyKg: 18000, operatingKg: 18000, testKg: 18000 });
    expect(Number(at(weights, 'total.emptyKg'))).toBeGreaterThan(18000);
    const cog = run(doc(), 'equipment_cog', { equipment: 'K-301' });
    expect(cog.rejected).toBeUndefined();
    expect(run(bare(), 'equipment_weights', { equipment: 'K-301' }).error?.code).toBe('EQP_DESIGN_DATA_MISSING');
    expect(run(bare(), 'equipment_cog', { equipment: 'K-301' }).error?.code).toBe('EQP_DESIGN_DATA_MISSING');
  });

  it('check_equipment: reviewRequired always, a missing weight is a warning; datasheet and plant report carry the template', () => {
    const checked = out(run(doc(), 'check_equipment', {}));
    expect(at(checked, 'checked[0]')).toMatchObject({ tag: 'K-301', status: 'warn', notChecked: expect.any(Array) });
    expect(checked['reviewRequired']).toBe(true);
    expect((checked['issues'] as unknown as Array<{ code: string }>).map((issue) => issue.code)).not.toContain('EQP_DESIGN_DATA_MISSING');
    const warned = out(run(bare(), 'check_equipment', {}));
    expect(at(warned, 'issues[0]')).toMatchObject({ code: 'EQP_DESIGN_DATA_MISSING', severity: 'warning' });
    const sheet = out(run(doc(), 'equipment_datasheet', { equipment: 'K-301' }));
    expect(JSON.stringify(sheet)).toContain('compressor');
    expect(sheet['identification']?.template ?? sheet['datasheet']?.identification?.template).toBe('assembly');
  });

  it('update_equipment_parameters points an assembly at its add_* command; add_nozzle needs a free location', () => {
    const refused = run(doc(), 'update_equipment_parameters', { equipment: 'K-301', set: { name: 'Gas compressor' } });
    expect(refused.error?.code).toBe('EQP_NOT_PARAMETRIC');
    expect(refused.summary).toContain('compressor assembly');
    const shell = run(doc(), 'add_nozzle', {
      equipment: 'K-301',
      mark: 'X1',
      dn: 50,
      rating: 'CL150',
      location: { on: 'shell', elevation: 100, orientationDeg: 0 },
      projection: 300,
    });
    expect(shell.rejected).toBe(true);
    expect(shell.summary).toContain('compressor assembly has no shell or head');
    const free = run(doc(), 'add_nozzle', {
      equipment: 'K-301',
      mark: 'X1',
      dn: 50,
      rating: 'CL150',
      location: { on: 'free', position: [0, 0, 2000], direction: [0, 0, 1] },
      projection: 300,
    });
    expect(free.rejected).toBeUndefined();
  });

  it('is a clash body with its maintenance clearance, survives save / load and validates', () => {
    const saved = serializeDocument(doc());
    const loaded = deserializeDocument(saved);
    expect(equipment(loaded, 'K-301').plant?.template.kind).toBe('assembly');
    expect(serializeDocument(loaded)).toBe(saved);
    const near = step(doc(), 'add_equipment', { name: 'Neighbour', mark: 'N-1', location: [12000 + 3400, 0], size: [1000, 1000, 1000] });
    const hits = (run(near, 'check_clashes', {}).data as { clashes: Array<{ kind: string }> }).clashes;
    expect(hits.some((hit) => hit.kind === 'clearance')).toBe(true);
  });

  it('exports to IFC (both schemas, with and without a weight) and lists in the equipment schedule', () => {
    for (const source of [doc(), bare()]) {
      for (const schema of ['IFC4', 'IFC4X3_ADD2']) {
        const result = run(source, 'export_ifc', { schema });
        expect(result.rejected, result.summary).toBeUndefined();
        expect(out(result)['ifc']).toContain('K-301');
      }
    }
    const schedule = out(run(doc(), 'building_schedule', { kind: 'equipment' }));
    expect(JSON.stringify(schedule['rows'])).toContain('K-301');
  });

  it('plantDataErrors reports a corrupt assembly template', () => {
    const element = equipment(doc(), 'K-301');
    expect(plantDataErrors('equipment-1', element.plant)).toEqual([]);
    const template = element.plant?.template as unknown as Record<string, unknown>;
    const corrupt = {
      ...element.plant,
      template: {
        ...template,
        type: 'rocket',
        parts: [{ part: '', shape: 'blob', center: [0, 0], size: [0, 1, 1] }, 4],
        rotating: 'yes',
        weightKg: -1,
        children: [1],
        defaulted: 'x',
        parameters: 3,
      },
    };
    const errors = plantDataErrors('equipment-1', corrupt).join('\n');
    for (const fragment of [
      'type must be one of',
      'parts.0.part',
      'parts.0.shape',
      'parts.0.center',
      'parts.0.size',
      'parts.1 must be an object',
      'rotating',
      'weightKg',
      'children',
      'defaulted',
      'parameters',
    ])
      expect(errors).toContain(fragment);
    expect(plantDataErrors('equipment-1', { ...element.plant, template: { ...template, parts: 'x' } }).join()).toContain(
      'parts must be an array',
    );
  });
});
