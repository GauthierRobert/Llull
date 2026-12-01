// Param gathering of the tilt-servo form: text fields in, the params of `set_rotor_tilt` out. Pure; it parses and names what is missing, the
// hints below tell the range each field takes, and every rule beyond that (axis not parallel to the thrust axis, limits vs scenario set-points,
// no-load speed vs rate limit) is the command's refusal, shown as is.

import { parseNumber } from '@ui/numberText';

export type TiltFormField =
  | 'axisX'
  | 'axisY'
  | 'axisZ'
  | 'minDeg'
  | 'maxDeg'
  | 'initialDeg'
  | 'rateDegS'
  | 'timeConstantS'
  | 'holdPowerW'
  | 'energyPerDegJ'
  | 'stallTorqueNm'
  | 'noLoadRateDegS'
  | 'thrustArmM';

export type TiltForm = Readonly<Record<TiltFormField, string>>;

export type TiltFormResult = { readonly params: Record<string, unknown> } | { readonly error: string };

interface FieldSpec {
  readonly key: TiltFormField;
  readonly label: string;
  readonly unit: string;
  readonly hint: string;
}

export const TILT_LIMIT_FIELDS: readonly FieldSpec[] = [
  { key: 'minDeg', label: 'Lower limit', unit: 'deg', hint: '-180..180, below the upper limit' },
  { key: 'maxDeg', label: 'Upper limit', unit: 'deg', hint: '-180..180' },
  { key: 'initialDeg', label: 'Initial angle', unit: 'deg', hint: 'inside the limits; blank = 0' },
];

export const TILT_SERVO_FIELDS: readonly FieldSpec[] = [
  { key: 'rateDegS', label: 'Rate limit', unit: 'deg/s', hint: '> 0; blank = no cap' },
  { key: 'timeConstantS', label: 'Lag time constant', unit: 's', hint: '> 0; blank = no lag' },
  { key: 'holdPowerW', label: 'Hold power', unit: 'W', hint: '>= 0; electrical, while powered' },
  { key: 'energyPerDegJ', label: 'Energy per degree', unit: 'J/deg', hint: '>= 0; electrical, per degree of travel' },
  { key: 'stallTorqueNm', label: 'Stall torque', unit: 'N·m', hint: '> 0; turns on the torque model' },
  { key: 'noLoadRateDegS', label: 'No-load speed', unit: 'deg/s', hint: '> 0; needs a stall torque, not below the rate limit' },
  { key: 'thrustArmM', label: 'Thrust arm', unit: 'm', hint: 'signed; needs a stall torque' },
];

/** The servo of a rotor as the form's text (blank for what it does not set). */
export function tiltFormOf(tilt: {
  readonly axis: readonly number[];
  readonly minDeg: number;
  readonly maxDeg: number;
  readonly initialDeg: number;
  readonly rateDegS?: number | undefined;
  readonly timeConstantS?: number | undefined;
  readonly holdPowerW?: number | undefined;
  readonly energyPerDegJ?: number | undefined;
  readonly stallTorqueNm?: number | undefined;
  readonly noLoadRateDegS?: number | undefined;
  readonly thrustArmM?: number | undefined;
}): TiltForm {
  const text = (value: number | undefined): string => (value === undefined ? '' : String(value));
  return {
    axisX: text(tilt.axis[0]),
    axisY: text(tilt.axis[1]),
    axisZ: text(tilt.axis[2]),
    minDeg: text(tilt.minDeg),
    maxDeg: text(tilt.maxDeg),
    initialDeg: text(tilt.initialDeg),
    rateDegS: text(tilt.rateDegS),
    timeConstantS: text(tilt.timeConstantS),
    holdPowerW: text(tilt.holdPowerW),
    energyPerDegJ: text(tilt.energyPerDegJ),
    stallTorqueNm: text(tilt.stallTorqueNm),
    noLoadRateDegS: text(tilt.noLoadRateDegS),
    thrustArmM: text(tilt.thrustArmM),
  };
}

/** A new servo: tilts a quarter turn about +y from upright, no servo model. */
export const NEW_TILT_FORM: TiltForm = {
  axisX: '0',
  axisY: '1',
  axisZ: '0',
  minDeg: '0',
  maxDeg: '90',
  initialDeg: '0',
  rateDegS: '',
  timeConstantS: '',
  holdPowerW: '',
  energyPerDegJ: '',
  stallTorqueNm: '',
  noLoadRateDegS: '',
  thrustArmM: '',
};

const OPTIONAL: readonly TiltFormField[] = [
  'initialDeg',
  'rateDegS',
  'timeConstantS',
  'holdPowerW',
  'energyPerDegJ',
  'stallTorqueNm',
  'noLoadRateDegS',
  'thrustArmM',
];

const LABELS: Readonly<Record<TiltFormField, string>> = Object.fromEntries(
  [...TILT_LIMIT_FIELDS, ...TILT_SERVO_FIELDS].map((field) => [field.key, field.label.toLowerCase()]),
) as Record<TiltFormField, string>;

/** The params of `set_rotor_tilt` for rotor `rotor`; a blank optional field is left out, a non-number is an error naming the field. */
export function buildTiltParams(rotor: string, form: TiltForm): TiltFormResult {
  const axis = (['axisX', 'axisY', 'axisZ'] as const).map((key) => parseNumber(form[key]));
  const [x, y, z] = axis;
  if (x === undefined || y === undefined || z === undefined) return { error: 'Enter the tilt axis as three numbers.' };
  const params: Record<string, unknown> = { rotor, axis: [x, y, z] };
  for (const key of ['minDeg', 'maxDeg'] as const) {
    const value = parseNumber(form[key]);
    if (value === undefined) return { error: `Enter the ${LABELS[key]} in degrees.` };
    params[key] = value;
  }
  for (const key of OPTIONAL) {
    if (form[key].trim() === '') continue;
    const value = parseNumber(form[key]);
    if (value === undefined) return { error: `The ${LABELS[key]} is not a number.` };
    params[key] = value;
  }
  return { params };
}
