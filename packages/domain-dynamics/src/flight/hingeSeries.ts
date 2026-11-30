/** Per-sample series of the pivoting wings of a run (13 FLT M4b, run_flight detail "series"): pivot, hinge reaction, vehicle mass properties. */

import type { Vec3 } from '@core/model/vectors';
import { AERO, AERO_SLOTS, HINGE_AT } from './aeroBlock';
import { HINGE } from './hingeBlock';
import { pivotedMassProperties } from './pivotMass';
import type { FlightRun } from './flightRun';
import { aeroBase } from './flightBlock';

const round = (value: number): number => Number(value.toPrecision(7));

/** `hinge` series of every surface with a pivoting mass (empty object when there is none): the reaction the vehicle exerts on the wing, body axes. */
export function hingeSeries(run: FlightRun, count: number, aux: (slot: number, k: number) => number): Record<string, unknown> {
  const { aero } = run.loop;
  const base = aeroBase(run.loop);
  const ks = Array.from({ length: count }, (_, k) => k);
  const slot = (i: number, field: number): number => base + AERO_SLOTS * i + field;
  const wingsAt = (k: number): { hinge: NonNullable<(typeof aero)[number]['hinge']>; deg: number }[] =>
    aero.flatMap(({ hinge }, i) => (hinge === null ? [] : [{ hinge, deg: aux(slot(i, AERO.pivot), k) }]));
  if (wingsAt(0).length === 0) return {};
  const mass = ks.map((k) => pivotedMassProperties(run.massKg, run.inertia, wingsAt(k)));
  const vec = (i: number, field: number, k: number): Vec3 => [
    round(aux(slot(i, field), k)),
    round(aux(slot(i, field + 1), k)),
    round(aux(slot(i, field + 2), k)),
  ];
  return {
    hinge: Object.fromEntries(
      aero.flatMap(({ surface, hinge }, i) =>
        hinge === null
          ? []
          : [
              [
                surface.id,
                {
                  pivotDeg: ks.map((k) => round(aux(slot(i, AERO.pivot), k))),
                  forceN: ks.map((k) => vec(i, HINGE_AT + HINGE.force, k)),
                  momentNm: ks.map((k) => vec(i, HINGE_AT + HINGE.moment, k)),
                  axialMomentNm: ks.map((k) => round(aux(slot(i, HINGE_AT + HINGE.axial), k))),
                },
              ],
            ],
      ),
    ),
    vehicleMass: {
      centreShiftM: mass.map((m) => m.centreShiftM.map(round)),
      inertiaDiagKgM2: mass.map((m) => [round(m.inertia[0][0]), round(m.inertia[1][1]), round(m.inertia[2][2])]),
    },
  };
}
