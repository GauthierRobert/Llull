/** Every actuator of a document as the one block the engine takes: datasheet motors first, hydraulic cylinders after them. */

import type { ActuatorBlock } from '@core/dynamics/physicsEngine';
import type { DynamicsModel } from '@core/model/dynamics';
import { buildHydraulics, type HydraulicRefusal, type HydraulicRuntime } from '../hydraulic/block';
import { buildActuators, type ActuatorContext, type ActuatorRefusal, type DriveRuntime } from './block';
import { mergeActuatorBlocks } from './merge';

export interface CombinedActuators {
  /** Null when the document has no driven motor, no motor coasting behind a lossy gearhead and no cylinder. */
  readonly block: ActuatorBlock | null;
  readonly drives: readonly DriveRuntime[];
  readonly hydraulics: readonly HydraulicRuntime[];
}

export interface CombinedRefusal {
  readonly error: string;
  readonly code: ActuatorRefusal['code'] | HydraulicRefusal['code'];
}

const isRefusal = (value: unknown): value is ActuatorRefusal | HydraulicRefusal =>
  typeof value === 'object' && value !== null && 'code' in value;

export function buildAllActuators(
  dynamics: DynamicsModel,
  context: ActuatorContext & { readonly signOf: (joint: string) => number },
): CombinedActuators | CombinedRefusal {
  const motors = buildActuators(dynamics, context);
  if (isRefusal(motors)) return { error: `${motors.code} — ${motors.error}`, code: motors.code };
  const hydraulics = buildHydraulics(dynamics, { ...context, auxOffset: motors === null ? 0 : motors.block.size });
  if (isRefusal(hydraulics)) return { error: `${hydraulics.code} — ${hydraulics.error}`, code: hydraulics.code };
  const block =
    motors === null
      ? (hydraulics?.block ?? null)
      : hydraulics === null
        ? motors.block
        : mergeActuatorBlocks(motors.block, hydraulics.block);
  return { block, drives: motors?.drives ?? [], hydraulics: hydraulics?.runs ?? [] };
}
