/** Member input of the work-package commands: references an agent gives (ids, names, tags) become the ids a package stores. */

import type { CadDocument } from '@core/model/types';
import { z } from '@core/commands/schema';
import { getPiping } from '../../plant/piping/model';
import { resolveObject } from '../coordination/resolve';
import { getHvac } from '../hvac/model';
import { own } from '../shared/own';
import { findSpace, getSpaces } from '../spaces/model';
import { isInstallableId } from './installables';
import { MAX_ID_LENGTH, MAX_MEMBERS, type PackageMembers, type ResolvedMembers } from './model';

export const membersParam = z
  .object({
    spaceIds: z
      .array(z.string().min(1).max(MAX_ID_LENGTH))
      .max(MAX_MEMBERS)
      .optional()
      .describe(
        'Spaces (ids or names, define_space): every installable object whose centroid is inside the space at report time (cables have no body and never join by space).',
      ),
    systems: z
      .array(z.string().min(1).max(MAX_ID_LENGTH))
      .max(MAX_MEMBERS)
      .optional()
      .describe('Systems: a pipe line (id or line number) or an HVAC system (id or name); every run of it, now and after re-routing.'),
    objectIds: z
      .array(z.string().min(1).max(MAX_ID_LENGTH))
      .max(MAX_MEMBERS)
      .optional()
      .describe('Installable objects: building element ids or marks, pipe / duct / containment run ids, cable ids.'),
  })
  .describe('What the package holds, by space, system and object; any combination, each list optional.');

export interface MemberRefusal {
  readonly code: string;
  readonly message: string;
  readonly ids: readonly string[];
  readonly path: string;
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];

function canonicalSystem(doc: CadDocument, reference: string): string | MemberRefusal {
  const piping = getPiping(doc);
  const hvac = getHvac(doc);
  const byId = [
    own(piping.lines, reference) === undefined ? null : reference,
    own(hvac.systems, reference) === undefined ? null : reference,
  ].filter((id): id is string => id !== null);
  const byName = [
    ...Object.values(piping.lines)
      .filter((line) => line.lineNumber === reference)
      .map((line) => line.id),
    ...Object.values(hvac.systems)
      .filter((system) => system.name === reference)
      .map((system) => system.id),
  ];
  const found = unique(byId.length > 0 ? byId : byName);
  if (found.length === 1) return found[0] as string;
  const path = 'members.systems';
  return found.length === 0
    ? { code: 'CWP_SYSTEM_UNKNOWN', message: `no pipe line or HVAC system "${reference}"`, ids: [reference], path }
    : { code: 'CWP_SYSTEM_AMBIGUOUS', message: `"${reference}" names ${found.length} systems (${found.join(', ')})`, ids: found, path };
}

function canonicalObject(doc: CadDocument, reference: string): string | MemberRefusal {
  const path = 'members.objectIds';
  if (isInstallableId(doc, reference)) return reference;
  const resolved = resolveObject(doc, reference);
  if (!resolved.ok) return { code: 'CWP_OBJECT_UNKNOWN', message: `no object "${reference}"`, ids: [reference], path };
  if (isInstallableId(doc, resolved.id)) return resolved.id;
  return {
    code: 'CWP_OBJECT_NOT_INSTALLABLE',
    message: `${reference} (${resolved.id}) is not an installable object (a pipe line is a system: use members.systems)`,
    ids: [reference],
    path,
  };
}

/** The members with every reference replaced by the id it names now, or the first reference that names nothing. */
export function canonicalMembers(doc: CadDocument, members: PackageMembers): ResolvedMembers | MemberRefusal {
  const spaces: string[] = [];
  for (const reference of members.spaceIds ?? []) {
    const space = findSpace(getSpaces(doc), reference);
    if (space === undefined)
      return { code: 'CWP_SPACE_UNKNOWN', message: `no space "${reference}"`, ids: [reference], path: 'members.spaceIds' };
    spaces.push(space.id);
  }
  const systems: string[] = [];
  for (const reference of members.systems ?? []) {
    const system = canonicalSystem(doc, reference);
    if (typeof system !== 'string') return system;
    systems.push(system);
  }
  const objects: string[] = [];
  for (const reference of members.objectIds ?? []) {
    const object = canonicalObject(doc, reference);
    if (typeof object !== 'string') return object;
    objects.push(object);
  }
  return { spaceIds: unique(spaces), systems: unique(systems), objectIds: unique(objects) };
}

export const isMemberRefusal = (value: ResolvedMembers | MemberRefusal): value is MemberRefusal => 'code' in value;
