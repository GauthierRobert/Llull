/** Shared helpers for the building (AEC/BIM) commands. */

import type { CadDocument, Vec2 } from '@core/model/types';
import type { BimCategory, BuildingElement, BuildingLevel, BuildingModel } from '@aec/building/types';
import { createEmptyBuilding } from '@aec/building/types';
import { fromMm } from '@core/model/units';
import { nextId } from '@lib/id';
import { jcsJson } from '@lib/jcs';
import { sha256Hex } from '@lib/sha256';
import { isFiniteNumber } from '@lib/isFiniteNumber';

export function getBuilding(doc: Pick<CadDocument, 'building'>): BuildingModel {
  return doc.building ?? createEmptyBuilding();
}

/** Elements in `elementOrder` (ids without an element are skipped). */
export function orderedElements(building: BuildingModel): BuildingElement[] {
  const found: BuildingElement[] = [];
  for (const id of building.elementOrder) {
    const element = building.elements[id];
    if (element !== undefined) found.push(element);
  }
  return found;
}

/** Elements of one category, in `elementOrder`. */
export function elementsOf<C extends BimCategory>(building: BuildingModel, category: C): Array<Extract<BuildingElement, { category: C }>> {
  const found: Array<Extract<BuildingElement, { category: C }>> = [];
  for (const id of building.elementOrder) {
    const element = building.elements[id];
    if (element?.category === category) found.push(element as Extract<BuildingElement, { category: C }>);
  }
  return found;
}

/** Elements of one category placed on `levelId`, in `elementOrder`. */
export function levelElementsOf<C extends BimCategory>(
  building: BuildingModel,
  category: C,
  levelId: string,
): Array<Extract<BuildingElement, { category: C }>> {
  return elementsOf(building, category).filter((element) => 'levelId' in element && element.levelId === levelId);
}

/** Elements placed on `levelId` (grids, doors and windows carry no level of their own). */
export function elementsOnLevel(building: BuildingModel, levelId: string): BuildingElement[] {
  return Object.values(building.elements).filter((element) => 'levelId' in element && element.levelId === levelId);
}

/** Lenient plan point: first two components finite; a third (z) is tolerated and dropped by `toVec2`. Stricter than none, looser than `@lib/vec2` isVec2 (exactly 2). */
export function isVec2(value: unknown): value is Vec2 {
  return Array.isArray(value) && value.length >= 2 && isFiniteNumber(value[0]) && isFiniteNumber(value[1]);
}

export function toVec2(value: Vec2): Vec2 {
  return [value[0], value[1]];
}

export function isVec2List(value: unknown, minimumLength: number): value is Vec2[] {
  return Array.isArray(value) && value.length >= minimumLength && value.every(isVec2);
}

// prettier-ignore
const MARK_PREFIX: Readonly<Record<Exclude<BimCategory, 'grid' | 'room'>, string>> = {
  wall: 'W', door: 'D', window: 'WN', slab: 'SL', column: 'C', beam: 'B', stair: 'ST', member: 'M', footing: 'F', panel: 'CL',
  equipment: 'EQ', pipe: 'PL', tray: 'CT', plate: 'BP', curvedWall: 'W', connection: 'MC', pipeSupport: 'PS', grating: 'GR', railing: 'RL', ladder: 'LD', steelStair: 'SS', radialStair: 'RS', assembly: 'AS',
};

/** Largest integer N among keys "<prefix>N" (0 when none). */
function highestIndex(keys: ReadonlyArray<string>, prefix: string): number {
  let highest = 0;
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const index = Number(key.slice(prefix.length));
    if (Number.isInteger(index) && index > highest) highest = index;
  }
  return highest;
}

/** The mark "<prefix>N" following the highest N among `marks`. */
export function markAfter(prefix: string, marks: ReadonlyArray<string>): string {
  return `${prefix}${highestIndex(marks, prefix) + 1}`;
}

function issued(building: BuildingModel, prefix: string, keys: ReadonlyArray<string>): number {
  return Math.max(highestIndex(keys, `${prefix}-`), building.counters?.[prefix] ?? 0);
}

/** A uid as minted inside a step, before the creating command's result sealed it with a content hash. */
const PENDING_UID = /^building-[^-]+\.\d+$/;

/**
 * Mints the uid of a new building: the step-scoped id (`building-<step>.<k>`), sealed by the building document extension's `reconcile`.
 * @failure no step-scoped id source active (called outside `execute`) -> throws: a time-based uid would break replay
 */
function mintUid(): string {
  const uid = nextId('building');
  if (!PENDING_UID.test(uid)) throw new Error('building uid needs a step-scoped id source: create the building inside execute');
  return uid;
}

/**
 * The pending uid of `building` sealed with a short sha256 of that id, the levels and elements the creating command produced and the project
 * info, so two different projects never share a uid (IFC GlobalIds must be globally unique); `building` itself when its uid is not pending.
 * @invariant computed once, at creation: later edits never change it; a replay re-mints it identically; inserting or deleting an earlier
 *   step renumbers it (the IFC GlobalIds change then); identical plans give identical uids
 */
export function sealedBuilding(building: BuildingModel): BuildingModel {
  const uid = building.uid;
  if (uid === undefined || !PENDING_UID.test(uid)) return building;
  const content = jcsJson({ levels: building.levels, elements: building.elements, project: building.project });
  return { ...building, uid: `${uid}-${sha256Hex(`${uid}|${content}`).slice(0, 16)}` };
}

/** Records that id "<prefix>-<n>" was issued (and gives a new building its pending uid, see `mintUid`). */
function withCounter(source: BuildingModel, id: string): BuildingModel {
  const building = source.uid === undefined ? { ...source, uid: mintUid() } : source;
  const match = /^(.*)-(\d+)$/.exec(id);
  if (!match) return building;
  const [, prefix = '', number = '0'] = match;
  const value = Number(number);
  if ((building.counters?.[prefix] ?? 0) >= value) return building;
  return { ...building, counters: { ...building.counters, [prefix]: value } };
}

/** Readable element id never issued before in this building, e.g. "wall-3". */
export function nextElementId(building: BuildingModel, category: BimCategory): string {
  return `${category}-${issued(building, category, Object.keys(building.elements)) + 1}`;
}

/** Next schedule mark for a category, e.g. "W3", "D2". */
export function nextMark(building: BuildingModel, category: Exclude<BimCategory, 'grid' | 'room'>): string {
  const prefix = MARK_PREFIX[category];
  // Categories sharing a prefix (straight and curved walls) share one numbering.
  const marks = Object.values(building.elements)
    .filter((element) => element.category !== 'grid' && element.category !== 'room' && MARK_PREFIX[element.category] === prefix)
    .map((element) => element.mark);
  return markAfter(prefix, marks);
}

export function nextLevelId(building: BuildingModel): string {
  return `level-${issued(building, 'level', Object.keys(building.levels)) + 1}`;
}

/** Returns a building with `level` inserted (or replaced), level order and counters updated. */
export function withLevel(building: BuildingModel, level: BuildingLevel): BuildingModel {
  const levels = { ...building.levels, [level.id]: level };
  return withCounter({ ...building, levels, levelOrder: sortLevelOrder(levels) }, level.id);
}

export function sortLevelOrder(levels: Record<string, BuildingLevel>): string[] {
  return Object.values(levels)
    .sort((a, b) => a.elevation - b.elevation)
    .map((level) => level.id);
}

type LevelResolution =
  | { readonly ok: true; readonly building: BuildingModel; readonly level: BuildingLevel }
  | { readonly ok: false; readonly reason: string };

/**
 * Resolves the target level: explicit id → active level → lowest level → a new "Level 0" (elevation 0, height 3 m) created on the fly.
 * @failure unknown explicit levelId -> ok:false
 */
export function resolveLevel(doc: CadDocument, building: BuildingModel, levelId: string | undefined): LevelResolution {
  if (levelId !== undefined) {
    const level = building.levels[levelId];
    if (!level) {
      const known = building.levelOrder.join(', ') || 'none';
      return { ok: false, reason: `unknown level '${levelId}' (levels: ${known})` };
    }
    return { ok: true, building, level };
  }
  const fallback =
    (building.activeLevelId !== null ? building.levels[building.activeLevelId] : undefined) ??
    building.levels[building.levelOrder[0] ?? ''];
  if (fallback) return { ok: true, building, level: fallback };
  const level: BuildingLevel = { id: nextLevelId(building), name: 'Level 0', elevation: 0, height: fromMm(doc, 3000) };
  return { ok: true, level, building: { ...withLevel(building, level), activeLevelId: level.id } };
}

/** Level a read-only check or export runs on: `requested`, else the active / first level; undefined when it does not exist. */
export const existingLevelId = (building: BuildingModel, requested: string | undefined): string | undefined => {
  if (requested !== undefined) return building.levels[requested] ? requested : undefined;
  return [building.activeLevelId, building.levelOrder[0]].find(
    (candidate): candidate is string => candidate != null && building.levels[candidate] !== undefined,
  );
};

/** Returns a building with `element` inserted (or replaced) by id. */
export function withElement(building: BuildingModel, element: BuildingElement): BuildingModel {
  const exists = building.elements[element.id] !== undefined;
  return withCounter(
    {
      ...building,
      elements: { ...building.elements, [element.id]: element },
      elementOrder: exists ? building.elementOrder : [...building.elementOrder, element.id],
    },
    element.id,
  );
}

/** Appends one element per item (no regeneration); `build` gets the new id and mark, undefined skips the item. */
export function appendElements<Item>(
  building: BuildingModel,
  items: ReadonlyArray<Item>,
  category: Exclude<BimCategory, 'grid' | 'room'>,
  build: (item: Item, id: string, mark: string) => BuildingElement | undefined,
): { building: BuildingModel; ids: string[] } {
  let next = building;
  const ids: string[] = [];
  for (const item of items) {
    const element = build(item, nextElementId(next, category), nextMark(next, category));
    if (!element) continue;
    next = withElement(next, element);
    ids.push(element.id);
  }
  return { building: next, ids };
}

/** Returns a building with every element whose id is in `ids` removed. */
export function withoutElements(building: BuildingModel, ids: ReadonlySet<string>): BuildingModel {
  const elements = { ...building.elements };
  for (const id of ids) delete elements[id];
  return { ...building, elements, elementOrder: building.elementOrder.filter((id) => !ids.has(id)) };
}

/** ASCII file-name slug ("Rez-de-chaussée" → "Rez-de-chaussee"). */
export function fileSlug(text: string, fallback: string): string {
  const slug = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug === '' ? fallback : slug;
}

/**
 * `CommandResult.affected` for building commands: the element ids first (so history replay, recipes and build_project `$alias` re-link
 * hosts and references), then their entity ids.
 */
export function elementAffected(document: CadDocument, elementIds: ReadonlyArray<string>): string[] {
  return [...elementIds, ...elementIds.flatMap((id) => document.building?.elements[id]?.entityIds ?? [])];
}

/**
 * Re-targets heights that follow the level height (walls / columns at full storey height, stairs climbing the whole storey) from
 * `oldHeight` to `newHeight`; other elements are returned as is.
 */
export function followLevelHeight(element: BuildingElement, oldHeight: number, newHeight: number): BuildingElement {
  const same = (value: number): boolean => Math.abs(value - oldHeight) <= oldHeight * 1e-9;
  if (oldHeight === newHeight) return element;
  if ((element.category === 'wall' || element.category === 'curvedWall' || element.category === 'column') && same(element.height)) {
    return { ...element, height: newHeight };
  }
  if (element.category === 'stair' && same(element.riserCount * element.riserHeight))
    return { ...element, riserHeight: newHeight / element.riserCount };
  return element;
}

/**
 * Host of a hosted element: a door / window's wall, a base plate's column, a moment connection's rafter, a pipe support's pipe, a railing's slab or grating, a generated platform part's assembly, a circular platform's vessel (else null).
 * The element follows its host.
 */
export function hostOf(element: BuildingElement): string | null {
  if (
    (element.category === 'member' || element.category === 'grating' || element.category === 'railing') &&
    element.assemblyId !== undefined
  )
    return element.assemblyId;
  if (element.category === 'assembly') return element.hostId ?? null;
  if (element.category === 'door' || element.category === 'window') return element.hostId;
  if (element.category === 'connection') return element.rafterId;
  if (element.category === 'pipeSupport') return element.pipeId;
  if (element.category === 'railing') return element.host?.hostId ?? null;
  return element.category === 'plate' ? element.memberId : null;
}

/** Every element an element cannot exist without (deleted along with any of them). */
function dependenciesOf(element: BuildingElement): string[] {
  if (element.category === 'connection') return [element.rafterId, element.otherId];
  const host = hostOf(element);
  return host === null ? [] : [host];
}

/** `ids` plus the elements that depend on any of them (wall openings, column base plates, …). */
export function withDependents(building: BuildingModel, ids: Iterable<string>): Set<string> {
  const result = new Set(ids);
  let grown = true;
  while (grown) {
    grown = false;
    for (const element of Object.values(building.elements)) {
      if (!result.has(element.id) && dependenciesOf(element).some((id) => result.has(id))) {
        result.add(element.id);
        grown = true;
      }
    }
  }
  return result;
}
