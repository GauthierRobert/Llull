/** The footings add_footing creates: single pads (at locations / under column feet) or one combined pad under a column group, with plinth and grout (S3P-STR-17). */

import type { CadDocument, Vec2 } from '@core/model/types';
import type { BuildingModel, FootingElement } from '@aec/building/types';
import { fromMm } from '@core/model/units';
import { execute } from '@core/commands/registry';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { appendElements, nextElementId, nextMark, toVec2, withElement } from '../../building/model';
import { columnFeet, withoutFootings } from './footingPanelSupport';
import { columnsAt, defaultPlinthSize, groupPlan } from './footingGroup';

export interface FootingRequest {
  readonly location?: Vec2 | undefined;
  readonly underColumns?: boolean | undefined;
  readonly columnIds?: ReadonlyArray<string> | undefined;
  readonly edge?: number | undefined;
  readonly width?: number | undefined;
  readonly length?: number | undefined;
  readonly thickness?: number | undefined;
  readonly topOffset?: number | undefined;
  readonly material?: string | undefined;
  readonly grout?: number | undefined;
  readonly plinthHeight?: number | undefined;
  readonly plinthWidth?: number | undefined;
  readonly plinthLength?: number | undefined;
}

const isSet = (value: number | undefined): value is number => value !== undefined && value > 0;

/** The part of a pad request that sizes it and its plinth / grout, resolved against the document units. */
function sizeOf(
  doc: CadDocument,
  request: FootingRequest,
): { width: number; length: number; thickness: number; topOffset: number; material: string } {
  const width = request.width ?? fromMm(doc, 1500);
  return {
    width,
    length: request.length ?? width,
    thickness: request.thickness ?? fromMm(doc, 600),
    topOffset: request.topOffset ?? -fromMm(doc, 300),
    material: request.material?.trim() || 'concrete',
  };
}

function withPlinth(
  doc: CadDocument,
  footing: FootingElement,
  request: FootingRequest,
  columns: Parameters<typeof defaultPlinthSize>[0],
): FootingElement {
  const wantsPlinth = isSet(request.plinthHeight) || isSet(request.grout);
  if (!wantsPlinth) return footing;
  const fallback = defaultPlinthSize(columns, fromMm(doc, 100), fromMm(doc, 1));
  return {
    ...footing,
    plinth: {
      width: request.plinthWidth ?? fallback.width,
      length: request.plinthLength ?? fallback.length,
      height: isSet(request.plinthHeight) ? request.plinthHeight : 0,
    },
    ...(request.grout !== undefined && request.grout > 0 ? { grout: request.grout } : {}),
  };
}

/** Does the plan of an existing footing on the level contain `point` (within `tolerance`)? */
const footingCovers = (footing: FootingElement, point: Vec2, tolerance: number): boolean =>
  Math.abs(point[0] - footing.location[0]) <= footing.width / 2 + tolerance &&
  Math.abs(point[1] - footing.location[1]) <= footing.length / 2 + tolerance;

export type BuiltFootings =
  | {
      readonly ok: true;
      readonly building: BuildingModel;
      readonly ids: string[];
      readonly levelId: string;
      readonly columnIds: ReadonlyArray<ReadonlyArray<string>>;
    }
  | { readonly ok: false; readonly reason: string };

/** The combined pad under `request.columnIds`. */
function combinedFooting(
  doc: CadDocument,
  building: BuildingModel,
  levelId: string,
  request: FootingRequest,
  tolerance: number,
): BuiltFootings {
  const columnIds = [...new Set(request.columnIds)];
  const edge = request.edge ?? fromMm(doc, 300);
  const plan = groupPlan(building, columnIds, edge, fromMm(doc, 1));
  const missing = columnIds.filter((id) => !plan?.columns.some((column) => column.id === id));
  if (plan === null || missing.length > 0)
    return { ok: false, reason: `columnIds must name steel or concrete columns: not a column: ${missing.join(', ')}` };
  const levels = new Set(columnIds.map((id) => (building.elements[id] as { levelId: string }).levelId));
  if (levels.size > 1 || !levels.has(levelId)) return { ok: false, reason: 'the columns are not all on the level of the footing' };
  const occupied = Object.values(building.elements).flatMap((element) =>
    element.category === 'footing' && element.levelId === levelId
      ? plan.columns
          .filter((column) => footingCovers(element, column.foot, tolerance))
          .map((column) => `${column.id} stands on ${element.id}`)
      : [],
  );
  if (occupied.length > 0) return { ok: false, reason: `a column already has a footing (${occupied.join('; ')})` };
  const size = sizeOf(doc, request);
  const footing: FootingElement = {
    id: nextElementId(building, 'footing'),
    category: 'footing',
    mark: nextMark(building, 'footing'),
    entityIds: [],
    levelId,
    location: plan.location,
    width: plan.width,
    length: plan.length,
    thickness: size.thickness,
    topOffset: size.topOffset,
    material: size.material,
    combined: { columnIds: plan.columns.map((column) => column.id), edge, feet: plan.columns.map((column) => column.foot) },
  };
  return {
    ok: true,
    building: withElement(building, withPlinth(doc, footing, request, plan.columns)),
    ids: [footing.id],
    levelId,
    columnIds: [footing.combined?.columnIds ?? []],
  };
}

/** The footings of an `add_footing` request on `levelId`, or why none can be built. */
export function buildFootings(doc: CadDocument, building: BuildingModel, levelId: string, request: FootingRequest): BuiltFootings {
  const tolerance = fromMm(doc, 10);
  if (request.columnIds !== undefined) return combinedFooting(doc, building, levelId, request, tolerance);
  const feet = request.underColumns === true ? columnFeet(building, levelId, tolerance, fromMm(doc, 1)) : [];
  const requested = request.underColumns === true ? feet : request.location ? [request.location] : [];
  const locations = withoutFootings(building, levelId, requested, tolerance);
  if (locations.length === 0) {
    return {
      ok: false,
      reason:
        request.underColumns !== true
          ? request.location
            ? `level ${levelId} already has a footing at [${request.location.join(', ')}] (within 10 mm)`
            : 'give location [x, y], underColumns or columnIds'
          : feet.length === 0
            ? 'the level has no columns'
            : 'every column already has a footing',
    };
  }
  const size = sizeOf(doc, request);
  const carried = new Map<string, string[]>();
  const added = appendElements(building, locations, 'footing', (location, id, mark): FootingElement => {
    const columns = columnsAt(building, levelId, toVec2(location), tolerance, fromMm(doc, 1));
    carried.set(
      id,
      columns.map((column) => column.id),
    );
    return withPlinth(
      doc,
      { id, category: 'footing', mark, entityIds: [], levelId, location: toVec2(location), ...size },
      request,
      columns,
    );
  });
  return { ok: true, building: added.building, ids: added.ids, levelId, columnIds: added.ids.map((id) => carried.get(id) ?? []) };
}

/** The summary tail naming what the pads carry and their plinth / grout. */
export function footingNote(request: FootingRequest, columnIds: ReadonlyArray<ReadonlyArray<string>>): string {
  const carried = [...new Set(columnIds.flat())];
  const parts = [
    request.columnIds === undefined ? '' : `combined, carrying ${carried.join(', ')}`,
    isSet(request.plinthHeight) ? `plinth ${request.plinthHeight} high` : '',
    isSet(request.grout) ? `grout ${request.grout}` : '',
  ].filter((part) => part !== '');
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`;
}

/** `committed` followed by add_base_plates under the steel columns the new footings carry (an unplated-columns refusal is reported in the summary, the footings stay). */
export function withBasePlates(
  committed: CommandResult,
  built: Extract<BuiltFootings, { ok: true }>,
  ctx: ExecutionContext | undefined,
): CommandResult {
  const building = committed.document.building;
  const memberIds = [...new Set(built.columnIds.flat())].filter((id) => building?.elements[id]?.category === 'member');
  if (memberIds.length === 0) return { ...committed, summary: `${committed.summary} No steel column on the footing: no base plate added.` };
  const plated = execute(committed.document, 'add_base_plates', { memberIds, levelId: built.levelId }, ctx);
  if (plated.rejected === true || plated.affected.length === 0)
    return { ...committed, summary: `${committed.summary} Base plates not added: ${plated.summary}` };
  return {
    ...committed,
    document: plated.document,
    summary: `${committed.summary} ${plated.summary}`,
    affected: [...committed.affected, ...plated.affected],
  };
}
