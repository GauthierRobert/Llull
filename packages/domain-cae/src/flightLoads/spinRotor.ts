/** Hub point and thrust axis of a flight-model rotor for a spin sweep, read through the registry (inspect_dynamics; L10: no import of the dynamics plugin). */

import type { ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { isRecord } from '@lib/isRecord';

const isVec3 = (value: unknown): value is Vec3 =>
  Array.isArray(value) && value.length === 3 && value.every((component) => typeof component === 'number' && Number.isFinite(component));

/**
 * The rotation axis and a point on it of rotor `rotorId`: the rotor's thrust axis through its hub (document units) and its diameter in metres (null when the record has none).
 * @failure inspect_dynamics unregistered, no such rotor, or a rotor record without a finite hub / non-zero axis -> text
 */
export function rotorSpinAxis(
  doc: CadDocument,
  rotorId: string,
  ctx: ExecutionContext,
): { axis: Vec3; point: Vec3; diameterM: number | null } | string {
  const inspect = ctx?.registry('inspect_dynamics');
  if (inspect === undefined) return 'inspect_dynamics is not registered (the dynamics plugin is not installed)';
  const result = inspect.run(doc, { mobility: false }, ctx);
  const flight = isRecord(result.data) ? result.data['flight'] : undefined;
  const rotors = isRecord(flight) && isRecord(flight['rotors']) ? flight['rotors'] : {};
  const rotor = Object.hasOwn(rotors, rotorId) ? rotors[rotorId] : undefined;
  if (!isRecord(rotor)) return `no rotor '${rotorId}' in the flight model (add_rotor)`;
  const { hub, axis } = rotor;
  if (!isVec3(hub) || !isVec3(axis) || axis.every((component) => component === 0))
    return `rotor '${rotorId}' has no finite hub point and non-zero axis`;
  const diameter = rotor['diameter'];
  return { axis, point: hub, diameterM: typeof diameter === 'number' && Number.isFinite(diameter) && diameter > 0 ? diameter : null };
}
