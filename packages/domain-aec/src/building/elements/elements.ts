/** Rooms, and generic edits on any building element (delete, move, copy to levels). */

import type { CadDocument, Vec2, Vec3 } from '@core/model/types';
import { orphanSupports } from '../../industrial/piping/pipeCarrier';
import type { BuildingElement, BuildingModel, RoomElement, SlabEdge, SlabElement, FootingElement } from '@aec/building/types';
import { translatedSlabEdges } from './slabBoundaryDerive';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, z, vec2 } from '@core/commands/schema';
import { planAreaM2 } from '../../shared/planArea';
import {
  getBuilding,
  hostOf,
  nextElementId,
  nextMark,
  orderedElements,
  elementsOf,
  resolveLevel,
  withElement,
  followLevelHeight,
  withDependents,
  withoutElements,
  levelElementsOf,
} from '../model';
import { noop } from '@core/commands/noop';
import { duplicateSummary, findTwin, sameRing } from '../../shared/duplicates';
import { commitBuilding, regenerateBuilding } from '../evaluate/evaluateElements';
import { outlineOrNoop } from './structure';
import { openingFitIssues } from './walls';
import { nextMemberMark } from '../../industrial/common/memberSupport';
import { copyPipeSupports } from '../../industrial/piping/pipeSupportCopy';
import { reconcilePipeSupports, reconciliationNote } from '../../industrial/piping/pipeSupportAttach';
import { levelIdParam } from '../levelParams';
import { followAssemblyHosts } from '../assemblyHandlers';
import { fromMm } from '@core/model/units';
import { STAIR_HEADROOM_MM, stairSlabCrossings } from '../../industrial/clash/clashSlabs';
import { appendAll } from '@lib/appendAll';

/**
 * @affects creates the room outline + name/area tags on layer A-AREA
 * @failure missing name / invalid boundary / walls not a closed loop -> no-op
 */
export const addRoom = defineCommand({
  name: 'add_room',
  description:
    'Define a room (space) with a name and number from a plan boundary polygon, or from wallIds forming ' +
    'a closed loop (the room then follows the inner wall faces). Draws the outline and an area tag; ' +
    'rooms feed the room schedule and IFC spaces. Refused if a room with the same outline already exists on the level.',
  params: z.object({
    name: z.string().describe('Room name, e.g. "Kitchen".'),
    number: z.string().optional().describe('Room number. Default: level index × 100 + n (e.g. "101").'),
    boundary: z.array(z.array(z.number())).optional().describe('Closed plan polygon [[x, y], …].'),
    wallIds: z.array(z.string()).optional().describe('Alternative to boundary: ids of walls enclosing the room (closed loop).'),
    levelId: levelIdParam,
  }),
  run: (doc, { name, number, boundary, wallIds, levelId }): CommandResult => {
    if (name.trim() === '') return noop(doc, 'add_room failed: name is required.');
    const building = getBuilding(doc);
    const resolved = outlineOrNoop(doc, building, { boundary, wallIds }, (half) => -half, 'add_room');
    if ('summary' in resolved) return resolved;
    const { outline, wallLevelId } = resolved;
    const resolution = resolveLevel(doc, building, levelId ?? wallLevelId);
    if (!resolution.ok) return noop(doc, `add_room failed: ${resolution.reason}.`);
    const levelIndex = resolution.building.levelOrder.indexOf(resolution.level.id);
    const roomsOnLevel = levelElementsOf(resolution.building, 'room', resolution.level.id).length;
    const roomTwin = findTwin(resolution.building, 'room', resolution.level.id, (element) => sameRing(element.boundary, outline));
    if (roomTwin) return noop(doc, duplicateSummary('add_room', roomTwin, 'a room with this outline'));
    const room: RoomElement = {
      id: nextElementId(resolution.building, 'room'),
      category: 'room',
      mark: number?.trim() || String(levelIndex * 100 + roomsOnLevel + 1).padStart(3, '0'),
      entityIds: [],
      levelId: resolution.level.id,
      name: name.trim(),
      boundary: outline,
    };
    const squareMetres = planAreaM2(doc, outline);
    return commitBuilding(
      doc,
      withElement(resolution.building, room),
      [room.id],
      `Added room ${room.mark} "${room.name}" (${room.id}) on ${resolution.level.name}: ${squareMetres.toFixed(2)} m².`,
      { elementId: room.id, areaSquareMetres: squareMetres },
    );
  },
});

const ignoredNote = (ids: ReadonlyArray<string>): string =>
  ids.length > 0 ? ` Ignored unknown id(s): ${[...new Set(ids)].join(', ')}.` : '';

/**
 * @affects removes the elements' evaluated entities (walls take their doors/windows along)
 * @failure no known ids -> no-op
 */
export const deleteBuildingElement = defineCommand({
  name: 'delete_building_element',
  annotations: { destructive: true },
  description:
    'Delete building elements by element id; use this instead of delete_entities for anything in the building model, because it cascades to hosted and dependent elements and re-trims joins (delete_entities would leave orphan building data) (walls, doors, windows, slabs, columns, beams, stairs, rooms, grid axes). Deleting a wall ' +
    'also deletes its doors and windows; joined walls are re-trimmed. Deleting a steel member re-attaches the pipe supports bearing on ' +
    'it to the nearest steel in reach, or leaves them unattached (the summary says which).',
  params: z.object({ elementIds: z.array(z.string()).describe('Element ids, e.g. ["wall-2", "door-1"].') }),
  run: (doc, { elementIds }): CommandResult => {
    const building = getBuilding(doc);
    const known = elementIds.filter((id) => building.elements[id] !== undefined);
    if (known.length === 0) return noop(doc, 'delete_building_element: none of the given ids is a building element.');
    const ignored = elementIds.filter((id) => building.elements[id] === undefined);
    const doomed = withDependents(building, known);
    const removedEntityIds = [...doomed].flatMap((id) => building.elements[id]?.entityIds ?? []);
    const supports = reconcilePipeSupports(doc, withoutElements(building, doomed));
    return {
      document: regenerateBuilding(doc, supports.building),
      summary: `Deleted ${doomed.size} building element(s): ${[...doomed].join(', ')}.${ignoredNote(ignored)}${reconciliationNote(supports)}`,
      affected: [...doomed, ...removedEntityIds, ...[...supports.reattached, ...supports.detached].map((change) => change.id)],
    };
  },
});

function translated(element: BuildingElement, dx: number, dy: number): BuildingElement {
  const shift = (point: Vec2): Vec2 => [point[0] + dx, point[1] + dy];
  const shift3 = ([x, y, z]: Vec3): Vec3 => [x + dx, y + dy, z];
  switch (element.category) {
    case 'grid':
    case 'wall':
    case 'beam':
      return { ...element, start: shift(element.start), end: shift(element.end) };
    case 'curvedWall':
      return { ...element, start: shift(element.start), through: shift(element.through), end: shift(element.end) };
    case 'slab':
      return {
        ...element,
        boundary: element.boundary.map(shift),
        ...(element.openings ? { openings: element.openings.map((opening) => opening.map(shift)) } : {}),
      };
    case 'room':
      return { ...element, boundary: element.boundary.map(shift) };
    case 'column':
      return { ...element, location: shift(element.location) };
    case 'stair':
      return { ...element, start: shift(element.start) };
    case 'member':
      return { ...element, start: shift3(element.start), end: shift3(element.end) };
    case 'footing':
    case 'equipment':
      return { ...element, location: shift(element.location) };
    case 'panel':
      return { ...element, corners: element.corners.map(shift3) };
    case 'pipe':
    case 'tray':
      return { ...element, points: element.points.map(shift3) };
    case 'pipeSupport':
      return { ...element, position: shift3(element.position) };
    case 'grating':
      return { ...element, boundary: element.boundary.map(shift) };
    case 'railing':
      return { ...element, path: element.path.map(shift3) };
    case 'ladder':
      return { ...element, base: shift3(element.base) };
    case 'steelStair':
      return { ...element, start: shift3(element.start) };
    case 'radialStair':
      return {
        ...element,
        start: shift3(element.start),
        plates: element.plates.map((plate) => ({ ...plate, corners: plate.corners.map(shift) })),
        runs: element.runs.map((run) => ({ from: shift3(run.from), to: shift3(run.to) })),
      };
    case 'door':
    case 'window':
    case 'plate':
    case 'connection':
    case 'assembly':
      return element;
  }
}

/** The translated element with the references that only hold while their targets move too: a slab's edges, a combined footing's column group. */
function withMovedReferences(
  moved: BuildingElement,
  original: BuildingElement,
  movedIds: ReadonlySet<string>,
  delta: Vec2,
): BuildingElement {
  if (original.category === 'slab' && moved.category === 'slab') return withSlabEdges(moved, original, movedIds, delta);
  if (original.category !== 'footing' || moved.category !== 'footing' || original.combined === undefined) return moved;
  const { combined } = original;
  if (combined.columnIds.every((id) => movedIds.has(id)))
    return { ...moved, combined: { ...combined, feet: combined.feet.map((foot): Vec2 => [foot[0] + delta[0], foot[1] + delta[1]]) } };
  const free: FootingElement = { ...moved };
  delete free.combined;
  return free;
}

/** A translated slab with its edges kept (fixed lines moved) when every grid axis / member they reference moves too, else detached from them. */
function withSlabEdges(moved: SlabElement, original: SlabElement, movedIds: ReadonlySet<string>, delta: Vec2): SlabElement {
  const free: SlabElement = { ...moved };
  delete free.edges;
  const edges = translatedSlabEdges(original, movedIds, delta[0], delta[1]);
  return edges === undefined ? free : { ...free, edges };
}

/**
 * The copies of slabs and footings whose references name steel members of the source level: remapped to the member copies (`copiedIds`), or released (a slab keeps its outline,
 * a combined footing its pad) when a referenced member was not copied; grid and fixed-line edges stay.
 */
function remapCopiedReferences(
  building: BuildingModel,
  created: ReadonlyArray<string>,
  copiedIds: ReadonlyMap<string, string>,
): BuildingModel {
  let next = building;
  for (const id of created) {
    const element = next.elements[id];
    if (element?.category === 'slab' && element.edges?.some((edge) => edge.kind === 'member')) {
      const remapped: SlabEdge[] = [];
      for (const edge of element.edges) {
        const target = edge.kind === 'member' ? copiedIds.get(edge.memberId) : undefined;
        if (edge.kind !== 'member') remapped.push(edge);
        else if (target !== undefined) remapped.push({ ...edge, memberId: target });
      }
      const free: SlabElement = { ...element };
      if (remapped.length === element.edges.length) free.edges = remapped;
      else delete free.edges;
      next = withElement(next, free);
    }
    if (element?.category === 'footing' && element.combined !== undefined) {
      const columnIds = element.combined.columnIds.map((columnId) => copiedIds.get(columnId));
      const free: FootingElement = { ...element };
      if (columnIds.every((columnId) => columnId !== undefined)) free.combined = { ...element.combined, columnIds: columnIds as string[] };
      else delete free.combined;
      next = withElement(next, free);
    }
  }
  return next;
}

/** Why hosted elements cannot be moved without their host: a support names its pipe or plant run, the others a wall, a steel column or a rafter. */
function strayMessage(doc: CadDocument, building: BuildingModel, ids: ReadonlyArray<string>): string {
  const supports = ids.flatMap((id) => {
    const element = building.elements[id];
    return element?.category === 'pipeSupport' ? [element] : [];
  });
  const railings = ids.filter((id) => building.elements[id]?.category === 'railing');
  const others = ids.filter((id) => building.elements[id]?.category !== 'pipeSupport' && building.elements[id]?.category !== 'railing');
  const railingHint = railings
    .map((id) => {
      const element = building.elements[id];
      return `${id} follows its host ${element?.category === 'railing' ? (element.host?.hostId ?? 'slab or grating') : 'slab or grating'} (a slab or grating: move the host and the railing goes along)`;
    })
    .join('; ');
  const orphans = new Set(orphanSupports(doc, building).map((support) => support.id));
  const supportHint = supports
    .map((support) =>
      orphans.has(support.id)
        ? `${support.id} is orphaned (RTE_SUPPORT_ORPHAN): its pipe or run ${support.pipeId} no longer exists; delete it (delete_building_element) or route the run again and add_pipe_support`
        : building.elements[support.pipeId] === undefined
          ? `${support.id} rests on plant run ${support.pipeId} (a run is no building element: it moves with the equipment it connects to, or re-route it with edit_route; to put the support elsewhere delete it and add_pipe_support at the new point)`
          : `${support.id} rests on pipe ${support.pipeId} (move the pipe: its supports go along)`,
    )
    .join('; ');
  if (supports.length === 0 && others.length === 0) return `${railingHint}.`;
  if (supports.length === 0)
    return `${railings.length > 0 ? `${railingHint}; ` : ''}${others.join(', ')} follow their host (a wall, a steel column or a rafter) — slide openings with update_opening (offset) or move the host.`;
  return `${ids.join(', ')} follow their host: ${supportHint}${railings.length > 0 ? `; ${railingHint}` : ''}${others.length === 0 ? '.' : `; ${others.join(', ')}: a wall, a steel column or a rafter is the host (slide openings with update_opening, or move the host).`}`;
}

/**
 * @affects regenerates the moved elements (hosted openings move with their wall)
 * @failure no known ids / invalid delta -> no-op
 */
export const moveBuildingElement = defineCommand({
  name: 'move_building_element',
  description:
    'Move building elements in plan by delta [dx, dy]; use this instead of move_entities for building elements, because hosted elements and supports follow and joins are recomputed (move_entities would desync the building model). Doors/windows travel with their wall (to slide an opening along its wall use ' +
    'update_opening). Corner joins are recomputed. A moved pipe takes its pipe supports along and a moved steel member makes its ' +
    'supports re-check their reach: they re-attach to the steel at the new position or become unattached (the summary says which). A support alone is refused: it rests on its pipe or on its spec-driven run (the refusal names it; a run moves with the equipment it connects to or by edit_route).',
  params: z.object({ elementIds: z.array(z.string()).describe('Element ids to move.'), delta: vec2('Plan translation [dx, dy].') }),
  run: (doc, { elementIds, delta }): CommandResult => {
    const building = getBuilding(doc);
    const known = [...new Set(elementIds)].filter((id) => building.elements[id] !== undefined);
    if (known.length === 0) return noop(doc, 'move_building_element: none of the given ids is a building element.');
    if (delta[0] === 0 && delta[1] === 0) return noop(doc, 'move_building_element: delta is [0, 0]; nothing to move.');
    const generated = known.filter((id) => {
      const element = building.elements[id];
      return element?.category === 'assembly' || (element !== undefined && 'assemblyId' in element && element.assemblyId !== undefined);
    });
    if (generated.length > 0)
      return noop(
        doc,
        `move_building_element refused: ${generated.join(', ')} belong(s) to a generated assembly (platform or pipe rack, read-only); change it with update_access_platform / update_pipe_rack and the parts are regenerated.`,
      );
    const ignored = elementIds.filter((id) => building.elements[id] === undefined);
    const strayOpenings = known.filter((id) => {
      const element = building.elements[id];
      const host = element ? hostOf(element) : null;
      return host !== null && !known.includes(host);
    });
    if (strayOpenings.length > 0) return noop(doc, `move_building_element refused: ${strayMessage(doc, building, strayOpenings)}`);
    // Moving only one side of a moment connection would leave it floating.
    const detached = Object.values(building.elements).filter(
      (element) => element.category === 'connection' && known.includes(element.otherId) !== known.includes(element.rafterId),
    );
    if (detached.length > 0) {
      return noop(
        doc,
        `move_building_element refused: moment connection(s) ${detached.map((element) => element.id).join(', ')} join a moved member to a member that is not moved — move both members, or delete the connections first.`,
      );
    }
    let next = building;
    // Pipe supports carry their own position: they travel with their moved pipe.
    const travelling = [
      ...known,
      ...Object.values(building.elements).flatMap((element) =>
        (element.category === 'pipeSupport' && known.includes(element.pipeId) && !known.includes(element.id)) ||
        (element.category === 'railing' && element.host !== undefined && known.includes(element.host.hostId) && !known.includes(element.id))
          ? [element.id]
          : [],
      ),
    ];
    for (const id of travelling) {
      const element = building.elements[id] as BuildingElement;
      const moved = translated(element, delta[0], delta[1]);
      next = withElement(next, withMovedReferences(moved, element, new Set(known), delta));
    }
    const movedLevels = new Set(
      known.flatMap((id) => {
        const element = building.elements[id];
        return element && 'levelId' in element ? [element.levelId] : [];
      }),
    );
    const issues = openingFitIssues(next, movedLevels);
    if (issues.length > 0) return noop(doc, `move_building_element refused: ${issues[0]}.`);
    // A circular platform follows its vessel: it is re-derived in the same result (ids and marks kept).
    const followed = followAssemblyHosts(doc, next, new Set(known));
    if (!followed.ok) return noop(doc, `move_building_element refused: ${followed.message}.`);
    const supports = reconcilePipeSupports(doc, followed.building);
    const moved = withDependents(building, known);
    return commitBuilding(
      doc,
      supports.building,
      [...moved, ...followed.ids, ...[...supports.reattached, ...supports.detached].map((change) => change.id)],
      `Moved ${known.length} element(s) by [${delta[0]}, ${delta[1]}]: ${known.join(', ')}.${ignoredNote(ignored)}${reconciliationNote(supports)}`,
    );
  },
});

/**
 * Room number for a copy on the level at `levelIndex`: numeric numbers keep their last two digits under the level's hundred ("003" →
 * "103"); other marks get a level suffix ("Lobby" → "Lobby-L1"). A numeric suffix is appended until the number is unused.
 */
export function copiedRoomNumber(building: BuildingModel, mark: string, levelIndex: number): string {
  const used = new Set(
    Object.values(building.elements)
      .filter((element) => element.category === 'room')
      .map((element) => element.mark),
  );
  const base = /^\d+$/.test(mark) ? String(levelIndex * 100 + (Number(mark) % 100)).padStart(3, '0') : `${mark}-L${levelIndex}`;
  let candidate = base;
  for (let suffix = 2; used.has(candidate); suffix++) candidate = `${base}-${suffix}`;
  return candidate;
}

export const COPYABLE = [
  'wall',
  'curvedWall',
  'slab',
  'column',
  'beam',
  'stair',
  'room',
  'member',
  'footing',
  'panel',
  'equipment',
  'pipe',
  'tray',
] as const;

/**
 * @affects duplicates the source level's elements (and hosted openings) onto each target level
 * @failure unknown levels / nothing to copy -> no-op
 */
export const copyLevelElements = defineCommand({
  name: 'copy_level_elements',
  description:
    'Repeat a floor: copy every wall (with its doors/windows), slab, column, beam, stair and room of the source level onto each target ' +
    'level (typical floors of a multi-storey building; a copied stair is reported if the slab above has no well - use add_slab_opening). Optionally restrict to some categories. Copied pipes bring their pipe supports, ' +
    're-attached to the steel found at their new position (unattached when none is in reach).',
  params: z.object({
    sourceLevelId: z.string().describe('Level to copy from.'),
    targetLevelIds: z.array(z.string()).describe('Levels to copy to.'),
    categories: z
      .array(z.enum(COPYABLE))
      .optional()
      .describe(`Subset of categories to copy (${COPYABLE.join(', ')}). Default all.`),
  }),
  run: (doc, { sourceLevelId, targetLevelIds: requestedTargetIds, categories }): CommandResult => {
    const building = getBuilding(doc);
    const missing = [sourceLevelId, ...requestedTargetIds].filter((id) => !building.levels[id]);
    if (missing.length > 0 || requestedTargetIds.length === 0) {
      return noop(doc, `copy_level_elements failed: unknown or missing level(s) ${missing.join(', ') || '(no targets)'}.`);
    }
    const targetLevelIds = [...new Set(requestedTargetIds)].filter((id) => id !== sourceLevelId);
    if (targetLevelIds.length === 0) {
      return noop(doc, `copy_level_elements: every target level is the source level ${sourceLevelId}; nothing to copy.`);
    }
    // Hosted elements (doors, windows, base plates) are copied with their host only.
    const allowed = new Set<string>(categories !== undefined && categories.length > 0 ? categories : COPYABLE);
    const allElements = orderedElements(building);
    const onSource = allElements.filter(
      (element): element is Exclude<BuildingElement, { category: 'grid' | 'door' | 'window' }> =>
        'levelId' in element && element.levelId === sourceLevelId && allowed.has(element.category),
    );
    // A generated assembly is not copyable: its parts are derived from the assembly, which stays where it is.
    const isAssemblyPart = (element: BuildingElement): boolean => 'assemblyId' in element && element.assemblyId !== undefined;
    const sourceElements = onSource.filter((element) => !isAssemblyPart(element));
    const skippedParts = onSource.length - sourceElements.length;
    if (sourceElements.length === 0)
      return noop(
        doc,
        skippedParts > 0
          ? `copy_level_elements: level ${sourceLevelId} only has generated assembly parts (not copyable: add_access_platform / add_pipe_rack on the target level); nothing to copy.`
          : `copy_level_elements: level ${sourceLevelId} has nothing to copy.`,
      );
    const sourceHeight = building.levels[sourceLevelId]?.height ?? 0;
    let next = building;
    const created: string[] = [];
    for (const targetLevelId of targetLevelIds) {
      const levelIndex = next.levelOrder.indexOf(targetLevelId);
      const targetHeight = next.levels[targetLevelId]?.height ?? sourceHeight;
      const copiedIds = new Map<string, string>();
      for (const element of sourceElements) {
        const id = nextElementId(next, element.category);
        const mark =
          element.category === 'room'
            ? copiedRoomNumber(next, element.mark, levelIndex)
            : element.category === 'member'
              ? nextMemberMark(next, element.role)
              : nextMark(next, element.category);
        next = withElement(
          next,
          followLevelHeight({ ...element, id, mark, levelId: targetLevelId, entityIds: [] }, sourceHeight, targetHeight),
        );
        created.push(id);
        copiedIds.set(element.id, id);
        for (const hosted of allElements) {
          if (hostOf(hosted) !== element.id || (hosted.category !== 'plate' && hosted.category !== 'door' && hosted.category !== 'window'))
            continue;
          const copyId = nextElementId(next, hosted.category);
          const mark = nextMark(next, hosted.category);
          next = withElement(
            next,
            hosted.category === 'plate'
              ? { ...hosted, id: copyId, mark, memberId: id, levelId: targetLevelId, entityIds: [] }
              : { ...hosted, id: copyId, mark, hostId: id, entityIds: [] },
          );
          created.push(copyId);
        }
      }
      next = remapCopiedReferences(next, [...copiedIds.values()], copiedIds);
      // Moment connections follow when both connected members were copied.
      for (const connection of elementsOf(building, 'connection')) {
        const [rafterId, otherId] = [copiedIds.get(connection.rafterId), copiedIds.get(connection.otherId)];
        if (rafterId === undefined || otherId === undefined) continue;
        const copyId = nextElementId(next, 'connection');
        next = withElement(next, {
          ...connection,
          id: copyId,
          mark: nextMark(next, 'connection'),
          levelId: targetLevelId,
          rafterId,
          otherId,
          entityIds: [],
        });
        created.push(copyId);
      }
      const copiedSupports = copyPipeSupports(building, next, copiedIds, targetLevelId);
      next = copiedSupports.building;
      appendAll(created, copiedSupports.ids);
    }
    const issues = openingFitIssues(next, new Set(targetLevelIds));
    if (issues.length > 0) return noop(doc, `copy_level_elements refused: ${issues[0]}.`);
    const supports = reconcilePipeSupports(
      doc,
      next,
      created.filter((id) => next.elements[id]?.category === 'pipeSupport'),
    );
    const unwelled = created.flatMap((id) => {
      const stair = supports.building.elements[id];
      return stair?.category === 'stair' &&
        stairSlabCrossings(supports.building, stair, fromMm(doc, STAIR_HEADROOM_MM), fromMm(doc, 5)).length > 0
        ? [stair.mark]
        : [];
    });
    const wellNote =
      unwelled.length > 0
        ? ` WARNING: stair(s) ${unwelled.join(', ')} run into the slab above, which has no well; cut one with add_slab_opening { stairId }.`
        : '';
    return commitBuilding(
      doc,
      supports.building,
      created,
      `Copied ${sourceElements.length} element(s) from ${sourceLevelId} to ${targetLevelIds.join(', ')}: ${created.length} new element(s).${skippedParts > 0 ? ` Skipped ${skippedParts} generated assembly part(s): a platform or pipe rack is not copyable, add_access_platform / add_pipe_rack on the target level.` : ''}${reconciliationNote(supports)}${wellNote}`,
      { elementIds: created },
    );
  },
});
