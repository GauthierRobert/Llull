/**
 * Draws a read drawing (TR-S3P-15): views laid out on the sheet at one standard scale (details at their own), bodies by the rule graphics, labels, elevations, grids and
 * dimensions of the view style, revision clouds of the record, key plan, report tables, frame and title block. Pure and byte-deterministic.
 */

import type { CadDocument } from '@core/model/types';
import { PAPER_MM } from '@core/model/sheet';
import type { Vec2 } from '@core/model/vectors';
import { appendAll } from '@lib/appendAll';
import { maxOf } from '@lib/arrayExtrema';
import { own } from '../shared/own';
import { getSpaces } from '../spaces/model';
import type { Extent } from '../spaces/volume';
import { dimensionPrimitives, gridPrimitives, memberTexts, paperPoint, type DrawLabel, type ViewFrame } from './annotate';
import type { Graphic, ViewSpec } from './model';
import type { DrawPrimitive, Stroke } from './primitives';
import { cutPart, fitScale, projectionOf, rectOf, type Projection, type Rect } from './project';
import type { DrawingRead, Member } from './read';
import { areaOf, cloudPrimitive, frameAndTitle, keyPlanPrimitives, label, line, rect, tablePrimitives, type Area } from './sheet';

export interface ViewSummary {
  readonly view: string;
  readonly scale: number;
  readonly drawnObjects: number;
}

export interface Rendered {
  readonly width: number;
  readonly height: number;
  readonly primitives: readonly DrawPrimitive[];
  readonly labels: readonly DrawLabel[];
  readonly views: readonly ViewSummary[];
  /** Denominator of the common scale of the plan / section / elevation views. */
  readonly scale: number;
  readonly fits: boolean;
  readonly title: string;
}

const CAPTION = 7;
const PANEL = 105;

const viewName = (spec: ViewSpec): string =>
  spec.view === 'plan' || spec.view === 'detail' ? spec.view : `${spec.view} ${spec.direction ?? 'south'}`;

/** World rect of a view and the cut of a section. */
function viewRect(read: DrawingRead, spec: ViewSpec, projection: Projection): Rect {
  if (spec.view === 'detail' && spec.window !== undefined)
    return { u0: spec.window.min[0], u1: spec.window.max[0], v0: spec.window.min[1], v1: spec.window.max[1] };
  return rectOf(projection, read.window);
}

/** The parts of `member` seen in the view: window-clipped, cut for a section, inside the detail window. */
function viewParts(read: DrawingRead, spec: ViewSpec, projection: Projection, member: Member): Extent[] {
  let parts: Extent[] = [...member.parts];
  if (spec.view === 'section') {
    const axis = projection.depthAxis;
    const cutAt = spec.cutAt ?? (read.window.min[axis] + read.window.max[axis]) / 2;
    parts = parts.flatMap((part) => cutPart(projection, part, cutAt) ?? []);
  }
  if (spec.view === 'detail' && spec.window !== undefined) {
    const { min, max } = spec.window;
    parts = parts.flatMap((part): Extent[] => {
      const clipped: Extent = {
        min: [Math.max(part.min[0], min[0]), Math.max(part.min[1], min[1]), part.min[2]],
        max: [Math.min(part.max[0], max[0]), Math.min(part.max[1], max[1]), part.max[2]],
      };
      return clipped.max[0] >= clipped.min[0] && clipped.max[1] >= clipped.min[1] ? [clipped] : [];
    });
  }
  return parts;
}

function strokeOf(graphic: Graphic): Stroke {
  return graphic.hidden === true ? 'hidden' : 'visible';
}

function layerOf(kind: string, graphic: Graphic): string {
  const base = `DRW-${kind.toUpperCase()}`;
  return graphic.hidden === true ? `${base}-HIDDEN` : base;
}

/** Whether the object is drawn as a centreline: single, or a pipe of DN below the double-line threshold. */
function isSingle(member: Member, graphic: Graphic): boolean {
  if (graphic.single === true) return true;
  const dn = member.properties['dn'];
  return graphic.doubleLineFromDn !== undefined && typeof dn === 'number' && dn < graphic.doubleLineFromDn;
}

/** Centreline of a part along its longest axis (or an end-on circle). */
function centreline(
  frame: ViewFrame,
  part: Extent,
  layer: string,
  stroke: Stroke,
  colour: Graphic['colour'],
  extend: number,
): DrawPrimitive[] {
  const sizes = [0, 1, 2].map((axis) => part.max[axis]! - part.min[axis]!);
  const longest = sizes.indexOf(maxOf(sizes));
  const r = rectOf(frame.projection, part);
  const [cu, cv] = [(r.u0 + r.u1) / 2, (r.v0 + r.v1) / 2];
  const shade = colour ?? 'black';
  if (longest === frame.projection.depthAxis) {
    const centre = paperPoint(frame, cu, cv);
    const radius = Math.max(0.5, Math.max(r.u1 - r.u0, r.v1 - r.v0) / frame.scale / 2);
    return [{ t: 'circle', layer, stroke, colour: shade, c: centre, r: radius }];
  }
  const alongU = longest === frame.projection.uAxis;
  const [a, b] = alongU
    ? [paperPoint(frame, r.u0, cv), paperPoint(frame, r.u1, cv)]
    : [paperPoint(frame, cu, r.v0), paperPoint(frame, cu, r.v1)];
  const dir: Vec2 = alongU ? [1, 0] : [0, 1];
  return [line(layer, stroke, [a[0] - dir[0] * extend, a[1] - dir[1] * extend], [b[0] + dir[0] * extend, b[1] + dir[1] * extend], shade)];
}

function bodyPrimitives(frame: ViewFrame, member: Member, parts: readonly Extent[]): DrawPrimitive[] {
  const graphic = member.rules[0]?.graphic ?? {};
  const stroke = strokeOf(graphic);
  const layer = layerOf(member.object.kind, graphic);
  const colour = graphic.colour ?? 'black';
  const single = isSingle(member, graphic);
  const out: DrawPrimitive[] = [];
  for (const part of parts) {
    if (single) appendAll(out, centreline(frame, part, layer, stroke, colour, 0));
    else {
      const r = rectOf(frame.projection, part);
      const [a, b] = [paperPoint(frame, r.u0, r.v0), paperPoint(frame, r.u1, r.v1)];
      out.push({ t: 'poly', layer, stroke, colour, closed: true, points: [a, [b[0], a[1]], b, [a[0], b[1]]] });
    }
    if (graphic.centreLine === true)
      appendAll(out, centreline(frame, part, `DRW-${member.object.kind.toUpperCase()}-CENTRE`, 'centre', colour, 1.5));
  }
  return out;
}

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), high);

function cloudsIn(read: DrawingRead, frame: ViewFrame): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  for (const cloud of read.record.clouds) {
    const r = rectOf(frame.projection, cloud);
    if (r.u1 < frame.rect.u0 || r.u0 > frame.rect.u1 || r.v1 < frame.rect.v0 || r.v0 > frame.rect.v1) continue;
    const [a, b] = [
      paperPoint(frame, clamp(r.u0, frame.rect.u0, frame.rect.u1), clamp(r.v0, frame.rect.v0, frame.rect.v1)),
      paperPoint(frame, clamp(r.u1, frame.rect.u0, frame.rect.u1), clamp(r.v1, frame.rect.v0, frame.rect.v1)),
    ];
    out.push(cloudPrimitive({ x0: a[0], y0: a[1], x1: b[0], y1: b[1] }));
  }
  return out;
}

interface Cell extends Area {
  readonly spec: ViewSpec;
}

function layoutCells(views: readonly ViewSpec[], area: Area): Cell[] {
  const columns = views.length === 1 ? 1 : 2;
  const rows = Math.ceil(views.length / columns);
  const [w, h] = [(area.x1 - area.x0) / columns, (area.y1 - area.y0) / rows];
  return views.map((spec, index) => {
    const [column, row] = [index % columns, Math.floor(index / columns)];
    return { spec, x0: area.x0 + column * w, x1: area.x0 + (column + 1) * w, y1: area.y1 - row * h, y0: area.y1 - (row + 1) * h };
  });
}

/** Panel (key plan, tables) on the right of the drawing area, when there is one to draw. */
function panelPrimitives(read: DrawingRead, area: Area): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  let top = area.y1;
  const x = area.x1 + 5;
  if (read.keyPlan.length > 0) {
    const current = read.record.source.kind === 'volume' ? read.record.source.spaceId : undefined;
    appendAll(out, keyPlanPrimitives(read.keyPlan, current, { x0: x, y0: top - 70, x1: x + PANEL - 10, y1: top - 8 }));
    top -= 80;
  }
  if (read.record.reports.includes('bom')) {
    const table = tablePrimitives('BILL OF MATERIALS', ['KIND', 'DESCRIPTION', 'QTY', 'TAGS'], read.bom, x, top);
    appendAll(out, table.out);
    top -= table.used;
  }
  if (read.record.reports.includes('nozzle_schedule'))
    appendAll(out, tablePrimitives('NOZZLE SCHEDULE', ['TAG', 'NOZZLE', 'DN', 'RATING', 'FACING'], read.nozzles, x, top).out);
  return out;
}

export function renderDrawing(doc: CadDocument, read: DrawingRead): Rendered {
  const { record } = read;
  const [width, height] = PAPER_MM[record.paper];
  const framed = record.border === 'frame';
  const full = areaOf(width, height, framed);
  const hasPanel = read.keyPlan.length > 0 || record.reports.length > 0;
  const area: Area = hasPanel ? { ...full, x1: full.x1 - PANEL } : full;
  const cells = layoutCells(record.views, area);
  const inner = (cell: Cell): { width: number; height: number } => ({
    width: cell.x1 - cell.x0 - 8,
    height: cell.y1 - cell.y0 - CAPTION - 8,
  });
  const rects = cells.map((cell) => viewRect(read, cell.spec, projectionOf(cell.spec)));
  const needsCommon = cells.filter((cell) => cell.spec.view !== 'detail');
  const common =
    record.scale ??
    maxOf([
      1,
      ...needsCommon.map((cell) => {
        const r = rects[cells.indexOf(cell)] as Rect;
        return fitScale(r.u1 - r.u0, r.v1 - r.v0, inner(cell));
      }),
    ]);
  const primitives: DrawPrimitive[] = [];
  const labels: DrawLabel[] = [];
  const summaries: ViewSummary[] = [];
  let fits = true;
  cells.forEach((cell, index) => {
    const spec = cell.spec;
    const projection = projectionOf(spec);
    const rectOfView = rects[index] as Rect;
    const room = inner(cell);
    const scale = spec.view === 'detail' ? fitScale(rectOfView.u1 - rectOfView.u0, rectOfView.v1 - rectOfView.v0, room) : common;
    const [paperW, paperH] = [(rectOfView.u1 - rectOfView.u0) / scale, (rectOfView.v1 - rectOfView.v0) / scale];
    if (paperW > room.width + 1e-6 || paperH > room.height + 1e-6) fits = false;
    const origin: Vec2 = [cell.x0 + 4 + (room.width - paperW) / 2, cell.y0 + CAPTION + 4 + (room.height - paperH) / 2];
    const name = viewName(spec);
    const frame: ViewFrame = { name, rect: rectOfView, scale, origin, projection, spec };
    const seen = read.members
      .map((member) => ({ member, parts: viewParts(read, spec, projection, member) }))
      .filter((entry) => entry.parts.length > 0);
    primitives.push(rect('DRW-VIEW', 'thin', origin[0], origin[1], origin[0] + paperW, origin[1] + paperH));
    appendAll(primitives, gridPrimitives(read, frame));
    for (const { member, parts } of seen) appendAll(primitives, bodyPrimitives(frame, member, parts));
    const texts = memberTexts(read, frame, seen);
    const dimensions = dimensionPrimitives(read, frame, seen);
    appendAll(primitives, [...cloudsIn(read, frame), ...texts.primitives, ...dimensions.primitives]);
    appendAll(labels, [...texts.labels, ...dimensions.labels]);
    primitives.push(label('DRW-TEXT', [origin[0], origin[1] - 5], 3.2, `${name.toUpperCase()}  1:${scale}`));
    summaries.push({ view: name, scale, drawnObjects: seen.length });
  });
  appendAll(primitives, panelPrimitives(read, area));
  const source =
    record.source.kind === 'volume'
      ? (own(getSpaces(doc).spaces, record.source.spaceId)?.name ?? record.source.spaceId)
      : record.source.objectTag;
  const title = `${record.name} rev ${record.revision}`;
  if (framed)
    appendAll(
      primitives,
      frameAndTitle(width, height, [
        [
          ['PROJECT', doc.building?.project.name.trim() || 'llull'],
          ['DRAWING', record.name],
          ['STYLE', record.viewStyle],
        ],
        [
          ['SOURCE', source],
          ['VIEWS', record.views.map(viewName).join(', ')],
          ['SCALE', record.views.length === 1 && record.views[0]?.view !== 'detail' ? `1:${common}` : `1:${common} (as noted)`],
        ],
        [
          ['REVISION', String(record.revision)],
          ['SHEET', record.paper],
          ['STATUS', 'NOT FOR CONSTRUCTION'],
        ],
      ]),
    );
  return { width, height, primitives, labels, views: summaries, scale: common, fits, title };
}
