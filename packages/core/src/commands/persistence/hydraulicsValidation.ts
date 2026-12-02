/** Load-time validation of `dynamics.hydraulicCylinders` (PHY-23 DRV-V1): numbers, valve, and the references to a prismatic joint and an opening profile. Total: hostile records give a problem, never a throw. */

import { isRecord } from '../../lib/isRecord';
import { isFiniteNumber } from '../../lib/isFiniteNumber';

type Check = (record: Record<string, unknown>) => string | null;

const isPositive = (value: unknown): value is number => isFiniteNumber(value) && value > 0;
const POSITIVE = [
  'boreMm',
  'rodDiameterMm',
  'strokeMm',
  'supplyPressurePa',
  'orificeAreaMm2',
  'oilDensityKgM3',
  'bulkModulusPa',
  'deadVolumeCm3',
] as const;

/** Problem of the inlet-compressibility fields of a meter_out cylinder and of the check valve / pump limit that need them there, or null. */
function inletFieldsProblem(cylinder: Record<string, unknown>, circuit: unknown): string | null {
  const [inlet, inletOrifice] = [cylinder['inletCompressibility'], cylinder['inletOrificeAreaMm2']];
  if (inlet !== undefined && typeof inlet !== 'boolean') return 'inletCompressibility must be a boolean';
  if (inletOrifice !== undefined && !isPositive(inletOrifice)) return 'inletOrificeAreaMm2 must be a finite number > 0';
  if ((inlet === true || inletOrifice !== undefined) && circuit !== 'meter_out')
    return `${inlet === true ? 'inletCompressibility' : 'inletOrificeAreaMm2'} needs circuit 'meter_out'`;
  if (inletOrifice !== undefined && inlet !== true) return 'inletOrificeAreaMm2 needs inletCompressibility true';
  if (
    circuit === 'meter_out' &&
    inlet !== true &&
    (cylinder['supplyCheckValve'] !== undefined || cylinder['pumpFlowLimitLpm'] !== undefined)
  )
    return "on circuit 'meter_out' supplyCheckValve and pumpFlowLimitLpm need inletCompressibility true";
  return null;
}

/** Problem of the optional fields (initial pressure, leakage, relief valve, circuit, return volume), or null. */
const optionalProblem: Check = (cylinder) => {
  const pressure = cylinder['initialPressurePa'];
  if (pressure !== undefined && !(isFiniteNumber(pressure) && pressure >= 0)) return 'initialPressurePa must be a finite number >= 0';
  const leakage = cylinder['leakageLpmPerMPa'];
  if (leakage !== undefined && !(isFiniteNumber(leakage) && leakage >= 0)) return 'leakageLpmPerMPa must be a finite number >= 0';
  const seal = cylinder['pistonSealLeakageLpmPerMPa'];
  if (seal !== undefined && !(isFiniteNumber(seal) && seal >= 0)) return 'pistonSealLeakageLpmPerMPa must be a finite number >= 0';
  const check = cylinder['supplyCheckValve'];
  if (check !== undefined && !(isRecord(check) && isFiniteNumber(check['crackingPressurePa']) && check['crackingPressurePa'] >= 0))
    return 'supplyCheckValve must be { crackingPressurePa >= 0 }';
  const pump = cylinder['pumpFlowLimitLpm'];
  if (pump !== undefined && !isPositive(pump)) return 'pumpFlowLimitLpm must be a finite number > 0';
  const relief = cylinder['reliefValve'];
  if (relief !== undefined && !(isRecord(relief) && isPositive(relief['crackingPressurePa']) && isPositive(relief['flowLpmPerMPa'])))
    return 'reliefValve must be { crackingPressurePa > 0, flowLpmPerMPa > 0 }';
  const [circuit, returnVolume] = [cylinder['circuit'], cylinder['returnDeadVolumeCm3']];
  if (circuit !== undefined && !['meter_in', 'meter_out', 'regenerative'].includes(String(circuit)))
    return "circuit must be 'meter_in', 'meter_out' or 'regenerative'";
  if (circuit === 'regenerative' && cylinder['direction'] !== 'extend') return "circuit 'regenerative' needs direction 'extend'";
  if (circuit === 'regenerative' && isFiniteNumber(seal) && seal > 0)
    return "circuit 'regenerative' has no piston seal between two chambers";
  const inletProblem = inletFieldsProblem(cylinder, circuit);
  if (inletProblem !== null) return inletProblem;
  if (returnVolume !== undefined && !isPositive(returnVolume)) return 'returnDeadVolumeCm3 must be a finite number > 0';
  if (returnVolume === undefined && (circuit === 'meter_out' || circuit === 'regenerative'))
    return `circuit '${circuit}' needs returnDeadVolumeCm3 (a finite number > 0)`;
  return null;
};

/** Problem of a hydraulic cylinder record, or null. */
export const hydraulicCylinderProblem: Check = (cylinder) => {
  if (typeof cylinder['joint'] !== 'string') return 'joint must be a joint id';
  const bad = POSITIVE.find((key) => !isPositive(cylinder[key]));
  if (bad !== undefined) return `${bad} must be a finite number > 0`;
  const cd = cylinder['dischargeCoefficient'];
  if (!isFiniteNumber(cd) || cd <= 0 || cd > 1) return 'dischargeCoefficient must be in (0, 1]';
  const [bore, rod, stroke, extension] = [
    cylinder['boreMm'],
    cylinder['rodDiameterMm'],
    cylinder['strokeMm'],
    cylinder['initialExtensionMm'],
  ];
  if ((rod as number) >= (bore as number)) return 'rodDiameterMm must be smaller than boreMm';
  if (!isFiniteNumber(extension) || extension < 0 || extension > (stroke as number)) return 'initialExtensionMm must be in 0..strokeMm';
  if (cylinder['extendsAlong'] !== 'positive' && cylinder['extendsAlong'] !== 'negative')
    return "extendsAlong must be 'positive' or 'negative'";
  if (cylinder['direction'] !== 'extend' && cylinder['direction'] !== 'retract') return "direction must be 'extend' or 'retract'";
  const optional = optionalProblem(cylinder);
  if (optional !== null) return optional;
  const valve = cylinder['valve'];
  if (!isRecord(valve)) return 'valve must be { profile } or { opening }';
  const [profile, opening] = [valve['profile'], valve['opening']];
  if ((profile === undefined) === (opening === undefined)) return 'valve must have exactly one of profile and opening';
  if (profile !== undefined && typeof profile !== 'string') return 'valve.profile must be a profile id';
  if (opening !== undefined && !(isFiniteNumber(opening) && opening > 0 && opening <= 1)) return 'valve.opening must be in (0, 1]';
  const source = cylinder['source'];
  if (
    source !== undefined &&
    !(isRecord(source) && typeof source['name'] === 'string' && ['A', 'B', 'C'].includes(String(source['grade'])))
  )
    return 'source must be { name, grade: A | B | C }';
  return null;
};

/** Cross references of the cylinders: the joint is a prismatic joint, a valve profile exists and has quantity 'opening'; as problems with their paths. */
export function hydraulicReferenceProblems(dynamics: Record<string, unknown>): string[] {
  const [cylinders, joints, profiles] = [dynamics['hydraulicCylinders'], dynamics['joints'], dynamics['profiles']];
  if (!isRecord(cylinders) || !isRecord(joints)) return [];
  return Object.entries(cylinders).flatMap(([id, cylinder]): string[] => {
    if (!isRecord(cylinder)) return [];
    const joint = typeof cylinder['joint'] === 'string' ? joints[cylinder['joint']] : undefined;
    if (!isRecord(joint) || joint['kind'] !== 'prismatic')
      return [`dynamics.hydraulicCylinders['${id}']: joint '${String(cylinder['joint'])}' is not a prismatic joint of the model`];
    const valve = cylinder['valve'];
    const profileId = isRecord(valve) ? valve['profile'] : undefined;
    if (typeof profileId !== 'string') return [];
    const profile = isRecord(profiles) ? profiles[profileId] : undefined;
    if (!isRecord(profile)) return [`dynamics.hydraulicCylinders['${id}']: valve profile '${profileId}' does not exist`];
    return profile['quantity'] === 'opening'
      ? []
      : [`dynamics.hydraulicCylinders['${id}']: valve profile '${profileId}' is not an opening profile`];
  });
}
