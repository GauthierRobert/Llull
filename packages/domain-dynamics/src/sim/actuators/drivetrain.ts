/**
 * What every datasheet motor shares (PHY-23 TR-DRV-05 / 12): the gearhead between the motor shaft and the joint (joint speed = motor speed / N), the
 * rotor inertia and Coulomb friction seen at the joint, and the largest phase current the drive commands.
 */

import type { Gearhead } from '@core/model/drives';

export interface Drivetrain {
  readonly gearRatio: number;
  readonly efficiencyForward: number;
  readonly efficiencyBack: number;
  /**
   * kg·m² about the joint: η_f · (rotor + gearhead) · N². The gear mesh sits between the rotor and the joint, so the rotor's own inertial torque
   * is upstream of the loss: J_o·α = η·N·(τ_em - J_r·N·α) gives (J_o + η·N²·J_r)·α = η·N·τ_em while the motor drives the load; `jointTorque`
   * makes up the difference while the load drives the motor.
   */
  readonly armatureKgM2: number;
  /** N·m about the joint: the rotor's Coulomb friction at the motor shaft, through the gearhead (η_f · N times at the joint). */
  readonly frictionNm: number;
  /** A: the largest current the drive commands by default. */
  readonly currentLimitA: number;
}

/** The drivetrain of a motor with `gearhead` (absent = a 1:1 lossless coupling), rotor inertia and shaft friction `shaftFrictionNm` (N·m). */
export function drivetrainOf(
  gearhead: Gearhead | undefined,
  rotorInertiaKgM2: number,
  shaftFrictionNm: number,
  currentLimitA: number,
): Drivetrain {
  const ratio = gearhead === undefined ? 1 : gearhead.ratio;
  const efficiency = gearhead === undefined ? 1 : gearhead.efficiency;
  const gearInertia = gearhead === undefined || gearhead.inertiaKgM2 === undefined ? 0 : gearhead.inertiaKgM2;
  return {
    gearRatio: ratio,
    efficiencyForward: efficiency,
    efficiencyBack: gearhead === undefined || gearhead.efficiencyBack === undefined ? efficiency : gearhead.efficiencyBack,
    armatureKgM2: efficiency * (rotorInertiaKgM2 + gearInertia) * ratio * ratio,
    frictionNm: efficiency * ratio * shaftFrictionNm,
    currentLimitA,
  };
}

/**
 * What the joint did in the last step, from which the load on the gear mesh is read: `acceleration` = (torque + others) / `inertia`, every other
 * load on the joint (gravity, friction, other motors, coupled bodies) being held over one step.
 */
export interface MeshState {
  /** kg·m² about the joint (bodies it carries + armature). */
  readonly inertia: number;
  /** N·m: everything but this motor that acted on the joint, `inertia · acceleration − torque` of the last step (0 before the first step). */
  readonly otherTorque: number;
}

export interface JointTorque {
  /** N·m on the joint, beside the armature inertia and the rotor friction the engine carries. */
  readonly torque: number;
  /** J the shaft gives and the joint does not get over a step of `dt` (a braking rotor returns the share booked while it was run up). */
  readonly gearLossJ: number;
}

/**
 * The gear mesh carries the shaft torque LESS what the rotor takes, T_mesh = τ − J_r·N·α − T_f·sgn ω, and its power decides the direction of the loss:
 * the motor drives the load (T_joint = N·η_f·T_mesh) or the load drives the motor (T_joint = N·T_mesh / η_b). The engine integrates the rotor as the
 * forward-driven armature and friction η_f·N²·J_r and η_f·N·T_f; when the load drives, the rotor weighs 1 / η_b instead of η_f, so the
 * difference, `excess` times the rotor's share, is taken off the joint torque.
 */
const excessOf = (p: Drivetrain): number => 1 / (p.efficiencyForward * p.efficiencyBack) - 1;

/** True when the direction of the power through the gearhead changes what the rotor weighs at the joint. */
export const isLossy = (p: Drivetrain): boolean => excessOf(p) > 0;

interface RotorShare {
  readonly excess: number;
  /** Joint acceleration under the joint torque `torque` (N·m on top of the armature and friction of the engine). */
  readonly accelerationAt: (torque: number) => number;
  /** N·m at the joint: the forward-driven armature torque and rotor friction at `acceleration`. */
  readonly rotorAt: (acceleration: number) => number;
}

function rotorShare(p: Drivetrain, omegaMotor: number, mesh: MeshState): RotorShare {
  const friction = p.frictionNm * Math.sign(omegaMotor);
  return {
    excess: excessOf(p),
    accelerationAt: (torque) => (torque + mesh.otherTorque) / mesh.inertia,
    rotorAt: (acceleration) => p.armatureKgM2 * acceleration + friction,
  };
}

/** Load torque below this share of the joint torque is no load: the mesh is taken as driving (both laws agree there). */
const NO_LOAD = 1e-9;

/** True when the load drives the motor under the joint torque `torque`: the torque the mesh passes on to the load opposes the motion. */
function loadDrives(share: RotorShare, torque: number, omegaMotor: number): boolean {
  const rotor = share.rotorAt(share.accelerationAt(torque));
  return (torque - rotor) * Math.sign(omegaMotor) < -NO_LOAD * (Math.abs(torque) + Math.abs(rotor));
}

/** Joint torque of the motor shaft torque `shaftTorque` (N·m) at motor speed `omegaMotor`, the loss following the power through the gear mesh. */
export function jointTorque(p: Drivetrain, shaftTorque: number, omegaMotor: number, mesh: MeshState, dt: number): JointTorque {
  const power = shaftTorque * omegaMotor;
  const driving = p.gearRatio * p.efficiencyForward * shaftTorque;
  const share = rotorShare(p, omegaMotor, mesh);
  if (share.excess === 0 || !(mesh.inertia > 0) || !loadDrives(share, driving, omegaMotor))
    return { torque: driving, gearLossJ: (1 - p.efficiencyForward) * power * dt };
  // F = N·τ/η_b − excess·rotor(α), α = (F + others) / J, solved for F
  const torque =
    ((p.gearRatio * shaftTorque) / p.efficiencyBack - share.excess * share.rotorAt(mesh.otherTorque / mesh.inertia)) /
    (1 + (share.excess * p.armatureKgM2) / mesh.inertia);
  return { torque, gearLossJ: (power - (torque * omegaMotor) / p.gearRatio) * dt };
}

/** Motor shaft torque that puts joint torque `torque` on the joint at motor speed `omegaMotor` (inverse of `jointTorque`). */
export function shaftTorqueFor(p: Drivetrain, torque: number, omegaMotor: number, mesh: MeshState): number {
  const share = rotorShare(p, omegaMotor, mesh);
  if (share.excess === 0 || !(mesh.inertia > 0) || !loadDrives(share, torque, omegaMotor))
    return torque / (p.gearRatio * p.efficiencyForward);
  return ((torque + share.excess * share.rotorAt(share.accelerationAt(torque))) * p.efficiencyBack) / p.gearRatio;
}
