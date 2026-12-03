/** Bounds of the inputs of `add_belt_conveyor` (the same LIMITS the load validator applies): a problem text naming the parameter, or null. */

import { LIMITS, sectionsLengthMm, type ConveyorSection } from './model';

export interface InputProblem {
  readonly reason: string;
  readonly path: string;
}

const outside = (name: string, value: number | undefined, range: readonly [number, number]): InputProblem | null =>
  value !== undefined && !(value >= range[0] && value <= range[1])
    ? { reason: `${name} ${value} is outside ${range[0]} .. ${range[1]}`, path: name }
    : null;

interface Inputs {
  readonly start: readonly [number, number, number];
  readonly idlerSpacingMm?: number | undefined;
  readonly returnIdlerSpacingMm?: number | undefined;
  readonly headPulleyDiameterMm?: number | undefined;
  readonly tailPulleyDiameterMm?: number | undefined;
  readonly beltSpeedMs?: number | undefined;
  readonly startSlopeDeg?: number | undefined;
  readonly driveKw?: number | undefined;
  readonly requiredTph?: number | undefined;
  readonly tensionN?: number | undefined;
  readonly densityKgM3?: number | undefined;
}

/** The first input outside its bound, or null; `sections` are the validated sections. */
export function inputProblem(params: Inputs, sections: readonly ConveyorSection[]): InputProblem | null {
  const coordinate: readonly [number, number] = [-LIMITS.maxCoordinateMm, LIMITS.maxCoordinateMm];
  const checks: Array<InputProblem | null> = [
    ...params.start.map((value) => outside('start', value, coordinate)),
    outside('idlerSpacingMm', params.idlerSpacingMm, LIMITS.carryPitchMm),
    outside('returnIdlerSpacingMm', params.returnIdlerSpacingMm, LIMITS.returnPitchMm),
    outside('headPulleyDiameterMm', params.headPulleyDiameterMm, LIMITS.pulleyMm),
    outside('tailPulleyDiameterMm', params.tailPulleyDiameterMm, LIMITS.pulleyMm),
    outside('beltSpeedMs', params.beltSpeedMs, LIMITS.speedMs),
    outside('startSlopeDeg', params.startSlopeDeg, [-LIMITS.maxSlopeDeg, LIMITS.maxSlopeDeg]),
    outside('driveKw', params.driveKw, [0, LIMITS.maxDriveKw]),
    outside('requiredTph', params.requiredTph, [Number.MIN_VALUE, LIMITS.maxTph]),
    outside('tensionN', params.tensionN, [Number.MIN_VALUE, LIMITS.maxTensionN]),
    outside('densityKgM3', params.densityKgM3, [Number.MIN_VALUE, 20000]),
  ];
  for (const section of sections) {
    if (section.kind === 'straight') checks.push(outside('sections', section.lengthMm, [Number.MIN_VALUE, LIMITS.maxPathMm]));
    else {
      checks.push(outside('sections', section.radiusMm, [Number.MIN_VALUE, LIMITS.maxRadiusMm]));
      checks.push(outside('sections', section.angleDeg, [Number.MIN_VALUE, LIMITS.maxCurveDeg]));
    }
  }
  const found = checks.find((check) => check !== null);
  if (found !== undefined) return found;
  const length = sectionsLengthMm(sections);
  return length > LIMITS.maxPathMm
    ? { reason: `the path is ${Math.round(length)} mm long, more than the supported ${LIMITS.maxPathMm} mm`, path: 'sections' }
    : null;
}
