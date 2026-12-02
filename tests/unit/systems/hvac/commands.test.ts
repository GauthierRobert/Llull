/** Gap 12 S3P-M4: HVAC specs and systems, route_duct (ports, branches, continuations, refusals), components, terminals and service ports. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { getHvac } from '@aec/systems/hvac/model';
import { getServicePorts, resolveServicePort } from '@aec/systems/ports/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../../helpers/expectNoOp';
import { GALV_SPEC, MAIN_LEGS, ahuDoc, mainDoc, onlyRun } from './fixtures';

const routeParams = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  systemId: 'SA-1',
  specId: 'GALV-LP',
  shape: 'round',
  size: 'auto',
  from: { portId: 'AHU-101:SA1' },
  legs: MAIN_LEGS,
  ...overrides,
});

describe('HVAC specs', () => {
  it('imports, refuses a malformed or conflicting spec, approves with a reason', () => {
    const draft = apply(createEmptyDocument(), 'import_hvac_spec', { spec: { ...GALV_SPEC, status: 'draft' } });
    expect(getHvac(draft).specs['GALV-LP']?.roundSizesMm[0]).toBe(100);
    expectNoOp(execute(draft, 'import_hvac_spec', { spec: { ...GALV_SPEC, status: 'draft' } }), draft, 'same content');
    expectRefusal(draft, 'import_hvac_spec', { spec: { ...GALV_SPEC, roughnessMm: 0.15 } }, 'HVC_SPEC_INVALID');
    expect(
      getHvac(apply(draft, 'import_hvac_spec', { spec: { ...GALV_SPEC, roughnessMm: 0.15 }, replace: true })).specs['GALV-LP']?.roughnessMm,
    ).toBe(0.15);
    expectRefusal(
      createEmptyDocument(),
      'import_hvac_spec',
      { spec: { id: 'X', shapes: ['round'], roughnessMm: 0.09 } },
      'HVC_SPEC_INVALID',
      'roundSizesMm',
    );
    expectRefusal(
      createEmptyDocument(),
      'import_hvac_spec',
      { spec: { id: 'X', shapes: ['flat_oval'], flatOvalSizes: [{ majorMm: 200, minorMm: 300 }], roughnessMm: 0.09 } },
      'HVC_SPEC_INVALID',
    );
    expectRefusal(
      createEmptyDocument(),
      'import_hvac_spec',
      { spec: { id: 'X', shapes: ['round'], roundSizesMm: [100], roughnessMm: 0.09, maxVelocityMs: 8 } },
      'HVC_SPEC_INVALID',
      'maxVelocitySource',
    );
    expectRefusal(draft, 'approve_hvac_spec', { specId: 'NOPE', reason: 'x' }, 'HVC_SPEC_UNKNOWN');
    expectRefusal(draft, 'approve_hvac_spec', { specId: 'GALV-LP', reason: ' ' }, 'HVC_SPEC_INVALID');
    const approved = apply(draft, 'approve_hvac_spec', { specId: 'GALV-LP', reason: 'reviewed' });
    expect(getHvac(approved).specs['GALV-LP']).toMatchObject({ status: 'approved', approvalReason: 'reviewed' });
    expectNoOp(execute(approved, 'approve_hvac_spec', { specId: 'GALV-LP', reason: 'again' }), approved, 'already approved');
  });

  it('create_hvac_spec stores the same spec from fields', () => {
    const doc = apply(createEmptyDocument(), 'create_hvac_spec', {
      id: 'R',
      shapes: ['round'],
      roundSizesMm: [200, 100],
      roughnessMm: 0.09,
    });
    expect(getHvac(doc).specs['R']).toMatchObject({ roundSizesMm: [100, 200], status: 'draft', fittings: [] });
  });

  it('is pure', () => {
    const doc = createEmptyDocument();
    expectPure(doc, () => execute(doc, 'import_hvac_spec', { spec: GALV_SPEC }));
  });
});

describe('create_hvac_system', () => {
  it('creates a system with its air state, keeps an equal one, refuses bad input', () => {
    const result = ok(createEmptyDocument(), 'create_hvac_system', { id: 'EX-1', type: 'exhaust', altitudeM: 1500 });
    expect(getHvac(result.document).systems['EX-1']).toEqual({ id: 'EX-1', name: 'EX-1', type: 'exhaust', air: { altitudeM: 1500 } });
    expect(result.summary).toContain('1.0048');
    expectNoOp(
      execute(result.document, 'create_hvac_system', { id: 'EX-1', type: 'exhaust', altitudeM: 1500 }),
      result.document,
      'same content',
    );
    expectRefusal(result.document, 'create_hvac_system', { id: 'EX-1', type: 'supply' }, 'HVC_SYSTEM_INVALID');
    expectRefusal(createEmptyDocument(), 'create_hvac_system', { id: 'bad id', type: 'supply' }, 'HVC_SYSTEM_INVALID');
    expectRefusal(createEmptyDocument(), 'create_hvac_system', { id: 'A', type: 'supply', temperatureC: 500 }, 'HVC_SYSTEM_INVALID');
    expectRefusal(createEmptyDocument(), 'create_hvac_system', { id: 'A', type: 'supply', altitudeM: 20000 }, 'HVC_SYSTEM_INVALID');
  });
});

describe('add_equipment_port', () => {
  it('adds an hvac port in the equipment frame that follows the equipment', () => {
    const doc = ahuDoc();
    expect(resolveServicePort(doc, 'AHU-101:SA1')).toMatchObject({ discipline: 'hvac', position: [1500, 0, 1500], direction: [1, 0, 0] });
    const moved = apply(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [1000, 500] });
    expect(resolveServicePort(moved, 'AHU-101:SA1')?.position).toEqual([2500, 500, 1500]);
    expect(resolveServicePort(doc, 'AHU-101:NOPE')).toBeNull();
    expect(resolveServicePort(doc, 'nocolon')).toBeNull();
    const cable = apply(doc, 'add_equipment_port', {
      equipment: 'equipment-1',
      mark: 'E1',
      discipline: 'cableway',
      location: { position: [0, 0, 2000], direction: [0, 0, 1] },
    });
    expect(getServicePorts(cable).order).toHaveLength(2);
    const rect = apply(doc, 'add_equipment_port', {
      equipment: 'AHU-101',
      mark: 'RA1',
      discipline: 'hvac',
      location: { position: [-1500, 0, 1500], direction: [-2, 0, 0] },
      shape: 'rect',
      widthMm: 600,
      depthMm: 400,
    });
    expect(resolveServicePort(rect, 'AHU-101:RA1')).toMatchObject({
      direction: [-1, 0, 0],
      section: { shape: 'rect', widthMm: 600, depthMm: 400 },
    });
  });

  it('refuses unknown equipment, duplicates, piping, bad locations and sections', () => {
    const doc = ahuDoc();
    const at = { position: [0, 0, 0], direction: [1, 0, 0] };
    expectRefusal(
      doc,
      'add_equipment_port',
      { equipment: 'NOPE', mark: 'A', discipline: 'conduit', location: at },
      'PRT_EQUIPMENT_UNKNOWN',
    );
    expectRefusal(doc, 'add_equipment_port', { equipment: 'AHU-101', mark: 'SA1', discipline: 'conduit', location: at }, 'PRT_DUPLICATE');
    expectRefusal(doc, 'add_equipment_port', { equipment: 'AHU-101', mark: 'P1', discipline: 'piping', location: at }, 'PRT_USE_NOZZLE');
    expectRefusal(
      doc,
      'add_equipment_port',
      { equipment: 'AHU-101', mark: 'bad mark', discipline: 'conduit', location: at },
      'PRT_INVALID',
    );
    expectRefusal(
      doc,
      'add_equipment_port',
      { equipment: 'AHU-101', mark: 'A', discipline: 'conduit', location: { position: [0, 0, 0], direction: [0, 0, 0] } },
      'PRT_INVALID',
    );
    expectRefusal(doc, 'add_equipment_port', { equipment: 'AHU-101', mark: 'A', discipline: 'hvac', location: at }, 'PRT_INVALID');
    expectRefusal(
      doc,
      'add_equipment_port',
      { equipment: 'AHU-101', mark: 'A', discipline: 'hvac', location: at, shape: 'round' },
      'PRT_INVALID',
    );
    expectRefusal(
      doc,
      'add_equipment_port',
      { equipment: 'AHU-101', mark: 'A', discipline: 'hvac', location: at, shape: 'rect', widthMm: 100 },
      'PRT_INVALID',
    );
  });

  it('is pure', () => {
    const doc = ahuDoc();
    expectPure(doc, () =>
      execute(doc, 'add_equipment_port', {
        equipment: 'AHU-101',
        mark: 'X',
        discipline: 'foundation',
        location: { position: [0, 0, 0], direction: [0, 0, -1] },
      }),
    );
  });
});

describe('route_duct', () => {
  it('routes from a port with spec elbows, creates the system and derives bodies after sizing', () => {
    const result = ok(ahuDoc(), 'route_duct', routeParams({ size: { diameterMm: 400 } }));
    const run = onlyRun(result.document);
    expect(run).toMatchObject({
      systemId: 'SA-1',
      from: { kind: 'port', portId: 'AHU-101:SA1' },
      section: { shape: 'round', diameterMm: 400 },
    });
    expect(getHvac(result.document).systems['SA-1']).toMatchObject({ type: 'supply', air: {} });
    expect(run.entityIds).toEqual([`${run.id}/seg-0`, `${run.id}/seg-1`, `${run.id}/seg-2`, `${run.id}/elbow-1`, `${run.id}/elbow-2`]);
    const elbows = (result.data as { elbows: Array<{ radiusMm: number; fitting: string }> }).elbows;
    expect(elbows).toEqual([
      expect.objectContaining({ radiusMm: 600, fitting: 'elbow90' }),
      expect.objectContaining({ radiusMm: 600, fitting: 'elbow90' }),
    ]);
    expect(result.summary).toContain('new supply system');
  });

  it('routes branches with a tee and in-line continuations, ends on a port', () => {
    let doc = mainDoc({ diameterMm: 400 });
    const main = onlyRun(doc).id;
    doc = apply(
      doc,
      'route_duct',
      routeParams({ size: { diameterMm: 250 }, from: { run: main, atMm: 2000 }, legs: [{ direction: '-Y', length: 2000 }] }),
    );
    expect(getHvac(doc).runs[getHvac(doc).runOrder[1] as string]?.from).toEqual({ kind: 'run', runId: main, atMm: 2000 });
    doc = apply(
      doc,
      'route_duct',
      routeParams({
        shape: 'rect',
        size: { widthMm: 400, depthMm: 300 },
        from: { run: main, atMm: 12000 },
        legs: [{ direction: '+Z', length: 1000 }],
      }),
    );
    expect(getHvac(doc).runOrder).toHaveLength(3);
    doc = apply(doc, 'add_equipment_port', {
      equipment: 'AHU-101',
      mark: 'RA1',
      discipline: 'hvac',
      location: { position: [-1500, 0, 1500], direction: [-1, 0, 0] },
      shape: 'round',
      diameterMm: 300,
    });
    doc = apply(
      doc,
      'route_duct',
      routeParams({
        systemId: 'RA-1',
        systemType: 'return',
        from: { point: [-5500, 0, 1500] },
        legs: [{ direction: '+X', length: 4000 }],
        to: { portId: 'AHU-101:RA1' },
      }),
    );
    expect(getHvac(doc).runs[getHvac(doc).runOrder[3] as string]?.toPortId).toBe('AHU-101:RA1');
    expect(getHvac(doc).systems['RA-1']?.type).toBe('return');
  });

  it('refuses specs, shapes, sizes, starts, ports and legs it cannot route', () => {
    const doc = ahuDoc();
    expectRefusal({ ...doc, units: 'm' }, 'route_duct', routeParams(), 'HVC_UNITS_UNSUPPORTED');
    expectRefusal(doc, 'route_duct', routeParams({ systemId: 'bad id' }), 'HVC_SYSTEM_INVALID');
    expectRefusal(doc, 'route_duct', routeParams({ specId: 'NOPE' }), 'HVC_SPEC_UNKNOWN');
    const roundOnly = apply(doc, 'import_hvac_spec', { spec: { id: 'R', shapes: ['round'], roundSizesMm: [400], roughnessMm: 0.09 } });
    expectRefusal(roundOnly, 'route_duct', routeParams({ specId: 'R', shape: 'rect' }), 'HVC_ROUTE_INVALID', 'shape');
    expectRefusal(roundOnly, 'route_duct', routeParams({ specId: 'R' }), 'HVC_NO_FITTING');
    expectRefusal(doc, 'route_duct', routeParams({ size: { diameterMm: 410 } }), 'HVC_SIZE_NOT_IN_SPEC');
    expectRefusal(doc, 'route_duct', routeParams({ size: {} }), 'HVC_ROUTE_INVALID', 'size');
    expectRefusal(doc, 'route_duct', routeParams({ shape: 'rect', size: { widthMm: 400 } }), 'HVC_ROUTE_INVALID', 'size');
    expectRefusal(
      doc,
      'route_duct',
      routeParams({ shape: 'flat_oval', size: { majorMm: 200, minorMm: 300 } }),
      'HVC_ROUTE_INVALID',
      'size',
    );
    expectRefusal(doc, 'route_duct', routeParams({ legs: [] }), 'HVC_ROUTE_INVALID', 'legs');
    expectRefusal(doc, 'route_duct', routeParams({ from: { portId: 'AHU-101:NOPE' } }), 'HVC_PORT_MISMATCH');
    expectRefusal(doc, 'route_duct', routeParams({ legs: [{ direction: '+Y', length: 1000 }] }), 'HVC_PORT_MISMATCH');
    expectRefusal(doc, 'route_duct', routeParams({ from: {} }), 'HVC_ROUTE_INVALID', 'from');
    expectRefusal(doc, 'route_duct', routeParams({ from: { point: [0, 0, 0], direction: [0, 0, 0] } }), 'HVC_ROUTE_INVALID', 'from');
    expectRefusal(doc, 'route_duct', routeParams({ from: { point: [0, 0, 0], direction: [0, 1, 0] } }), 'HVC_ROUTE_INVALID');
    expectRefusal(doc, 'route_duct', routeParams({ legs: [{ direction: '+X', length: 0 }] }), 'HVC_ROUTE_INVALID', 'legs');
    expectRefusal(
      doc,
      'route_duct',
      routeParams({
        legs: [
          { direction: '+X', length: 1000 },
          { direction: '-X', length: 1000 },
        ],
      }),
      'HVC_ROUTE_INVALID',
      'legs',
    );
    expectRefusal(
      doc,
      'route_duct',
      routeParams({
        size: { diameterMm: 400 },
        legs: [
          { direction: '+X', length: 200 },
          { direction: '+Y', length: 2000 },
        ],
      }),
      'HVC_ROUTE_INVALID',
      'legs',
    );
    expectRefusal(doc, 'route_duct', routeParams({ to: { portId: 'AHU-101:SA1' } }), 'HVC_PORT_MISMATCH', 'to');
    expectRefusal(doc, 'route_duct', routeParams({ to: { portId: 'AHU-101:NOPE' } }), 'HVC_PORT_MISMATCH', 'to.portId');
    const cable = apply(doc, 'add_equipment_port', {
      equipment: 'AHU-101',
      mark: 'E1',
      discipline: 'cableway',
      location: { position: [0, 0, 2000], direction: [0, 0, 1] },
    });
    expectRefusal(cable, 'route_duct', routeParams({ from: { portId: 'AHU-101:E1' } }), 'HVC_PORT_MISMATCH');
  });

  it('refuses branches it cannot place', () => {
    const doc = mainDoc({ diameterMm: 400 });
    const main = onlyRun(doc).id;
    const branch = (
      from: Record<string, unknown>,
      legs: unknown[] = [{ direction: '-Y', length: 1000 }],
      extra: Record<string, unknown> = {},
    ): Record<string, unknown> => routeParams({ from, legs, ...extra });
    expectRefusal(doc, 'route_duct', branch({ run: 'NOPE', atMm: 10 }), 'HVC_ROUTE_INVALID');
    expectRefusal(doc, 'route_duct', branch({ run: main, atMm: 2000 }, undefined, { systemId: 'OTHER' }), 'HVC_ROUTE_INVALID');
    expectRefusal(doc, 'route_duct', branch({ run: main, atMm: 0 }), 'HVC_ROUTE_INVALID');
    expectRefusal(doc, 'route_duct', branch({ run: main, atMm: 4000 }), 'HVC_ROUTE_INVALID');
    expectRefusal(doc, 'route_duct', branch({ run: main, atMm: 2000 }, [{ direction: '+X', length: 1000 }]), 'HVC_ROUTE_INVALID');
    expectRefusal(doc, 'route_duct', branch({ run: main, atMm: 12000 }, [{ direction: '+X', length: 1000 }]), 'HVC_ROUTE_INVALID');
    const noTee = apply(
      apply(ahuDoc(), 'import_hvac_spec', {
        spec: { id: 'NT', shapes: ['round'], roundSizesMm: [400], roughnessMm: 0.09, fittings: [{ type: 'elbow', radiusFactor: 1 }] },
      }),
      'route_duct',
      routeParams({ specId: 'NT', size: { diameterMm: 400 } }),
    );
    expectRefusal(
      noTee,
      'route_duct',
      branch({ run: onlyRun(noTee).id, atMm: 2000 }, undefined, { specId: 'NT', size: { diameterMm: 400 } }),
      'HVC_NO_FITTING',
    );
    expectRefusal(
      noTee,
      'route_duct',
      branch({ run: onlyRun(noTee).id, atMm: 12000 }, [{ direction: '+Z', length: 100 }], { specId: 'GALV-LP', shape: 'rect' }),
      'HVC_ROUTE_INVALID',
    );
    const ended = apply(doc, 'add_air_terminal', { runId: main, port: 'end', type: 'diffuser', designFlowM3s: 1 });
    expectRefusal(ended, 'route_duct', branch({ run: main, atMm: 12000 }, [{ direction: '+Z', length: 1000 }]), 'HVC_ROUTE_INVALID');
  });

  it('is pure', () => {
    const doc = ahuDoc();
    expectPure(doc, () => execute(doc, 'route_duct', routeParams()));
  });
});

describe('components and terminals', () => {
  it('inserts components with coefficient, rated or no loss', () => {
    const doc = mainDoc({ diameterMm: 400 });
    const run = onlyRun(doc);
    const result = ok(doc, 'insert_duct_component', {
      runId: run.id,
      at: { leg: 0, distance: 1000 },
      type: 'fire_damper',
      lossCoefficient: 0.3,
      lossSource: 'maker',
      fireRatingMin: 90,
    });
    const component = Object.values(getHvac(result.document).components)[0];
    expect(component).toMatchObject({
      atMm: 1000,
      lengthMm: 400,
      fireRatingMin: 90,
      loss: { kind: 'coefficient', c: 0.3, source: 'maker' },
    });
    expect(onlyRun(result.document).entityIds).toContain(`${run.id}/comp-${component?.id}`);
    const rated = ok(doc, 'insert_duct_component', {
      runId: run.id,
      at: { leg: 1, distance: 2000 },
      type: 'silencer',
      ratedPressureDropPa: 30,
      ratedFlowM3s: 1,
      lengthMm: 900,
    });
    expect(Object.values(getHvac(rated.document).components)[0]?.loss).toEqual({ kind: 'rated', dpPa: 30, atM3s: 1 });
    expect(ok(doc, 'insert_duct_component', { runId: run.id, at: { leg: 0, distance: 1000 }, type: 'filter' }).summary).toContain(
      'HVC_LOSS_UNKNOWN',
    );
  });

  it('refuses unknown runs, bad positions and bad losses', () => {
    const doc = mainDoc({ diameterMm: 400 });
    const run = onlyRun(doc).id;
    expectRefusal(doc, 'insert_duct_component', { runId: 'NOPE', at: { leg: 0, distance: 10 }, type: 'coil' }, 'HVC_RUN_UNKNOWN');
    expectRefusal(
      { ...doc, units: 'm' },
      'insert_duct_component',
      { runId: run, at: { leg: 0, distance: 10 }, type: 'coil' },
      'HVC_UNITS_UNSUPPORTED',
    );
    expectRefusal(doc, 'insert_duct_component', { runId: run, at: { leg: 0, distance: 3900 }, type: 'coil' }, 'HVC_POSITION_INVALID');
    expectRefusal(doc, 'insert_duct_component', { runId: run, at: { leg: 5, distance: 10 }, type: 'coil' }, 'HVC_POSITION_INVALID');
    expectRefusal(
      doc,
      'insert_duct_component',
      { runId: run, at: { leg: 0, distance: 1000 }, type: 'coil', lossCoefficient: 1, ratedPressureDropPa: 1, ratedFlowM3s: 1 },
      'HVC_LOSS_INVALID',
    );
    expectRefusal(
      doc,
      'insert_duct_component',
      { runId: run, at: { leg: 0, distance: 1000 }, type: 'coil', lossCoefficient: -1 },
      'HVC_LOSS_INVALID',
    );
    expectRefusal(
      doc,
      'insert_duct_component',
      { runId: run, at: { leg: 0, distance: 1000 }, type: 'coil', ratedPressureDropPa: 10 },
      'HVC_LOSS_INVALID',
    );
    expectRefusal(
      doc,
      'insert_duct_component',
      { runId: run, at: { leg: 0, distance: 1000 }, type: 'coil', lengthMm: 0 },
      'HVC_POSITION_INVALID',
    );
  });

  it('adds end and side terminals; refuses taken ends, bad flows and missing take-off rows', () => {
    const doc = mainDoc({ diameterMm: 400 });
    const run = onlyRun(doc).id;
    const end = ok(doc, 'add_air_terminal', { runId: run, port: 'end', type: 'diffuser', designFlowM3s: 0.4, spaceId: 'R-101' });
    expect(Object.values(getHvac(end.document).terminals)[0]).toMatchObject({ atMm: 12000, spaceId: 'R-101', systemId: 'SA-1' });
    expectRefusal(
      end.document,
      'add_air_terminal',
      { runId: run, port: 'end', type: 'grille', designFlowM3s: 0.4 },
      'HVC_POSITION_INVALID',
    );
    const side = data<{ atMm: number }>(doc, 'add_air_terminal', {
      runId: run,
      at: { leg: 1, distance: 2000 },
      type: 'grille',
      designFlowM3s: 0.3,
    });
    expect(side.atMm).toBe(6000);
    expectRefusal(doc, 'add_air_terminal', { runId: run, port: 'end', type: 'grille', designFlowM3s: 0 }, 'HVC_POSITION_INVALID');
    expectRefusal(
      doc,
      'add_air_terminal',
      { runId: run, port: 'end', type: 'grille', designFlowM3s: 1, pressureDropPa: -1 },
      'HVC_LOSS_INVALID',
    );
    expectRefusal(doc, 'add_air_terminal', { runId: run, type: 'grille', designFlowM3s: 1 }, 'HVC_POSITION_INVALID');
    expectRefusal(
      doc,
      'add_air_terminal',
      { runId: run, at: { leg: 1, distance: 0 }, type: 'grille', designFlowM3s: 1 },
      'HVC_POSITION_INVALID',
    );
    const noTee = apply(
      apply(ahuDoc(), 'import_hvac_spec', {
        spec: { id: 'NT', shapes: ['round'], roundSizesMm: [400], roughnessMm: 0.09, fittings: [{ type: 'elbow' }] },
      }),
      'route_duct',
      routeParams({ specId: 'NT' }),
    );
    expectRefusal(
      noTee,
      'add_air_terminal',
      { runId: onlyRun(noTee).id, at: { leg: 0, distance: 1000 }, type: 'grille', designFlowM3s: 1 },
      'HVC_NO_FITTING',
    );
    const toPort = apply(
      apply(doc, 'add_equipment_port', {
        equipment: 'AHU-101',
        mark: 'RA1',
        discipline: 'hvac',
        location: { position: [-1500, 0, 1500], direction: [-1, 0, 0] },
        shape: 'round',
        diameterMm: 300,
      }),
      'route_duct',
      routeParams({
        systemId: 'RA-1',
        from: { point: [-5500, 0, 1500] },
        legs: [{ direction: '+X', length: 4000 }],
        to: { portId: 'AHU-101:RA1' },
      }),
    );
    expectRefusal(
      toPort,
      'add_air_terminal',
      { runId: getHvac(toPort).runOrder[1], port: 'end', type: 'grille', designFlowM3s: 1 },
      'HVC_POSITION_INVALID',
    );
  });

  it('is pure', () => {
    const doc = mainDoc({ diameterMm: 400 });
    expectPure(doc, () => execute(doc, 'add_air_terminal', { runId: onlyRun(doc).id, port: 'end', type: 'diffuser', designFlowM3s: 1 }));
    expectPure(doc, () => execute(doc, 'insert_duct_component', { runId: onlyRun(doc).id, at: { leg: 0, distance: 1000 }, type: 'coil' }));
  });
});
