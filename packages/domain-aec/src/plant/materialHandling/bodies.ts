/**
 * Derived display bodies of conveyors and chutes (L8): read-only meshes rebuilt whenever the slice changes and omitted from saved files. A conveyor has `<id>/stringer` (the frame along the path),
 * `<id>/belt` (the troughed belt), `<id>/idlers` (the carry idler stations), `<id>/head` and `<id>/tail` (pulleys) and `<id>/drive`; a chute `<id>/hood` (the stream tube from the head to the target).
 */

import { appendAll } from '@lib/appendAll';
import type { CadDocument, Entity, MeshData, MeshSolidEntity, Vec2 } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { circlePolygon } from '@lib/arc';
import { ensureLayerIds } from '../../shared/derived';
import { prismMesh, sweepMesh } from '../../shared/mesh';
import { own } from '../../systems/shared/own';
import { analyse, analyseChute, type Analysis, type ChuteAnalysis } from './analysis';
import { chutesOf, conveyorsOf, getMaterialHandling, type ConveyorRecord } from './model';

export const MATERIAL_HANDLING_LAYER_ID = 'layer-material-handling';
const LAYER_COLORS: ReadonlyMap<string, string> = new Map([[MATERIAL_HANDLING_LAYER_ID, '#c58b2a']]);
const STRINGER_MARGIN_MM = 150;
const STRINGER_DEPTH_MM = 250;
const BELT_THICKNESS_MM = 12;
const IDLER_BAR_MM = 60;

const isOwned = (id: string): boolean => /\/(stringer|belt|idlers|head|tail|drive|hood)$/.test(id) && id.includes('/');

/** Ids of the conveyor and chute bodies present in `doc`. */
export const materialHandlingEntityIds = (doc: Pick<CadDocument, 'entities' | 'systems'>): Set<string> => {
  const slice = getMaterialHandling(doc);
  const owners = new Set([...slice.conveyorOrder, ...slice.chuteOrder]);
  return new Set(Object.keys(doc.entities).filter((id) => isOwned(id) && owners.has(id.slice(0, id.lastIndexOf('/')))));
};

function merge(parts: readonly (MeshData | null)[]): MeshData | null {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const part of parts) {
    if (part === null) continue;
    const base = positions.length / 3;
    for (const value of part.positions) positions.push(value);
    for (const index of part.indices) indices.push(index + base);
  }
  return indices.length === 0 ? null : { positions: positions.slice(), indices: indices.slice() };
}

function entity(id: string, name: string, color: string, tags: string[], mesh: MeshData | null): MeshSolidEntity | null {
  return mesh === null
    ? null
    : { id, kind: 'mesh', position: [0, 0, 0], rotation: [0, 0, 0], layerId: MATERIAL_HANDLING_LAYER_ID, color, name, tags, mesh };
}

const rectangle = (width: number, top: number, bottom: number): Vec2[] => [
  [-width / 2, bottom],
  [width / 2, bottom],
  [width / 2, top],
  [-width / 2, top],
];

/** Troughed belt section (thickness `t`): centre roll at the bottom, wings rising at the trough angle; local x across, y up from the carry surface at the centre. */
function beltOutline(beltWidthMm: number, troughDeg: number): Vec2[] {
  const roll = beltWidthMm / (1 + 2 * Math.cos((troughDeg * Math.PI) / 180));
  const depth = roll * Math.sin((troughDeg * Math.PI) / 180);
  const wing = roll / 2 + roll * Math.cos((troughDeg * Math.PI) / 180);
  const t = BELT_THICKNESS_MM;
  return [
    [-roll / 2, -t],
    [roll / 2, -t],
    [wing, depth - t],
    [wing, depth],
    [roll / 2, 0],
    [-roll / 2, 0],
    [-wing, depth],
    [-wing, depth - t],
  ];
}

function alongPath(analysis: Analysis, outline: readonly Vec2[], yOffset = 0): MeshData | null {
  const stations = analysis.path.stations;
  const parts: Array<MeshData | null> = [];
  for (let k = 0; k + 1 < stations.length; k++) {
    const [a, b] = [stations[k], stations[k + 1]];
    if (a === undefined || b === undefined) continue;
    const lift = (point: Vec3): Vec3 => [point[0], point[1], point[2] + yOffset];
    parts.push(sweepMesh(outline, [], lift(a.point), lift(b.point), 0, 1));
  }
  return merge(parts);
}

function idlerStations(analysis: Analysis): MeshData | null {
  const { record, path } = analysis;
  const bar = rectangle(record.beltWidthMm + 2 * STRINGER_MARGIN_MM, -IDLER_BAR_MM, -2 * IDLER_BAR_MM);
  const parts: Array<MeshData | null> = [];
  for (let at = record.idlerSpacingMm / 2; at < path.lengthMm; at += record.idlerSpacingMm) {
    const station = nearest(path.stations, at);
    const direction = station.direction;
    const [from, to]: [Vec3, Vec3] = [
      [
        station.point[0] - (direction[0] * IDLER_BAR_MM) / 2,
        station.point[1] - (direction[1] * IDLER_BAR_MM) / 2,
        station.point[2] - (direction[2] * IDLER_BAR_MM) / 2,
      ],
      [
        station.point[0] + (direction[0] * IDLER_BAR_MM) / 2,
        station.point[1] + (direction[1] * IDLER_BAR_MM) / 2,
        station.point[2] + (direction[2] * IDLER_BAR_MM) / 2,
      ],
    ];
    parts.push(sweepMesh(bar, [], from, to, 0, 1));
  }
  return merge(parts);
}

/** The point and unit direction of the path at `along` mm. */
function nearest(stations: Analysis['path']['stations'], along: number): { point: Vec3; direction: Vec3 } {
  for (let k = 1; k < stations.length; k++) {
    const [a, b] = [stations[k - 1], stations[k]];
    if (a === undefined || b === undefined) continue;
    if (along <= b.alongMm || k === stations.length - 1) {
      const span = b.alongMm - a.alongMm;
      const t = span > 0 ? (along - a.alongMm) / span : 0;
      const delta: Vec3 = [b.point[0] - a.point[0], b.point[1] - a.point[1], b.point[2] - a.point[2]];
      const length = Math.hypot(delta[0], delta[1], delta[2]) || 1;
      return {
        point: [a.point[0] + delta[0] * t, a.point[1] + delta[1] * t, a.point[2] + delta[2] * t],
        direction: [delta[0] / length, delta[1] / length, delta[2] / length],
      };
    }
  }
  const only = stations[0];
  return { point: only?.point ?? [0, 0, 0], direction: [1, 0, 0] };
}

/** A pulley cylinder: axis across the belt, centred at `centre`. */
function pulley(record: ConveyorRecord, centre: Vec3, diameterMm: number): MeshData | null {
  const h = (record.headingDeg * Math.PI) / 180;
  const across: Vec3 = [Math.sin(h), -Math.cos(h), 0];
  const half = (record.beltWidthMm + 2 * STRINGER_MARGIN_MM) / 2;
  return prismMesh(circlePolygon([0, 0], diameterMm / 2, 24), [], ([x, y], side) => {
    const s = side === 0 ? -half : half;
    return [centre[0] + Math.cos(h) * x + across[0] * s, centre[1] + Math.sin(h) * x + across[1] * s, centre[2] + y];
  });
}

function driveBox(record: ConveyorRecord, analysis: Analysis): MeshData | null {
  const h = (record.headingDeg * Math.PI) / 180;
  const [fx, fy] = [Math.cos(h), Math.sin(h)];
  const side = (record.beltWidthMm + 2 * STRINGER_MARGIN_MM) / 2 + 400;
  const size = 500 + Math.min(record.driveKw, 1000) * 0.8;
  const centre = analysis.headCentre;
  const cx = centre[0] - fy * side;
  const cy = centre[1] + fx * side;
  const outline: Vec2[] = [
    [-size / 2, -size / 2],
    [size / 2, -size / 2],
    [size / 2, size / 2],
    [-size / 2, size / 2],
  ];
  return prismMesh(outline, [], ([x, y], s) => [cx + fx * x - fy * y, cy + fy * x + fx * y, centre[2] - 300 + s * size]);
}

function conveyorBodies(analysis: Analysis): Entity[] {
  const { record } = analysis;
  const tags = ['belt-conveyor', `conveyor:${record.id}`];
  const stringer = entity(
    `${record.id}/stringer`,
    `conveyor frame ${record.mark}`,
    '#6e7a85',
    tags,
    alongPath(
      analysis,
      rectangle(record.beltWidthMm + 2 * STRINGER_MARGIN_MM, -2 * IDLER_BAR_MM - 20, -2 * IDLER_BAR_MM - 20 - STRINGER_DEPTH_MM),
    ),
  );
  const belt = entity(
    `${record.id}/belt`,
    `belt ${record.mark}`,
    '#2b2b2b',
    tags,
    alongPath(analysis, beltOutline(record.beltWidthMm, record.troughDeg)),
  );
  const idlers = entity(`${record.id}/idlers`, `carry idlers ${record.mark}`, '#4a4f55', tags, idlerStations(analysis));
  const first = analysis.path.stations[0];
  const [h, a] = [(record.headingDeg * Math.PI) / 180, ((first?.slopeDeg ?? 0) * Math.PI) / 180];
  const [r, start] = [record.tailPulleyDiameterMm / 2, first?.point ?? record.origin];
  const tailCentre: Vec3 = [start[0] + Math.cos(h) * Math.sin(a) * r, start[1] + Math.sin(h) * Math.sin(a) * r, start[2] - Math.cos(a) * r];
  const head = entity(
    `${record.id}/head`,
    `head pulley ${record.mark}`,
    '#8d949b',
    tags,
    pulley(record, analysis.headCentre, record.headPulleyDiameterMm),
  );
  const tail = entity(
    `${record.id}/tail`,
    `tail pulley ${record.mark}`,
    '#8d949b',
    tags,
    pulley(record, tailCentre, record.tailPulleyDiameterMm),
  );
  const drive = entity(`${record.id}/drive`, `drive ${record.mark} ${record.driveKw} kW`, '#2f6f9f', tags, driveBox(record, analysis));
  return [stringer, belt, idlers, tail, head, drive].filter((body): body is MeshSolidEntity => body !== null);
}

function chuteBody(analysis: ChuteAnalysis): Entity[] {
  const { chute, stream } = analysis;
  const outline = rectangle(chute.widthMm, chute.depthMm / 2, -chute.depthMm / 2);
  const parts: Array<MeshData | null> = [];
  for (let k = 0; k + 1 < stream.length; k++) parts.push(sweepMesh(outline, [], stream[k] as Vec3, stream[k + 1] as Vec3, 0, 1));
  const body = entity(`${chute.id}/hood`, `transfer chute ${chute.mark}`, '#b0762a', ['transfer-chute', `chute:${chute.id}`], merge(parts));
  return body === null ? [] : [body];
}

/** Every body the slice of `doc` derives, in conveyor then chute order. */
export function materialHandlingBodies(doc: CadDocument): Entity[] {
  const slice = getMaterialHandling(doc);
  const out: Entity[] = [];
  for (const record of conveyorsOf(slice)) {
    const analysis = analyse(record);
    if (!('problem' in analysis)) appendAll(out, conveyorBodies(analysis));
  }
  for (const chute of chutesOf(slice)) {
    const analysis = analyseChute(slice, chute);
    if (!('problem' in analysis)) appendAll(out, chuteBody(analysis));
  }
  return out;
}

/** `doc` with every conveyor and chute body rebuilt from the slice (a chute whose conveyor is gone has none). */
export function withMaterialHandlingEntities(doc: CadDocument): CadDocument {
  const stale = materialHandlingEntityIds(doc);
  const bodies = materialHandlingBodies(doc);
  const unchanged =
    bodies.length === stale.size && bodies.every((body) => JSON.stringify(own(doc.entities, body.id)) === JSON.stringify(body));
  if (unchanged) return doc;
  const entities: Record<string, Entity> = {};
  for (const [id, entry] of Object.entries(doc.entities)) if (!stale.has(id)) entities[id] = entry;
  const fresh = new Set(bodies.map((body) => body.id));
  const order = doc.order.filter((id) => !stale.has(id) || fresh.has(id));
  for (const body of bodies) {
    entities[body.id] = body;
    if (!stale.has(body.id)) order.push(body.id);
  }
  const { layers, layerOrder } = ensureLayerIds(doc.layers, doc.layerOrder, new Set(bodies.map((body) => body.layerId)), LAYER_COLORS);
  return {
    ...doc,
    entities,
    order,
    layers,
    layerOrder,
    selection: doc.selection.filter((id) => entities[id] !== undefined || !stale.has(id)),
  };
}
