// Param gathering of the Drives panel: text fields in, the params of a registered command out (add_motor kind dc, add_motion_profile,
// set_motor_drive). Pure; it only parses and names what is missing, every rule beyond that (modes per kind, units, continuity) is the command's.

import type { DatasheetMotor, DriveMode, MotionProfile, ProfileQuantity } from '@core/model/drives';
import { parseNumber } from '@ui/numberText';

export type FormResult = { readonly params: Record<string, unknown> } | { readonly error: string };

const fail = (error: string): { readonly error: string } => ({ error });

/** Parsed number of a required field, or the error naming it. */
function required(label: string, text: string): number | { readonly error: string } {
  const value = parseNumber(text);
  return value === undefined ? fail(`Enter ${label}.`) : value;
}

/** Fields of a drive form that are blank are left out of the command; a non-blank text that is not a number is an error. */
function optional(label: string, text: string): number | undefined | { readonly error: string } {
  if (text.trim() === '') return undefined;
  const value = parseNumber(text);
  return value === undefined ? fail(`${label} is not a number.`) : value;
}

const isError = (value: unknown): value is { readonly error: string } => typeof value === 'object' && value !== null && 'error' in value;

// ---- set_motor_drive ----

export interface DriveForm {
  readonly mode: DriveMode;
  /** voltage mode: a constant value or a stored voltage profile. */
  readonly voltageSource: 'constant' | 'profile';
  readonly volts: string;
  readonly frequencyHz: string;
  readonly stepDivision: string;
  readonly profile: string;
  readonly currentLimitA: string;
  readonly busVoltageV: string;
  readonly sampleHz: string;
  readonly control: 'gains' | 'tune';
  readonly kp: string;
  readonly ki: string;
  readonly kpPosition: string;
  readonly bandwidthHz: string;
  readonly dampingRatio: string;
  readonly feedforward: boolean;
  readonly effortLimit: string;
  readonly target: string;
}

export const EMPTY_DRIVE_FORM: DriveForm = {
  mode: 'voltage',
  voltageSource: 'constant',
  volts: '',
  frequencyHz: '',
  stepDivision: '',
  profile: '',
  currentLimitA: '',
  busVoltageV: '',
  sampleHz: '',
  control: 'tune',
  kp: '',
  ki: '',
  kpPosition: '',
  bandwidthHz: '',
  dampingRatio: '0.7',
  feedforward: false,
  effortLimit: '',
  target: '',
};

/** Profile quantity each drive mode follows (a prescribed motion takes a position or a velocity). */
const QUANTITIES_BY_MODE: Readonly<Record<DriveMode, readonly ProfileQuantity[]>> = {
  voltage: ['voltage'],
  torque: ['torque'],
  velocity: ['velocity'],
  position: ['position'],
  prescribed: ['position', 'velocity'],
  frequency: ['frequency'],
};

/** Ids of the stored profiles a mode can follow. */
export const profilesForMode = (mode: DriveMode, profiles: Readonly<Record<string, MotionProfile>> | undefined): string[] =>
  Object.values(profiles ?? {})
    .filter((profile) => QUANTITIES_BY_MODE[mode].includes(profile.quantity))
    .map((profile) => profile.id);

type Kind = DatasheetMotor['kind'];

/** A closed loop (dc / pmsm velocity or position) needs a controller; every other mode is open or ideal. */
export const isClosedLoop = (kind: Kind, mode: DriveMode): boolean =>
  (kind === 'dc' || kind === 'pmsm') && (mode === 'velocity' || mode === 'position');
export const takesCurrentLimit = (kind: Kind): boolean => kind !== 'induction';
export const takesBusVoltage = (kind: Kind): boolean => kind === 'dc' || kind === 'pmsm';
export const takesPrescribedFields = (kind: Kind, mode: DriveMode): boolean => (kind === 'dc' || kind === 'pmsm') && mode === 'prescribed';

/** velocity / position / prescribed of a dc or pmsm motor can measure another joint than the motor's own. */
export const takesTarget = (kind: Kind, mode: DriveMode): boolean =>
  (kind === 'dc' || kind === 'pmsm') && (mode === 'velocity' || mode === 'position' || mode === 'prescribed');

type Numbers = Record<string, number | undefined>;

function gatherNumbers(kind: Kind, form: DriveForm): Numbers | { readonly error: string } {
  const out: Numbers = {};
  const take = (key: string, label: string, text: string): { readonly error: string } | null => {
    const value = optional(label, text);
    if (isError(value)) return value;
    out[key] = value;
    return null;
  };
  const fields: [boolean, string, string, string][] = [
    [takesCurrentLimit(kind), 'currentLimitA', 'The current limit', form.currentLimitA],
    [takesBusVoltage(kind), 'busVoltageV', 'The bus voltage', form.busVoltageV],
    [kind === 'stepper', 'stepDivision', 'The step division', form.stepDivision],
    [takesPrescribedFields(kind, form.mode), 'effortLimit', 'The effort limit', form.effortLimit],
  ];
  for (const [applies, key, label, text] of fields) {
    const problem = applies ? take(key, label, text) : null;
    if (problem !== null) return problem;
  }
  return out;
}

function controller(form: DriveForm, mode: DriveMode): Record<string, unknown> | { readonly error: string } {
  const sampleHz = required('the controller sample rate (Hz)', form.sampleHz);
  if (isError(sampleHz)) return sampleHz;
  if (form.control === 'tune') {
    const bandwidthHz = required('the loop bandwidth (Hz)', form.bandwidthHz);
    const dampingRatio = required('the damping ratio', form.dampingRatio);
    if (isError(bandwidthHz)) return bandwidthHz;
    if (isError(dampingRatio)) return dampingRatio;
    return { sampleHz, tune: { bandwidthHz, dampingRatio } };
  }
  const kp = required('the proportional gain kp', form.kp);
  const ki = optional('ki', form.ki);
  const kpPosition = mode === 'position' ? optional('kpPosition', form.kpPosition) : undefined;
  if (isError(kp)) return kp;
  if (isError(ki)) return ki;
  if (isError(kpPosition)) return kpPosition;
  return { sampleHz, gains: { kp, ...(ki === undefined ? {} : { ki }), ...(kpPosition === undefined ? {} : { kpPosition }) } };
}

/** The voltage field of the mode: a constant (`volts`, plus the supply frequency of an induction motor) or a profile. */
function supply(kind: Kind, form: DriveForm): Record<string, unknown> | { readonly error: string } {
  const out: Record<string, unknown> = {};
  if (form.voltageSource === 'constant') {
    const volts = required('the terminal voltage (V)', form.volts);
    if (isError(volts)) return volts;
    out['volts'] = volts;
  } else {
    if (form.profile === '') return fail('Pick a voltage profile.');
    out['profile'] = form.profile;
  }
  if (kind === 'induction') {
    const frequencyHz = required('the supply frequency (Hz)', form.frequencyHz);
    if (isError(frequencyHz)) return frequencyHz;
    out['frequencyHz'] = frequencyHz;
  }
  return out;
}

/** Params of `set_motor_drive` for a motor of `kind`, or the first thing the form is missing. Only fields the kind uses are sent (the command refuses the rest). */
export function buildDriveParams(motor: string, kind: Kind, form: DriveForm): FormResult {
  const { mode } = form;
  const params: Record<string, unknown> = { motor, mode };
  if (mode === 'voltage') {
    const source = supply(kind, form);
    if (isError(source)) return source;
    Object.assign(params, source);
  } else {
    if (form.profile === '') return fail(`Pick the ${QUANTITIES_BY_MODE[mode].join(' or ')} profile the ${mode} mode follows.`);
    params['profile'] = form.profile;
  }
  const numbers = gatherNumbers(kind, form);
  if (isError(numbers)) return numbers;
  for (const [key, value] of Object.entries(numbers)) if (value !== undefined) params[key] = value;
  if (isClosedLoop(kind, mode)) {
    const loop = controller(form, mode);
    if (isError(loop)) return loop;
    Object.assign(params, loop);
  }
  if (isClosedLoop(kind, mode) && form.feedforward) params['feedforward'] = true;
  if (takesTarget(kind, mode) && form.target.trim() !== '') params['target'] = form.target.trim();
  return { params };
}

/** The form a stored drive opens with (its numbers as text), so a change starts from what is there. */
export function formOfDrive(drive: {
  readonly mode: DriveMode;
  readonly volts?: number;
  readonly frequencyHz?: number;
  readonly stepDivision?: number;
  readonly profile?: string;
  readonly currentLimitA?: number;
  readonly busVoltageV?: number;
  readonly sampleHz?: number;
  readonly gains?: { readonly kp: number; readonly ki: number; readonly kpPosition: number };
  readonly tune?: { readonly bandwidthHz: number; readonly dampingRatio: number };
  readonly feedforward?: boolean;
  readonly effortLimit?: number;
  readonly target?: string;
}): DriveForm {
  const text = (value: number | undefined): string => (value === undefined ? '' : String(value));
  return {
    mode: drive.mode,
    voltageSource: drive.volts === undefined && drive.profile !== undefined ? 'profile' : 'constant',
    volts: text(drive.volts),
    frequencyHz: text(drive.frequencyHz),
    stepDivision: text(drive.stepDivision),
    profile: drive.profile ?? '',
    currentLimitA: text(drive.currentLimitA),
    busVoltageV: text(drive.busVoltageV),
    sampleHz: text(drive.sampleHz),
    control: drive.gains === undefined ? 'tune' : 'gains',
    kp: text(drive.gains?.kp),
    ki: text(drive.gains?.ki),
    kpPosition: drive.gains === undefined || drive.gains.kpPosition === 0 ? '' : text(drive.gains.kpPosition),
    bandwidthHz: text(drive.tune?.bandwidthHz),
    dampingRatio: drive.tune === undefined ? EMPTY_DRIVE_FORM.dampingRatio : String(drive.tune.dampingRatio),
    feedforward: drive.feedforward === true,
    effortLimit: text(drive.effortLimit),
    target: drive.target ?? '',
  };
}

// ---- add_motor kind dc ----

export interface DcMotorForm {
  readonly joint: string;
  readonly nominalVoltageV: string;
  readonly terminalResistanceOhm: string;
  readonly torqueConstantNmPerA: string;
  readonly rotorInertiaKgM2: string;
  readonly terminalInductanceH: string;
  readonly noLoadCurrentA: string;
  readonly nominalCurrentA: string;
  readonly peakCurrentA: string;
  readonly rthWindingHousingKPerW: string;
  readonly rthHousingAmbientKPerW: string;
  readonly tauWindingS: string;
  readonly tauMotorS: string;
  readonly maxWindingC: string;
  readonly gearRatio: string;
  readonly gearEfficiency: string;
  readonly sourceName: string;
  readonly sourceGrade: 'A' | 'B' | 'C';
}

export const EMPTY_DC_FORM: DcMotorForm = {
  joint: '',
  nominalVoltageV: '',
  terminalResistanceOhm: '',
  torqueConstantNmPerA: '',
  rotorInertiaKgM2: '',
  terminalInductanceH: '',
  noLoadCurrentA: '',
  nominalCurrentA: '',
  peakCurrentA: '',
  rthWindingHousingKPerW: '',
  rthHousingAmbientKPerW: '',
  tauWindingS: '',
  tauMotorS: '',
  maxWindingC: '',
  gearRatio: '',
  gearEfficiency: '',
  sourceName: '',
  sourceGrade: 'B',
};

const REQUIRED_SHEET: readonly [keyof DcMotorForm, string, string][] = [
  ['nominalVoltageV', 'nominalVoltageV', 'the rated voltage (V)'],
  ['terminalResistanceOhm', 'terminalResistanceOhm', 'the terminal resistance (ohm)'],
  ['torqueConstantNmPerA', 'torqueConstantNmPerA', 'the torque constant (N*m/A)'],
  ['rotorInertiaKgM2', 'rotorInertiaKgM2', 'the rotor inertia (kg*m^2)'],
];
const OPTIONAL_SHEET: readonly [keyof DcMotorForm, string, string][] = [
  ['terminalInductanceH', 'terminalInductanceH', 'The terminal inductance'],
  ['noLoadCurrentA', 'noLoadCurrentA', 'The no-load current'],
  ['nominalCurrentA', 'nominalCurrentA', 'The nominal current'],
  ['peakCurrentA', 'peakCurrentA', 'The peak current'],
];

const THERMAL_LABELS = {
  rthWindingHousingKPerW: 'the winding-housing thermal resistance',
  rthHousingAmbientKPerW: 'the housing-ambient thermal resistance',
  tauWindingS: 'the winding time constant',
  tauMotorS: 'the motor time constant',
  maxWindingC: 'the maximum winding temperature',
} as const;
const THERMAL_FIELDS = Object.keys(THERMAL_LABELS) as (keyof typeof THERMAL_LABELS)[];

/** The five thermal numbers together or none: size_drive's winding temperature and the winding chart need all of them. */
function thermalOf(form: DcMotorForm): Record<string, number> | null | { readonly error: string } {
  const given = THERMAL_FIELDS.filter((key) => form[key].trim() !== '');
  if (given.length === 0) return null;
  if (given.length < THERMAL_FIELDS.length)
    return fail('Thermal data needs all five numbers (two thermal resistances, two time constants, maximum winding temperature).');
  const out: Record<string, number> = {};
  for (const key of THERMAL_FIELDS) {
    const value = required(THERMAL_LABELS[key], form[key]);
    if (isError(value)) return value;
    out[key] = value;
  }
  return out;
}

/** Params of `add_motor` kind "dc": the datasheet, where it comes from (required) and an optional gearhead. */
export function buildDcMotorParams(form: DcMotorForm): FormResult {
  if (form.joint === '') return fail('Pick the joint the motor drives.');
  if (form.sourceName.trim() === '') return fail('Name where the datasheet numbers come from.');
  const datasheet: Record<string, unknown> = {};
  for (const [field, key, label] of REQUIRED_SHEET) {
    const value = required(label, String(form[field]));
    if (isError(value)) return value;
    datasheet[key] = value;
  }
  for (const [field, key, label] of OPTIONAL_SHEET) {
    const value = optional(label, String(form[field]));
    if (isError(value)) return value;
    if (value !== undefined) datasheet[key] = value;
  }
  const thermal = thermalOf(form);
  if (isError(thermal)) return thermal;
  if (thermal !== null) datasheet['thermal'] = thermal;
  const params: Record<string, unknown> = {
    joint: form.joint,
    kind: 'dc',
    datasheet,
    source: { name: form.sourceName.trim(), grade: form.sourceGrade },
  };
  const ratio = optional('The gearhead ratio', form.gearRatio);
  const efficiency = optional('The gearhead efficiency', form.gearEfficiency);
  if (isError(ratio)) return ratio;
  if (isError(efficiency)) return efficiency;
  if (ratio !== undefined) {
    if (efficiency === undefined) return fail('Enter the gearhead efficiency (0..1) with its ratio.');
    params['gearhead'] = { ratio, efficiency };
  } else if (efficiency !== undefined) return fail('A gearhead efficiency needs the ratio.');
  return { params };
}

// ---- add_motion_profile ----

export interface SegmentForm {
  readonly kind: 'move' | 'dwell';
  readonly law: string;
  readonly to: string;
  readonly duration: string;
  readonly vmax: string;
  readonly amax: string;
}

export interface ProfileForm {
  readonly quantity: ProfileQuantity;
  readonly unit: string;
  readonly start: string;
  readonly repeat: string;
  readonly segments: readonly SegmentForm[];
}

export const PROFILE_UNITS: Readonly<Record<'position' | 'velocity' | 'torque' | 'voltage' | 'frequency', readonly string[]>> = {
  position: ['deg', 'rad', 'rev'],
  velocity: ['rpm', 'rad/s', 'deg/s'],
  torque: ['N*m', 'mN*m'],
  voltage: ['V', 'mV'],
  frequency: ['Hz'],
};

export const MOVE_LAWS = [
  'cycloidal',
  'poly345',
  'harmonic',
  'modified_trapezoid',
  'modified_sine',
  'linear',
  'trapezoid',
  's_curve',
] as const;

export const EMPTY_SEGMENT: SegmentForm = { kind: 'move', law: 'cycloidal', to: '', duration: '', vmax: '', amax: '' };

export const EMPTY_PROFILE_FORM: ProfileForm = { quantity: 'velocity', unit: 'rpm', start: '', repeat: '', segments: [EMPTY_SEGMENT] };

function buildSegment(segment: SegmentForm, index: number): Record<string, unknown> | { readonly error: string } {
  const where = `Segment ${index + 1}`;
  const duration = optional(`${where} duration`, segment.duration);
  if (isError(duration)) return duration;
  if (segment.kind === 'dwell') return duration === undefined ? fail(`${where}: enter the dwell time (s).`) : { kind: 'dwell', duration };
  const to = required(`${where} target value`, segment.to);
  const vmax = optional(`${where} vmax`, segment.vmax);
  const amax = optional(`${where} amax`, segment.amax);
  if (isError(to)) return to;
  if (isError(vmax)) return vmax;
  if (isError(amax)) return amax;
  return {
    kind: 'move',
    law: segment.law,
    to,
    ...(duration === undefined ? {} : { duration }),
    ...(vmax === undefined ? {} : { vmax }),
    ...(amax === undefined ? {} : { amax }),
  };
}

/** Params of `add_motion_profile`: the quantity, its unit and the segments played one after the other. */
export function buildProfileParams(form: ProfileForm): FormResult {
  const segments: Record<string, unknown>[] = [];
  for (const [index, segment] of form.segments.entries()) {
    const built = buildSegment(segment, index);
    if (isError(built)) return built;
    segments.push(built);
  }
  const start = optional('The start value', form.start);
  const repeat = optional('The repeat count', form.repeat);
  if (isError(start)) return start;
  if (isError(repeat)) return repeat;
  return {
    params: {
      quantity: form.quantity,
      unit: form.unit,
      segments,
      ...(start === undefined ? {} : { start }),
      ...(repeat === undefined ? {} : { repeat }),
    },
  };
}
