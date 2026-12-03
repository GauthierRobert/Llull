/** Evaluation of industrial elements: steel members, footings, cladding panels, equipment, pipes, cable trays. */

import type { CadDocument, Entity, MeshData, SphereEntity, Vec2, Vec3 } from '@core/model/types';
import type {
  BuildingLevel,
  CableTrayElement,
  EquipmentElement,
  FootingElement,
  MemberRole,
  PanelElement,
  PipeElement,
  SteelMemberElement,
} from '@aec/building/types';
import { fromMm, toMm } from '@core/model/units';
import { base, colorForMaterial, MEMBER_LAYER, meshEntity, orientedBox } from '../building/evaluate/entities';
import { prismMesh, sweepFrame, sweepMesh, sweepTaperedMesh } from '../shared/mesh';
import { memberHolesFor, type MemberHole } from '../steel/hostOpenings';
import { appendAll } from '@lib/appendAll';
import { circlePolygon } from '@lib/arc';
import { findProfile, type SteelProfile } from '../steel/profiles';
import { memberCentre, placedOutline } from '../steel/cardinal';
import { footingFeet } from './foundations/footingGroup';
import { add3, cross3, dot3, normalize3OrZero, scale3, sub3 } from '@lib/vec3';
import { shapeOf } from './equipment/equipmentShape';
import { evaluateNozzles } from '../plant/equipment/evaluate/evaluateNozzles';
import { evaluateParametricEquipment } from '../plant/equipment/evaluate/evaluateEquipment';

// prettier-ignore
const ROLE_LABEL: Readonly<Record<MemberRole, string>> = {
  column: 'Column', rafter: 'Rafter', beam: 'Beam', brace: 'Brace', purlin: 'Purlin', rail: 'Side rail', crane: 'Crane beam', bracket: 'Bracket',
};

/** World position of a level-relative point. */
export function atLevel(level: BuildingLevel, point: Vec3): Vec3 {
  return [point[0], point[1], level.elevation + point[2]];
}

const concatMeshes = (meshes: ReadonlyArray<MeshData | null>): MeshData | null => {
  if (meshes.some((mesh) => mesh === null)) return null;
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of meshes as MeshData[]) {
    const offset = positions.length / 3;
    appendAll(positions, mesh.positions);
    for (const index of mesh.indices) indices.push(index + offset);
  }
  return { positions, indices };
};

/** An I member with web holes (S3P-STR-08): two flange sweeps and the web as a plate with the holes cut in it (no boolean: the hole is part of the web outline). */
function meshWithWebHoles(
  profile: SteelProfile,
  holes: ReadonlyArray<MemberHole>,
  from: Vec3,
  to: Vec3,
  roll: number,
  factor: number,
): MeshData | null {
  const frame = sweepFrame(from, to, roll);
  if (!frame) return null;
  const { h, b, tw, tf } = profile;
  const flange = (centre: number): MeshData | null =>
    sweepMesh(
      [
        [-b / 2, centre - tf / 2],
        [b / 2, centre - tf / 2],
        [b / 2, centre + tf / 2],
        [-b / 2, centre + tf / 2],
      ],
      [],
      from,
      to,
      roll,
      factor,
    );
  const reach = (h / 2 - tf) * factor;
  const outer: Vec2[] = [
    [-reach, 0],
    [reach, 0],
    [reach, frame.length],
    [-reach, frame.length],
  ];
  const cut = holes.map((hole): Vec2[] => {
    const [cx, cy] = [hole.acrossMm * factor, hole.alongMm * factor];
    const [hw, hh] = [(hole.heightMm / 2) * factor, (hole.widthMm / 2) * factor];
    if (hole.round) return circlePolygon([cx, cy], hh, 24).reverse();
    return [
      [cx - hw, cy - hh],
      [cx - hw, cy + hh],
      [cx + hw, cy + hh],
      [cx + hw, cy - hh],
    ];
  });
  const web = prismMesh(
    outer,
    cut,
    ([x, y], side): Vec3 =>
      add3(add3(add3(from, scale3(frame.v, x)), scale3(frame.d, y)), scale3(frame.u, (side === 0 ? -tw / 2 : tw / 2) * factor)),
  );
  return concatMeshes([flange(h / 2 - tf / 2), flange(-(h / 2 - tf / 2)), web]);
}

/** @invariant the body is the section swept along the centre line (`memberCentre`): the axis start-end runs through the member's cardinal point; mirrored sections are reflected about their vertical axis */
export function evaluateMember(doc: CadDocument, member: SteelMemberElement, level: BuildingLevel): Entity[] {
  const profile = findProfile(member.profile);
  if (!profile) return [];
  const centre = memberCentre(doc, member);
  const [from, to] = [atLevel(level, centre.start), atLevel(level, centre.end)];
  const mirror = member.mirror === true;
  const holes = profile.shape === 'I' && profile.taper === undefined ? memberHolesFor(doc, member) : [];
  const factor = fromMm(doc, 1);
  const outline = placedOutline(profile.taper === undefined ? profile : profile.taper.start, mirror);
  const swept = (): MeshData | null =>
    profile.taper === undefined
      ? sweepMesh(outline.outer, outline.holes, from, to, member.roll, factor)
      : sweepTaperedMesh(outline, placedOutline(profile.taper.end, mirror), from, to, member.roll, factor);
  const mesh = holes.length > 0 ? (meshWithWebHoles(profile, holes, from, to, member.roll, factor) ?? swept()) : swept();
  if (!mesh) return [];
  return [
    meshEntity(
      member,
      { part: 'body', label: `${ROLE_LABEL[member.role]} ${member.mark} ${profile.name}`, layer: MEMBER_LAYER[member.role].name },
      mesh,
      colorForMaterial(member.material, '#6e8296'),
    ),
  ];
}

export function evaluateFooting(footing: FootingElement, level: BuildingLevel): Entity[] {
  const top = level.elevation + footing.topOffset;
  const color = colorForMaterial(footing.material, '#b4b2aa');
  const pad = orientedBox(
    footing,
    { part: 'body', label: `Footing ${footing.mark}` },
    [footing.location[0], footing.location[1], top - footing.thickness / 2],
    0,
    [footing.width, footing.length, footing.thickness],
    color,
  );
  const { plinth, grout } = footing;
  if (plinth === undefined) return [pad];
  const parts: Entity[] = [pad];
  footingFeet(footing).forEach((foot, index) => {
    if (plinth.height > 0)
      parts.push(
        orientedBox(
          footing,
          { part: `plinth-${index + 1}`, label: `Plinth ${footing.mark}.${index + 1}` },
          [foot[0], foot[1], top + plinth.height / 2],
          0,
          [plinth.width, plinth.length, plinth.height],
          color,
        ),
      );
    if (grout !== undefined && grout > 0)
      parts.push(
        orientedBox(
          footing,
          { part: `grout-${index + 1}`, label: `Grout ${footing.mark}.${index + 1}` },
          [foot[0], foot[1], top + plinth.height + grout / 2],
          0,
          [plinth.width, plinth.length, grout],
          '#d9d6cf',
        ),
      );
  });
  return parts;
}

/** Newell normal of a planar 3D polygon (zero vector when degenerate). */
export function polygonNormal(points: ReadonlyArray<Vec3>): Vec3 {
  const normal: [number, number, number] = [0, 0, 0];
  points.forEach((current, index) => {
    const next = points[(index + 1) % points.length] as Vec3;
    normal[0] += (current[1] - next[1]) * (current[2] + next[2]);
    normal[1] += (current[2] - next[2]) * (current[0] + next[0]);
    normal[2] += (current[0] - next[0]) * (current[1] + next[1]);
  });
  return normal;
}

/** Local plane frame of a panel: origin, in-plane axes (e1, e2) and unit normal. */
export function panelFrame(corners: ReadonlyArray<Vec3>): { origin: Vec3; e1: Vec3; e2: Vec3; normal: Vec3 } | null {
  const normalVector = polygonNormal(corners);
  if (Math.hypot(normalVector[0], normalVector[1], normalVector[2]) < 1e-9 || corners.length < 3) return null;
  const normal = normalize3OrZero(normalVector);
  const origin = corners[0] as Vec3;
  const e1 = normalize3OrZero(sub3(corners[1] as Vec3, origin));
  const e2 = cross3(normal, e1);
  return { origin, e1, e2, normal };
}

export function evaluatePanel(panel: PanelElement, level: BuildingLevel): Entity[] {
  const world = panel.corners.map((corner) => atLevel(level, corner));
  const frame = panelFrame(world);
  if (!frame) return [];
  const local = world.map((point): Vec2 => {
    const offset = sub3(point, frame.origin);
    return [dot3(offset, frame.e1), dot3(offset, frame.e2)];
  });
  const mesh = prismMesh(local, [], ([x, y], side) => [
    frame.origin[0] + frame.e1[0] * x + frame.e2[0] * y + frame.normal[0] * side * panel.thickness,
    frame.origin[1] + frame.e1[1] * x + frame.e2[1] * y + frame.normal[1] * side * panel.thickness,
    frame.origin[2] + frame.e1[2] * x + frame.e2[2] * y + frame.normal[2] * side * panel.thickness,
  ]);
  if (!mesh) return [];
  return [
    meshEntity(
      panel,
      { part: 'body', label: `${panel.role === 'roof' ? 'Roof' : 'Wall'} panel ${panel.mark}` },
      mesh,
      colorForMaterial(panel.material, '#9fb3c4'),
    ),
  ];
}

const VESSEL_SEGMENTS = 40;
const EQUIPMENT_COLOR = '#c27c2c';

/**
 * @invariant box -> oriented box; vessels -> watertight cylinder mesh inscribed in `size` (vertical: axis +Z from the level; horizontal:
 * axis along local x at mid-height, bottom on the level); a parametric vessel (`plant.template.kind` vessel) -> exact revolutions + supports + nozzles;
 * a legacy block carrying nozzles keeps its box / cylinder and gains the nozzle solids
 */
export function evaluateEquipment(equipment: EquipmentElement, level: BuildingLevel): Entity[] {
  const template = equipment.plant?.template;
  if (template !== undefined && template.kind !== 'block') return evaluateParametricEquipment(equipment, level, template);
  const body = evaluateLegacyEquipment(equipment, level);
  return equipment.plant === undefined ? body : [...body, ...evaluateNozzles(equipment, level)];
}

function evaluateLegacyEquipment(equipment: EquipmentElement, level: BuildingLevel): Entity[] {
  const [length, width, height] = equipment.size;
  const stub = { part: 'body', label: `${equipment.name} ${equipment.mark}` };
  const shape = shapeOf(equipment);
  if (shape === 'box') {
    return [
      orientedBox(
        equipment,
        stub,
        [equipment.location[0], equipment.location[1], level.elevation + height / 2],
        equipment.angle,
        [length, width, height],
        EQUIPMENT_COLOR,
      ),
    ];
  }
  const [cx, cy] = equipment.location;
  const radius = (shape === 'vertical_vessel' ? length : width) / 2;
  const circle = circlePolygon([0, 0], radius, VESSEL_SEGMENTS);
  const [cos, sin] = [Math.cos(equipment.angle), Math.sin(equipment.angle)];
  const mesh =
    shape === 'vertical_vessel'
      ? prismMesh(circle, [], ([x, y], side): Vec3 => [cx + x, cy + y, level.elevation + side * height])
      : prismMesh(
          circle,
          [],
          ([x, y], side): Vec3 => [
            cx + cos * (side - 0.5) * length - sin * x,
            cy + sin * (side - 0.5) * length + cos * x,
            level.elevation + radius + y,
          ],
        );
  return mesh ? [meshEntity(equipment, stub, mesh, EQUIPMENT_COLOR)] : [];
}

/** One swept mesh per segment of a polyline run (pipe, cable tray); degenerate segments are skipped. */
function sweepRun(
  run: PipeElement | CableTrayElement,
  outline: ReadonlyArray<Vec2>,
  points: ReadonlyArray<Vec3>,
  label: string,
  color: string,
): Entity[] {
  const segments: Entity[] = [];
  for (let index = 0; index + 1 < points.length; index++) {
    const mesh = sweepMesh(outline, [], points[index] as Vec3, points[index + 1] as Vec3, 0, 1);
    if (mesh) segments.push(meshEntity(run, { part: `segment-${index}`, label }, mesh, color));
  }
  return segments;
}

const PIPE_SEGMENTS = 16;

export function evaluatePipe(pipe: PipeElement, level: BuildingLevel): Entity[] {
  const radius = pipe.diameter / 2;
  const circle = circlePolygon([0, 0], radius, PIPE_SEGMENTS);
  const color = colorForMaterial(pipe.material, '#2f9c8f');
  const points = pipe.points.map((point) => atLevel(level, point));
  const entities = sweepRun(pipe, circle, points, `Pipe ${pipe.mark} ${pipe.service}`, color);
  for (let index = 1; index + 1 < points.length; index++) {
    const joint: SphereEntity = {
      ...base(pipe, { part: `joint-${index}`, label: `Pipe ${pipe.mark} bend` }, points[index] as Vec3, [0, 0, 0], color),
      kind: 'sphere',
      radius,
    };
    entities.push(joint);
  }
  return entities;
}

/** Open-top U outline (x across the width, +y up), sheet thickness `sheet`. Counter-clockwise. */
export function trayOutline(width: number, height: number, sheet: number): Vec2[] {
  const [w, h, t] = [width / 2, height / 2, Math.min(sheet, width / 4, height / 2)];
  return [
    [-w, -h],
    [w, -h],
    [w, h],
    [w - t, h],
    [w - t, -h + t],
    [-w + t, -h + t],
    [-w + t, h],
    [-w, h],
  ];
}

export function evaluateTray(doc: Pick<CadDocument, 'units'>, tray: CableTrayElement, level: BuildingLevel): Entity[] {
  return sweepRun(
    tray,
    trayOutline(tray.width, tray.height, fromMm(doc, 2)),
    tray.points.map((point) => atLevel(level, point)),
    `Cable tray ${tray.mark} ${tray.system}`,
    colorForMaterial('galvanized steel', '#a07c2c'),
  );
}

/** Anchor bolt size label, e.g. "M24" (diameter in document units). */
export function boltSize(doc: Pick<CadDocument, 'units'>, diameter: number): string {
  return `M${Math.round(toMm(doc, diameter))}`;
}
