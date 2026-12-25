// A first flight in the words on a motor data sheet: which parts fly, which of them are rotors, what one rotor lifts at full speed, and
// where to go in what wind. Pure: from that draft to the one `build_project` that makes the airframe, its rotors, the autopilot and the flight.

import { entityBoundsInDoc } from '@core/geometry/bounds';
import type { CadDocument, EntityId, Vec3 } from '@core/model/types';
import { MM_PER_UNIT } from '@core/model/units';
import { powInt } from '@lib/powInt';
import type { CommandAction } from '@ui/studies/studyMaterials';

const G = 9.80665;
/** kg/m³, sea level: the density `add_rotor` uses. */
const AIR = 1.225;

export interface RotorSheet {
  readonly diameterMm: number | undefined;
  readonly rpm: number | undefined;
  /** Lift of one rotor at that speed, grams (the unit of motor data sheets). */
  readonly liftG: number | undefined;
  /** Shaft power of one rotor at that speed, W. */
  readonly powerW: number | undefined;
}

export interface FlightPlan {
  readonly climbM: number | undefined;
  readonly seconds: number | undefined;
  readonly windMps: number | undefined;
}

export interface VehicleDraft extends RotorSheet, FlightPlan {
  readonly partIds: readonly EntityId[];
  readonly rotorIds: readonly EntityId[];
  readonly weightKg: number | undefined;
}

const ROTOR_NAME = /rotor|prop|blade|h[ée]lice/i;

/** Parts that are called a rotor or a propeller. */
export const namedRotors = (doc: CadDocument, partIds: readonly EntityId[]): EntityId[] =>
  partIds.filter((id) => ROTOR_NAME.test(doc.entities[id]?.name ?? ''));

function boxOf(doc: CadDocument, id: EntityId): { centre: Vec3; width: number } | null {
  const entity = doc.entities[id];
  if (entity === undefined) return null;
  const { min, max } = entityBoundsInDoc(doc, entity);
  return {
    centre: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    width: Math.max(max[0] - min[0], max[1] - min[1]),
  };
}

/** Tip diameter of the modelled rotors, mm; undefined without one. */
export function modelledDiameterMm(doc: CadDocument, rotorIds: readonly EntityId[]): number | undefined {
  const widths = rotorIds.flatMap((id) => boxOf(doc, id)?.width ?? []);
  return widths.length === 0 ? undefined : Number((Math.max(...widths) * MM_PER_UNIT[doc.units]).toPrecision(3));
}

/** Thrust and power coefficients of a static data-sheet point: T = Ct rho n² D⁴, P = Cp rho n³ D⁵ (n in rev/s, D in m). */
export function coefficients({ diameterMm, rpm, liftG, powerW }: Readonly<Record<keyof RotorSheet, number>>): {
  readonly thrust: number;
  readonly power: number;
} {
  const n = rpm / 60;
  const d = diameterMm / 1000;
  return { thrust: ((liftG / 1000) * G) / (AIR * powInt(n, 2) * powInt(d, 4)), power: powerW / (AIR * powInt(n, 3) * powInt(d, 5)) };
}

const positive = (value: number | undefined): value is number => value !== undefined && value > 0;

export function planProblem({ climbM, seconds, windMps }: FlightPlan): string | null {
  if (climbM === undefined || climbM < 0) return 'Give the height to climb to (0 = hover).';
  if (!positive(seconds)) return 'Give the length of the flight.';
  return windMps === undefined || windMps < 0 ? 'Give the wind (0 = still air).' : null;
}

/** What is still missing, as an instruction; null = ready. */
export function vehicleProblem(draft: VehicleDraft): string | null {
  const { partIds, rotorIds, weightKg, diameterMm, rpm, liftG, powerW } = draft;
  if (partIds.length === 0) return 'Add the vehicle first: a body and its rotors.';
  if (rotorIds.length < 4 || rotorIds.length % 2 !== 0) return 'Tick the rotors: four or more, an even number, so their spin cancels out.';
  if (!positive(weightKg)) return 'Give the weight of the whole vehicle.';
  if (!positive(diameterMm)) return 'Give the diameter of a rotor.';
  if (!positive(rpm) || !positive(liftG) || !positive(powerW))
    return 'Give the full speed, lift and power of one rotor (motor data sheet).';
  if ((rotorIds.length * liftG) / 1000 <= weightKg)
    return `All rotors together lift ${Math.round(rotorIds.length * liftG)} g, less than the vehicle weighs: it cannot take off.`;
  return planProblem(draft);
}

/** Rotors in order around the middle: neighbours turn opposite ways. */
function aroundTheMiddle(doc: CadDocument, rotorIds: readonly EntityId[]): Vec3[] {
  const hubs = rotorIds.flatMap((id) => {
    const box = boxOf(doc, id);
    return box === null ? [] : [box.centre];
  });
  const middle = [0, 1].map((axis) => hubs.reduce((sum, hub) => sum + (hub[axis] ?? 0), 0) / hubs.length);
  const angle = (hub: Vec3): number => Math.atan2(hub[1] - (middle[1] ?? 0), hub[0] - (middle[0] ?? 0));
  return [...hubs].sort((a, b) => angle(a) - angle(b));
}

/** The flight itself: climb at once, hold, in a steady side wind. Only for a plan without a problem. */
export function flightAction(body: string, controller: string, { climbM = 0, seconds = 0, windMps = 0 }: FlightPlan): CommandAction {
  const climbAt = Math.min(1, seconds / 5);
  return {
    command: 'define_flight_scenario',
    params: {
      body,
      controller,
      durationS: seconds,
      ...(climbM > 0 ? { setpoints: [{ t: 0 }, { t: climbAt, position: [0, 0, climbM] }] } : {}),
      ...(windMps > 0 ? { wind: { steady: [windMps, 0, 0] } } : {}),
    },
  };
}

/** Airframe, rotors, autopilot and flight: one undo step. Only for a draft without a problem. */
export function vehicleActions(doc: CadDocument, draft: VehicleDraft): CommandAction[] {
  const { partIds, rotorIds, weightKg, diameterMm = 0, rpm = 0, liftG = 0, powerW = 0 } = draft;
  const { thrust, power } = coefficients({ diameterMm, rpm, liftG, powerW });
  return [
    { command: 'add_rigid_body', as: 'vehicle', params: { entityIds: [...partIds], name: 'Vehicle', massKg: weightKg } },
    ...aroundTheMiddle(doc, rotorIds).map((hub, index) => ({
      command: 'add_rotor',
      params: {
        body: '$vehicle',
        hub,
        axis: [0, 0, 1],
        spin: index % 2 === 0 ? 'ccw' : 'cw',
        rpm,
        diameter: diameterMm / 1000,
        thrustCoefficient: thrust,
        powerCoefficient: power,
        source: 'Motor data sheet, typed in at the flight set-up',
      },
    })),
    { command: 'add_flight_controller', as: 'autopilot', params: { body: '$vehicle', maxRpm: rpm } },
    flightAction('$vehicle', '$autopilot', draft),
  ];
}

type Scenario = NonNullable<NonNullable<CadDocument['flight']>['scenarios']>[string];

/** "Climb 2 m, 10 s, wind 3 m/s"; a flight with a name of its own keeps it. */
export function flightLabel({ id, setpoints, durationS, wind }: Scenario): string {
  if (!/^[a-z_-]+-\d+\.\d+$/i.test(id)) return id;
  const climb = Math.max(0, ...setpoints.map(({ position }) => position[2]));
  const speed = Math.hypot(...wind.steady);
  const way = climb > 0 ? `Climb ${Number(climb.toPrecision(3))} m` : 'Hover';
  return `${way}, ${durationS} s${speed > 0 ? `, wind ${Number(speed.toPrecision(3))} m/s` : ''}`;
}
