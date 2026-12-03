/** The tag targets of the objects the naming plugin knows: equipment marks, tray / support / member marks, routed line numbers, space names, placed support and trapeze marks. */

import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { BuildingElement } from '@aec/building/types';
import { getBuilding } from '../../building/model';
import { getPiping } from '../../plant/piping/model';
import { drawingsOf, getDrawings, withDrawings } from '../drawings/model';
import { getSpaces, spacesOf, withSpaces } from '../spaces/model';
import { getSupports, withSupports } from '../supports/model';
import { own, ownValues } from '../shared/own';
import { registerTagTarget, type TagTarget, type TaggedObject } from './targets';

type Renames = ReadonlyArray<TaggedObject & { readonly from: string }>;

/** `execute` of a rename command; the refusal text when it was rejected. */
function viaCommand(
  doc: CadDocument,
  command: string,
  params: Record<string, unknown>,
  ctx: Parameters<TagTarget['rename']>[2],
): CadDocument | string {
  const result = execute(doc, command, params, ctx);
  return result.rejected === true ? result.summary : result.document;
}

const findBy = (objects: readonly TaggedObject[], reference: string): string | undefined =>
  objects.find((object) => object.id === reference)?.id ?? objects.find((object) => object.tag === reference)?.id;

const categoryTarget = (
  kind: string,
  objectClass: TagTarget['objectClass'],
  categories: readonly string[],
  command: string,
  param: string,
): TagTarget => {
  const list = (doc: CadDocument): TaggedObject[] =>
    Object.values(getBuilding(doc).elements)
      .filter((element: BuildingElement) => categories.includes(element.category))
      .map((element) => ({ id: element.id, tag: element.mark }));
  return {
    kind,
    objectClass,
    list,
    find: (doc, reference) => findBy(list(doc), reference),
    rename: (doc, renames: Renames, ctx) =>
      viaCommand(doc, command, { renames: renames.map((entry) => ({ [param]: entry.id, tag: entry.tag })) }, ctx),
  };
};

const lineTarget: TagTarget = {
  kind: 'line',
  objectClass: 'line',
  list: (doc) => {
    const piping = getPiping(doc);
    return piping.lineOrder.flatMap((id) => {
      const line = own(piping.lines, id);
      return line === undefined ? [] : [{ id, tag: line.lineNumber }];
    });
  },
  find(doc, reference) {
    return findBy(this.list(doc), reference);
  },
  rename(doc, renames, ctx) {
    let current = doc;
    const apply = (entries: ReadonlyArray<{ id: string; tag: string }>): string | undefined => {
      for (const entry of entries) {
        const done = viaCommand(current, 'update_pipeline', { lineId: entry.id, lineNumber: entry.tag }, ctx);
        if (typeof done === 'string') return done;
        current = done;
      }
      return undefined;
    };
    // a swap (or any rename onto a number another renamed line holds now) goes through unique temporary numbers: update_pipeline refuses a number in use
    const held = new Set(renames.map((entry) => entry.from));
    const chained = renames.some((entry) => held.has(entry.tag));
    if (chained) {
      const failed = apply(renames.map((entry, index) => ({ id: entry.id, tag: `__swap-${index}-${entry.id}` })));
      if (failed !== undefined) return failed;
    }
    const failed = apply(renames);
    return failed ?? current;
  },
};

const spaceTarget: TagTarget = {
  kind: 'space',
  objectClass: 'space',
  list: (doc) => spacesOf(getSpaces(doc)).map((space) => ({ id: space.id, tag: space.name })),
  find(doc, reference) {
    return findBy(this.list(doc), reference);
  },
  rename(doc, renames) {
    const slice = getSpaces(doc);
    const spaces = { ...slice.spaces };
    for (const entry of renames) {
      const space = own(spaces, entry.id);
      if (space === undefined) return `no space ${entry.id}`;
      spaces[entry.id] = { ...space, name: entry.tag };
    }
    return withSpaces(doc, { ...slice, spaces });
  },
};

const drawingTarget: TagTarget = {
  kind: 'drawing',
  objectClass: 'drawing',
  list: (doc) => drawingsOf(getDrawings(doc)).map((drawing) => ({ id: drawing.id, tag: drawing.name })),
  find(doc, reference) {
    return findBy(this.list(doc), reference);
  },
  rename(doc, renames) {
    const slice = getDrawings(doc);
    const drawings = { ...slice.drawings };
    for (const entry of renames) {
      const drawing = own(drawings, entry.id);
      if (drawing === undefined) return `no drawing ${entry.id}`;
      drawings[entry.id] = { ...drawing, name: entry.tag };
    }
    return withDrawings(doc, { ...slice, drawings });
  },
};

const supportTarget = (kind: 'support' | 'trapeze'): TagTarget => {
  const list = (doc: CadDocument): TaggedObject[] => {
    const slice = getSupports(doc);
    return kind === 'support'
      ? ownValues(slice.supports, slice.supportOrder).map((item) => ({ id: item.id, tag: item.mark }))
      : ownValues(slice.trapezes, slice.trapezeOrder).map((item) => ({ id: item.id, tag: item.mark }));
  };
  return {
    kind,
    objectClass: kind,
    list,
    find: (doc, reference) => findBy(list(doc), reference),
    rename(doc, renames) {
      const slice = getSupports(doc);
      const supports = { ...slice.supports };
      const trapezes = { ...slice.trapezes };
      for (const entry of renames) {
        const found = kind === 'support' ? own(supports, entry.id) : own(trapezes, entry.id);
        if (found === undefined) return `no ${kind} ${entry.id}`;
        if (kind === 'support') supports[entry.id] = { ...(found as (typeof supports)[string]), mark: entry.tag };
        else trapezes[entry.id] = { ...(found as (typeof trapezes)[string]), mark: entry.tag };
      }
      return withSupports(doc, { ...slice, supports, trapezes });
    },
  };
};

/** Registers the built-in targets (called from the plugin's `onInstall`). */
export function registerBuiltinTagTargets(): void {
  registerTagTarget(categoryTarget('equipment', 'equipment', ['equipment'], 'rename_equipment_tag', 'equipment'));
  registerTagTarget(categoryTarget('tray', 'tray', ['tray'], 'rename_element_tag', 'element'));
  registerTagTarget(categoryTarget('member', 'member', ['member'], 'rename_element_tag', 'element'));
  registerTagTarget(lineTarget);
  registerTagTarget(spaceTarget);
  registerTagTarget(drawingTarget);
  registerTagTarget(supportTarget('support'));
  registerTagTarget(supportTarget('trapeze'));
}
