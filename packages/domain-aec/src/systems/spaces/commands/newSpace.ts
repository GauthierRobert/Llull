/** Shared tail of the commands that create a fixed-shape space from derived geometry: name / hazard / parent checks, the record and the answer. */

import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { nextId } from '@lib/id';
import { refuseSpaces } from '../codes';
import { hazardOf, type HazardInput } from '../hazard';
import { findSpace, getSpaces, withSpaces, type Space, type SpaceKind, type SpaceShape } from '../model';
import { spaceSummary, volumeOf, type Volume } from '../volume';

export interface NewSpace {
  readonly command: string;
  readonly name: string;
  readonly kind: SpaceKind;
  readonly parentId: string | undefined;
  readonly hazard: HazardInput | undefined;
  readonly shape: SpaceShape;
  /** Human text appended to the summary (what the shape was made from). */
  readonly origin: string;
}

/**
 * @affects systems.spaces.spaces[new id]
 * @failure duplicate name -> SPC_NAME_DUPLICATE; hazard / kind mismatch -> SPC_HAZARD_MISSING; unknown parent -> SPC_PARENT_UNKNOWN
 */
export function addSpace(doc: CadDocument, input: NewSpace): CommandResult {
  const fail = (code: string, message: string, ids: readonly string[], paths: readonly string[]): CommandResult =>
    refuseSpaces(doc, input.command, code, message, ids, paths);
  const slice = getSpaces(doc);
  if (Object.values(slice.spaces).some((space) => space.name === input.name))
    return fail('SPC_NAME_DUPLICATE', `a space "${input.name}" exists`, [], ['name']);
  if ((input.kind === 'hazardous') !== (input.hazard !== undefined))
    return fail(
      'SPC_HAZARD_MISSING',
      input.kind === 'hazardous'
        ? 'a hazardous space needs hazard { zone, ... } (gas zone: gasGroup, tClass; dust zone: dustGroup, maxSurfaceTempC)'
        : `hazard is only for kind hazardous, not ${input.kind}`,
      [],
      ['hazard'],
    );
  const hazard = input.hazard === undefined ? undefined : hazardOf(input.hazard);
  if (typeof hazard === 'string') return fail('SPC_HAZARD_MISSING', hazard, [], ['hazard']);
  const parent = input.parentId === undefined ? undefined : findSpace(slice, input.parentId);
  if (input.parentId !== undefined && parent === undefined)
    return fail('SPC_PARENT_UNKNOWN', `no space "${input.parentId}"`, [input.parentId], ['parentId']);
  const space: Space = {
    id: nextId('space'),
    name: input.name,
    kind: input.kind,
    shape: input.shape,
    ...(parent === undefined ? {} : { parentId: parent.id }),
    ...(hazard === undefined ? {} : { hazard }),
  };
  const volume = volumeOf(doc, space) as Volume;
  return {
    document: withSpaces(doc, { ...slice, spaces: { ...slice.spaces, [space.id]: space }, spaceOrder: [...slice.spaceOrder, space.id] }),
    summary: `Defined ${input.kind} space ${input.name} (${space.id})${parent === undefined ? '' : ` in ${parent.name}`} ${input.origin}: [${volume.min.join(', ')}] .. [${volume.max.join(', ')}] mm.`,
    affected: [space.id],
    data: { space: spaceSummary(space, volume) },
  };
}
