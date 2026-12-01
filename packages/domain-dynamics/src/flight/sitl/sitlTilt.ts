/** Tilt servos of a SITL vehicle (13 FLT-M6): per tilting rotor the angle, its command from a servo channel and the substep mean the rotor law reads. */

import type { RotorRuntime } from '../rotorLaw';
import { stepTiltDeg, tiltDegOfPwm, type RotorTilt } from '../rotorTilt';

export interface SitlTilts {
  /** Servo command from the outputs of one frame (PWM µs per channel, channel 1 first); the first command each servo receives after a reset sets its angle (no slew from the initial one). */
  command(pwm: readonly number[]): void;
  /** One substep of `h` s toward the held commands. */
  step(h: number): void;
  /** Angle read by the rotor law of rotor `index` during the substep (mean of its ends), deg; 0 for a fixed rotor. */
  meanDeg(index: number): number;
  /** Servo speed over the substep, deg/s (the rotor's gyroscopic torque of its own turning). */
  rateDegS(index: number): number;
  /** Servo angle of every rotor, deg, in rotor order. */
  angles(): readonly number[];
  reset(): void;
}

interface Servo {
  readonly index: number;
  readonly tilt: RotorTilt;
  angle: number;
  mean: number;
  target: number;
  rate: number;
  /** A command has reached this servo since the last reset (until then it holds its initial angle). */
  commanded: boolean;
}

export function createSitlTilts(rotors: readonly RotorRuntime[]): SitlTilts {
  const servos: Servo[] = rotors.flatMap((rotor, index) =>
    rotor.rotor.tilt === undefined
      ? []
      : [
          {
            index,
            tilt: rotor.rotor.tilt,
            angle: rotor.rotor.tilt.initialDeg,
            mean: rotor.rotor.tilt.initialDeg,
            target: rotor.rotor.tilt.initialDeg,
            rate: 0,
            commanded: false,
          },
        ],
  );
  const byRotor: (Servo | undefined)[] = rotors.map((_, index) => servos.find((servo) => servo.index === index));
  return {
    command(pwm) {
      for (const servo of servos) {
        const { channel } = servo.tilt;
        const degrees = channel === undefined ? null : tiltDegOfPwm(servo.tilt, pwm[channel - 1] ?? 0);
        if (degrees === null) continue;
        servo.target = degrees;
        if (!servo.commanded) servo.angle = degrees;
        servo.commanded = true;
      }
    },
    step(h) {
      for (const servo of servos) {
        const before = servo.angle;
        servo.angle = stepTiltDeg(servo.tilt, before, servo.target, h);
        servo.mean = 0.5 * (before + servo.angle);
        servo.rate = (servo.angle - before) / h;
      }
    },
    meanDeg: (index) => (byRotor[index] === undefined ? 0 : byRotor[index].mean),
    rateDegS: (index) => (byRotor[index] === undefined ? 0 : byRotor[index].rate),
    angles: () => byRotor.map((servo) => (servo === undefined ? 0 : servo.angle)),
    reset() {
      for (const servo of servos) {
        servo.angle = servo.tilt.initialDeg;
        servo.mean = servo.tilt.initialDeg;
        servo.target = servo.tilt.initialDeg;
        servo.rate = 0;
        servo.commanded = false;
      }
    },
  };
}
