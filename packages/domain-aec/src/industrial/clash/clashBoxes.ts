/** Oriented boxes of building elements (swept members, pipes, trays, curved walls, equipment, solids) and their SAT overlap. */

import type { CadDocument, Vec2, Vec3 } from '@core/model/types';
import type { BuildingElement, BuildingLevel, BuildingModel } from '@aec/building/types';
import { fromMm } from '@core/model/units';
import { sweepFrame } from '../../shared/mesh';
import { distance } from '@lib/polygon';
import { add3, cross3, dot3, scale3, sub3 } from '@lib/vec3';
import { midpoint } from '../../shared/vec3';
import { envelopeDepth, envelopeWidth, findProfile, type SteelProfile } from '../../steel/profiles';
import { memberHolesOf, type MemberHole } from '../../steel/hostOpenings';
import { atLevel } from '../evaluate';
import { tiltedWallBox } from '../../building/geometry/wallGeometry';
import { memberCentre } from '../../steel/cardinal';
import { arcPoints, curvedWallArc, curvedWallBand } from '../../building/geometry/curvedWallGeometry';
import { stairBlocks, stairPoint } from '../../building/geometry/stairGeometry';
import { supportShape } from '../piping/supportParts';
import { carrierOfSupport } from '../piping/pipeCarrier';

/** Oriented box: centre, orthonormal axes and half sizes along them. */
export type OrientedBox = { readonly center: Vec3; readonly axes: readonly [Vec3, Vec3, Vec3]; readonly half: Vec3 };

/** World axis-aligned extent of an oriented box. */
export function boxExtent(box: OrientedBox): { min: Vec3; max: Vec3 } {
  const reach = (axis: 0 | 1 | 2): number =>
    box.axes.reduce((sum, direction, index) => sum + Math.abs(direction[axis]) * (box.half[index] as number), 0);
  const [rx, ry, rz] = [reach(0), reach(1), reach(2)];
  return {
    min: [box.center[0] - rx, box.center[1] - ry, box.center[2] - rz],
    max: [box.center[0] + rx, box.center[1] + ry, box.center[2] + rz],
  };
}

/** Penetration depth of two oriented boxes along their best separating axis (≤ 0 when apart). */
export function boxOverlap(a: OrientedBox, b: OrientedBox): number {
  const axes: Vec3[] = [...a.axes, ...b.axes];
  for (const u of a.axes)
    for (const v of b.axes) {
      const axis = cross3(u, v);
      const length = Math.hypot(axis[0], axis[1], axis[2]);
      if (length > 1e-9) axes.push([axis[0] / length, axis[1] / length, axis[2] / length]);
    }
  const delta = sub3(b.center, a.center);
  const radius = (box: OrientedBox, axis: Vec3): number =>
    box.half[0] * Math.abs(dot3(box.axes[0], axis)) +
    box.half[1] * Math.abs(dot3(box.axes[1], axis)) +
    box.half[2] * Math.abs(dot3(box.axes[2], axis));
  let depth = Infinity;
  for (const axis of axes) {
    const overlap = radius(a, axis) + radius(b, axis) - Math.abs(dot3(delta, axis));
    if (overlap <= 0) return overlap;
    depth = Math.min(depth, overlap);
  }
  return depth;
}

function zRotated(angle: number): readonly [Vec3, Vec3, Vec3] {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [
    [cos, sin, 0],
    [-sin, cos, 0],
    [0, 0, 1],
  ];
}

/** One oriented box per segment of a swept polyline (constant half section). */
function polylineBoxes(level: BuildingLevel, points: ReadonlyArray<Vec3>, halfWidth: number, halfDepth: number): OrientedBox[] {
  const boxes: OrientedBox[] = [];
  for (let index = 0; index + 1 < points.length; index++) {
    const start = atLevel(level, points[index] as Vec3);
    const end = atLevel(level, points[index + 1] as Vec3);
    const frame = sweepFrame(start, end);
    if (!frame) continue;
    boxes.push({ center: midpoint(start, end), axes: [frame.u, frame.v, frame.d], half: [halfWidth, halfDepth, frame.length / 2] });
  }
  return boxes;
}

/** The enclosing oriented box of a steel member, around its section centre line (the larger end section of a tapered one), or null without a level / section / axis. */
export function memberFullBox(
  doc: CadDocument,
  building: BuildingModel,
  member: Extract<BuildingElement, { category: 'member' }>,
): OrientedBox | null {
  const level = building.levels[member.levelId];
  const profile = findProfile(member.profile);
  if (!level || !profile) return null;
  const centre = memberCentre(doc, member);
  const [start, end] = [atLevel(level, centre.start), atLevel(level, centre.end)];
  const frame = sweepFrame(start, end, member.roll);
  if (!frame) return null;
  return {
    center: midpoint(start, end),
    axes: [frame.u, frame.v, frame.d],
    half: [fromMm(doc, envelopeWidth(profile)) / 2, fromMm(doc, envelopeDepth(profile)) / 2, frame.length / 2],
  };
}

/** Boxes of an I member with web holes: the two flanges, and the web in pieces around every hole (the clash body honours the void). */
function webHoleBoxes(doc: CadDocument, full: OrientedBox, profile: SteelProfile, holes: ReadonlyArray<MemberHole>): OrientedBox[] {
  const f = fromMm(doc, 1);
  const [u, v, d] = full.axes;
  const length = full.half[2] * 2;
  const origin = sub3(full.center, scale3(d, full.half[2]));
  const piece = (alongA: number, alongB: number, acrossA: number, acrossB: number, halfU: number): OrientedBox => ({
    center: add3(add3(origin, scale3(d, (alongA + alongB) / 2)), scale3(v, (acrossA + acrossB) / 2)),
    axes: [u, v, d],
    half: [halfU, (acrossB - acrossA) / 2, (alongB - alongA) / 2],
  });
  const web = (profile.h / 2 - profile.tf) * f;
  const tw = profile.tw * f;
  const [bf, tf] = [profile.b * f, profile.tf * f];
  const boxes: OrientedBox[] = [piece(0, length, web, web + tf, bf / 2), piece(0, length, -web - tf, -web, bf / 2)];
  const spans = [...holes]
    .map((hole) => ({
      a: (hole.alongMm - hole.widthMm / 2) * f,
      b: (hole.alongMm + hole.widthMm / 2) * f,
      lo: (hole.acrossMm - hole.heightMm / 2) * f,
      hi: (hole.acrossMm + hole.heightMm / 2) * f,
    }))
    .sort((x, y) => x.a - y.a);
  let cursor = 0;
  for (const span of spans) {
    if (span.a > cursor) boxes.push(piece(cursor, span.a, -web, web, tw / 2));
    if (span.hi < web) boxes.push(piece(span.a, span.b, span.hi, web, tw / 2));
    if (span.lo > -web) boxes.push(piece(span.a, span.b, -web, span.lo, tw / 2));
    cursor = Math.max(cursor, span.b);
  }
  if (cursor < length) boxes.push(piece(cursor, length, -web, web, tw / 2));
  return boxes;
}

/** Boxes per document and element id (the entry remembers its element, so an edited element is recomputed). A Map per document, not a WeakMap per element: one table entry per element makes every garbage collection slower. */
const boxesMemo = new WeakMap<CadDocument, Map<string, { readonly element: BuildingElement; readonly boxes: OrientedBox[] }>>();

/** Oriented boxes of an element's solid parts (empty for categories not checked); computed once per document and element (documents are immutable), callers never mutate the list. */
export function elementBoxes(doc: CadDocument, building: BuildingModel, element: BuildingElement): OrientedBox[] {
  let perElement = boxesMemo.get(doc);
  if (perElement === undefined) boxesMemo.set(doc, (perElement = new Map()));
  const known = perElement.get(element.id);
  if (known !== undefined && known.element === element) return known.boxes;
  const boxes = computeElementBoxes(doc, building, element);
  perElement.set(element.id, { element, boxes });
  return boxes;
}

function computeElementBoxes(doc: CadDocument, building: BuildingModel, element: BuildingElement): OrientedBox[] {
  const level = 'levelId' in element ? building.levels[element.levelId] : undefined;
  switch (element.category) {
    case 'member': {
      const full = memberFullBox(doc, building, element);
      const profile = findProfile(element.profile);
      const holes = memberHolesOf(doc, element.id);
      if (full === null || profile === undefined || holes.length === 0 || profile.shape !== 'I' || profile.taper !== undefined)
        return full === null ? [] : [full];
      return webHoleBoxes(doc, full, profile, holes);
    }
    case 'pipe':
      return level ? polylineBoxes(level, element.points, element.diameter / 2, element.diameter / 2) : [];
    case 'tray':
      return level ? polylineBoxes(level, element.points, element.width / 2, element.height / 2) : [];
    case 'pipeSupport': {
      const pipe = carrierOfSupport(doc, building, element);
      if (!level || pipe === undefined) return [];
      const { angle, parts } = supportShape(doc, element, pipe);
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      return parts.map((part): OrientedBox => {
        const half: Vec3 =
          part.kind === 'box' ? [part.size[0] / 2, part.size[1] / 2, part.size[2] / 2] : [part.radius, part.radius, part.height / 2];
        return {
          center: [element.position[0] - sin * part.across, element.position[1] + cos * part.across, level.elevation + part.z],
          axes: zRotated(angle),
          half,
        };
      });
    }
    case 'curvedWall': {
      const arc = curvedWallArc(element);
      if (!level || !arc || !curvedWallBand(element)) return [];
      const points = arcPoints(arc, arc.radius);
      const z = level.elevation + element.baseOffset + element.height / 2;
      return points.slice(1).map((point, index): OrientedBox => {
        const previous = points[index] as Vec2;
        const angle = Math.atan2(point[1] - previous[1], point[0] - previous[0]);
        return {
          center: [(point[0] + previous[0]) / 2, (point[1] + previous[1]) / 2, z],
          axes: zRotated(angle),
          half: [distance(previous, point) / 2, element.thickness / 2, element.height / 2],
        };
      });
    }
    case 'stair': {
      if (!level) return [];
      return stairBlocks(element).map((block): OrientedBox => {
        const [x, y] = stairPoint(element, block.centre[0], block.centre[1]);
        return {
          center: [x, y, level.elevation + (block.zBottom + block.zTop) / 2],
          axes: zRotated(element.angle + block.heading),
          half: [block.length / 2, block.breadth / 2, (block.zTop - block.zBottom) / 2],
        };
      });
    }
    case 'equipment': {
      if (!level) return [];
      const [length, width, height] = element.size;
      return [
        {
          center: [element.location[0], element.location[1], level.elevation + height / 2],
          axes: zRotated(element.angle),
          half: [length / 2, width / 2, height / 2],
        },
      ];
    }
    case 'wall':
    case 'column':
    case 'beam':
      if (element.category === 'wall' && element.tilt !== undefined && level !== undefined)
        return [tiltedWallBox(element, level.elevation)];
      return element.entityIds.flatMap((id) => {
        const entity = doc.entities[id];
        if (entity?.kind === 'box') {
          return [{ center: entity.position, axes: zRotated(entity.rotation[2]), half: scale3(entity.size, 0.5) }];
        }
        if (entity?.kind === 'cylinder') {
          return [{ center: entity.position, axes: zRotated(0), half: [entity.radius, entity.radius, entity.height / 2] as Vec3 }];
        }
        return [];
      });
    default:
      return [];
  }
}
