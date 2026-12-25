/** The guided flight set-up: a data-sheet line becomes a vehicle that really climbs, flown in the physics engine. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import {
  coefficients,
  flightAction,
  flightLabel,
  modelledDiameterMm,
  namedRotors,
  planProblem,
  vehicleActions,
  vehicleProblem,
  type VehicleDraft,
} from '@ui/panels/flight/flightDraft';

beforeAll(async () => setPhysicsEngine(await createMujocoPhysics()));
afterAll(() => setPhysicsEngine(null));

/** A 200 mm body with four 254 mm rotors at (±180, ±180) mm, listed out of order. */
function drone(): CadDocument {
  const hubs = [
    [180, 180],
    [-180, -180],
    [180, -180],
    [-180, 180],
  ];
  const actions = [
    { command: 'set_units', params: { units: 'mm' } },
    { command: 'add_box', params: { size: [200, 200, 50], position: [0, 0, 0] } },
    ...hubs.flatMap(([x, y], index) => [
      { command: 'add_cylinder', as: `r${index}`, params: { radius: 127, height: 4, position: [x, y, 30] } },
      { command: 'set_entity_name', params: { id: `$r${index}`, name: `Propeller ${index + 1}` } },
    ]),
  ];
  return execute(createEmptyDocument(), 'build_project', { actions }).document;
}

const draftFor = (doc: CadDocument, patch: Partial<VehicleDraft> = {}): VehicleDraft => ({
  partIds: doc.order,
  rotorIds: namedRotors(doc, doc.order),
  weightKg: 1.1,
  diameterMm: 254,
  rpm: 7000,
  liftG: 800,
  powerW: 100,
  climbM: 2,
  seconds: 8,
  windMps: 0,
  ...patch,
});

describe('flight set-up', () => {
  it('turns lift and power into the coefficients that give them back', () => {
    const { thrust, power } = coefficients({ diameterMm: 254, rpm: 6000, liftG: 1000, powerW: 120 });
    // n = 100 rev/s, D = 0.254 m: T = Ct 1.225 n² D⁴, P = Cp 1.225 n³ D⁵
    expect(thrust * 1.225 * 1e4 * 0.254 ** 4).toBeCloseTo(9.80665, 9);
    expect(power * 1.225 * 1e6 * 0.254 ** 4 * 0.254).toBeCloseTo(120, 7);
  });

  it('finds the rotors and their size, sets the vehicle up and it climbs to the height asked for', () => {
    const doc = drone();
    const draft = draftFor(doc);
    expect(draft.rotorIds).toHaveLength(4);
    expect(modelledDiameterMm(doc, draft.rotorIds)).toBe(254);
    expect(vehicleProblem(draft)).toBeNull();
    const result = execute(doc, 'build_project', { actions: vehicleActions(doc, draft) });
    expect(result.document, result.summary).not.toBe(doc);
    const rotors = Object.values(result.document.flight?.rotors ?? {});
    // neighbours turn opposite ways, whatever order the parts were made in
    for (const a of rotors)
      for (const b of rotors) if (a !== b) expect(a.spin === b.spin).toBe(a.hub[0] === -b.hub[0] && a.hub[1] === -b.hub[1]);
    const [scenario] = Object.values(result.document.flight?.scenarios ?? {});
    expect(flightLabel(scenario!)).toBe('Climb 2 m, 8 s');
    const flown = execute(result.document, 'run_flight', { scenario: scenario!.id, detail: 'poses' });
    const { tracking, series } = flown.data as { tracking: { finalPositionErrorM: number }; series: { positionM: number[][] } };
    expect(tracking.finalPositionErrorM, flown.summary).toBeLessThan(0.1);
    expect(series.positionM.at(-1)?.[2]).toBeCloseTo(2, 0);
  });

  it('refuses what cannot fly, in plain words', () => {
    const doc = drone();
    const problem = (patch: Partial<VehicleDraft>): string => vehicleProblem(draftFor(doc, patch)) ?? '';
    expect(problem({ partIds: [] })).toContain('Add the vehicle first');
    expect(problem({ rotorIds: doc.order.slice(0, 3) })).toContain('Tick the rotors');
    expect(problem({ weightKg: undefined })).toContain('weight');
    expect(problem({ diameterMm: 0 })).toContain('diameter');
    expect(problem({ powerW: undefined })).toContain('data sheet');
    expect(problem({ weightKg: 4 })).toBe('All rotors together lift 3200 g, less than the vehicle weighs: it cannot take off.');
    expect(planProblem({ climbM: undefined, seconds: 1, windMps: 0 })).toContain('height');
    expect(planProblem({ climbM: 0, seconds: 0, windMps: 0 })).toContain('length');
    expect(planProblem({ climbM: 0, seconds: 1, windMps: -1 })).toContain('wind');
  });

  it('names a flight by what it does, unless it has a name', () => {
    const doc = drone();
    const { document } = execute(doc, 'build_project', { actions: vehicleActions(doc, draftFor(doc)) });
    const [controller] = Object.values(document.flight?.controllers ?? {});
    const plan = { climbM: 0, seconds: 5, windMps: 3 };
    const { params } = flightAction(controller!.bodyId, controller!.id, plan);
    const next = execute(document, 'define_flight_scenario', params);
    expect(flightLabel(next.document.flight!.scenarios![next.affected[0]!]!)).toBe('Hover, 5 s, wind 3 m/s');
    const named = execute(document, 'define_flight_scenario', { ...params, id: 'hover' });
    expect(flightLabel(named.document.flight!.scenarios!['hover']!)).toBe('hover');
  });
});
