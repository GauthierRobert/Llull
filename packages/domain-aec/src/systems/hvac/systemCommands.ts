/** `create_hvac_system` (HVC §4): a named air system with its type and air state; route_duct also creates one on first use. */

import { own } from '../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { noop } from '@core/commands/noop';
import { refuse } from './codes';
import { airProperties } from './flow/air';
import { SYSTEM_TYPES, getHvac, withHvac, type HvacSystem, type HvacSystemType } from './model';

const SYSTEM_ID = /^[A-Za-z0-9._-]+$/;

/** `doc` with `system` added (or unchanged when present). */
export function withSystem(doc: CadDocument, system: HvacSystem): CadDocument {
  const hvac = getHvac(doc);
  if (own(hvac.systems, system.id) !== undefined) return doc;
  return withHvac(doc, { ...hvac, systems: { ...hvac.systems, [system.id]: system }, systemOrder: [...hvac.systemOrder, system.id] });
}

export const isSystemId = (id: string): boolean => SYSTEM_ID.test(id);

export const defaultSystem = (id: string, type: HvacSystemType): HvacSystem => ({ id, name: id, type, air: {} });

/**
 * @affects systems.hvac.systems[id]
 * @invariant air temperature / altitude change density and viscosity in every flow function (no correction factors); absent = standard air
 * @failure bad id, temperature outside -60..200 degC or altitude outside -500..9000 m -> HVC_SYSTEM_INVALID; same id with other content -> HVC_SYSTEM_INVALID
 */
export const createHvacSystem = defineCommand({
  name: 'create_hvac_system',
  description:
    'Create an HVAC air system (supply / return / exhaust / outdoor) with its air state: temperatureC and altitudeM change the air density and viscosity used by size_ducts and hvac_pressure_drop (absent = standard air 20 degC, sea level). route_duct creates a supply system with standard air when its systemId is new.',
  params: z.object({
    id: z.string().describe('System id, e.g. "SA-1" (letters, digits, . _ -).'),
    name: z.string().describe('Display name; default the id.').optional(),
    type: z.enum(SYSTEM_TYPES).describe('System type.'),
    temperatureC: z.number().describe('Air temperature, degC.').optional(),
    altitudeM: z.number().describe('Site altitude above sea level, m (barometric pressure).').optional(),
  }),
  run: (doc, { id, name, type, temperatureC, altitudeM }): CommandResult => {
    const fail = (reason: string, paths: string[]): CommandResult =>
      refuse(doc, 'create_hvac_system', 'HVC_SYSTEM_INVALID', reason, [id], paths);
    if (!isSystemId(id)) return fail('the id may hold letters, digits, dot, underscore, hyphen', ['id']);
    if (temperatureC !== undefined && !(temperatureC >= -60 && temperatureC <= 200))
      return fail('temperatureC must be in -60..200', ['temperatureC']);
    if (altitudeM !== undefined && !(altitudeM >= -500 && altitudeM <= 9000)) return fail('altitudeM must be in -500..9000', ['altitudeM']);
    const system: HvacSystem = {
      id,
      name: name ?? id,
      type,
      air: { ...(temperatureC === undefined ? {} : { temperatureC }), ...(altitudeM === undefined ? {} : { altitudeM }) },
    };
    const existing = own(getHvac(doc).systems, id);
    if (existing !== undefined)
      return JSON.stringify(existing) === JSON.stringify(system)
        ? noop(doc, `HVAC system ${id} already exists with the same content.`)
        : fail(`system ${id} exists with other content`, ['id']);
    const air = airProperties(system.air);
    return {
      document: withSystem(doc, system),
      summary: `Created HVAC ${type} system ${id}: air ${+air.densityKgM3.toFixed(4)} kg/m3, nu ${air.kinematicViscosityM2s.toExponential(4)} m2/s at ${+air.pressureKPa.toFixed(3)} kPa.`,
      affected: [id],
      data: { systemId: id, air },
    };
  },
});
