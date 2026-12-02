/** Derived geometry of an envelope assembly (S3P-M8 air cooler, fired heater, compressor, skid, imported shape): one box or cylinder per part plus the nozzles. */

import type { BoxEntity, CylinderEntity, Entity, MeshSolidEntity, Vec3 } from '@core/model/types';
import { applyEulerXYZ, eulerFromAxes } from '@lib/eulerRotation';
import type { BuildingLevel, EquipmentElement } from '@aec/building/types';
import { base } from '../../../building/evaluate/entities';
import { toWorld } from '../geometry/ports';
import type { AssemblyMesh, AssemblyPart, AssemblyTemplate } from '../plantData';
import { evaluateNozzles, rotationToward } from './evaluateNozzles';
import { revolutionPart, supportBox } from './revolutionPart';

const DEGREES = Math.PI / 180;

/** Euler rotation of a part: its own `rotationDeg` first, then the plan rotation of the equipment about +Z (same Euler convention as every entity). */
function partRotation(element: EquipmentElement, part: AssemblyPart): Vec3 {
  if (part.rotationDeg === undefined) {
    return part.axis === 'x' ? rotationToward([Math.cos(element.angle), Math.sin(element.angle), 0]) : [0, 0, element.angle];
  }
  const own: Vec3 = [part.rotationDeg[0] * DEGREES, part.rotationDeg[1] * DEGREES, part.rotationDeg[2] * DEGREES];
  const [x, y, z] = (
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ] as const
  ).map((axis) => applyEulerXYZ(axis, [0, 0, 0], own));
  const turn = (v: Vec3): Vec3 => applyEulerXYZ(v, [0, 0, 0], [0, 0, element.angle]);
  return eulerFromAxes(turn(x as Vec3), turn(y as Vec3), turn(z as Vec3));
}

const SECTION_STEPS = 24;

/** Revolution section (radius, axial) of a cone / frustum or of a dished head (quarter ellipse of semi-axes R and depth). */
function revolutionSection(part: AssemblyPart): Array<[number, number]> {
  const [radius, height] = [part.size[0] / 2, part.size[2]];
  if (part.shape === 'cone')
    return part.topRadius !== undefined && part.topRadius > 0
      ? [
          [0, 0],
          [radius, 0],
          [part.topRadius, height],
          [0, height],
        ]
      : [
          [0, 0],
          [radius, 0],
          [0, height],
        ];
  const arc = Array.from({ length: SECTION_STEPS + 1 }, (_unused, k): [number, number] => {
    const angle = (k * Math.PI) / 2 / SECTION_STEPS;
    return [radius * Math.cos(angle), height * Math.sin(angle)];
  });
  return [[0, 0], ...arc.slice(0, -1), [0, height]];
}

function partEntities(element: EquipmentElement, level: BuildingLevel, part: AssemblyPart): Entity[] {
  const label = `${part.label} ${element.mark}`;
  const position = toWorld(element, level, part.center);
  const rotation = partRotation(element, part);
  if (part.shape === 'mesh')
    return part.mesh === undefined
      ? []
      : [meshEntity(element, level, { part: part.part, label }, part.mesh, part.center, part.rotationDeg)];
  if (part.shape === 'cone' || part.shape === 'dish')
    return [revolutionPart(element, { name: part.part, label }, position, rotation, { profile: revolutionSection(part) }, [0, 0, 1])];
  if (part.shape === 'box') {
    if (part.rotationDeg === undefined) return [supportBox(element, level, part.part, label, part.center, part.size)];
    const box: BoxEntity = { ...base(element, { part: part.part, label }, position, rotation, '#7d8a96'), kind: 'box', size: part.size };
    return [box];
  }
  const cylinder: CylinderEntity = {
    ...base(element, { part: part.part, label }, position, rotation, '#7d8a96'),
    kind: 'cylinder',
    radius: part.axis === 'x' ? part.size[1] / 2 : part.size[0] / 2,
    height: part.axis === 'x' ? part.size[0] : part.size[2],
  };
  return [cylinder];
}

/** A mesh part: its welded vertices (relative to the part origin) rotated by the part, placed in the equipment frame, then taken to world. */
function meshEntity(
  element: EquipmentElement,
  level: BuildingLevel,
  stub: { part: string; label: string },
  mesh: AssemblyMesh,
  origin: Vec3,
  rotationDeg: Vec3 | undefined,
): MeshSolidEntity {
  const own: Vec3 = rotationDeg === undefined ? [0, 0, 0] : [rotationDeg[0] * DEGREES, rotationDeg[1] * DEGREES, rotationDeg[2] * DEGREES];
  const positions: number[] = [];
  for (let k = 0; k + 2 < mesh.positions.length; k += 3) {
    const turned = applyEulerXYZ(
      [mesh.positions[k] as number, mesh.positions[k + 1] as number, mesh.positions[k + 2] as number],
      [0, 0, 0],
      own,
    );
    const world = toWorld(element, level, [origin[0] + turned[0], origin[1] + turned[1], origin[2] + turned[2]]);
    positions.push(world[0], world[1], world[2]);
  }
  return { ...base(element, stub, [0, 0, 0], [0, 0, 0], '#7d8a96'), kind: 'mesh', mesh: { positions, indices: [...mesh.indices] } };
}

export function evaluateAssembly(element: EquipmentElement, level: BuildingLevel, template: AssemblyTemplate): Entity[] {
  const parts = template.parts.filter((part) => part.envelope !== true).flatMap((part) => partEntities(element, level, part));
  return [...parts, ...meshBody(element, level, template), ...evaluateNozzles(element, level)];
}

/** The imported surface as one world-space mesh entity (`<element>:mesh`), read-only like every derived body. */
function meshBody(element: EquipmentElement, level: BuildingLevel, template: AssemblyTemplate): Entity[] {
  if (template.mesh === undefined) return [];
  const positions: number[] = [];
  for (let k = 0; k + 2 < template.mesh.positions.length; k += 3) {
    const world = toWorld(element, level, [
      template.mesh.positions[k] as number,
      template.mesh.positions[k + 1] as number,
      template.mesh.positions[k + 2] as number,
    ]);
    positions.push(world[0], world[1], world[2]);
  }
  const body: MeshSolidEntity = {
    ...base(element, { part: 'mesh', label: `Imported body ${element.mark}` }, [0, 0, 0], [0, 0, 0], '#c27c2c'),
    kind: 'mesh',
    mesh: { positions, indices: [...template.mesh.indices] },
  };
  return [body];
}
