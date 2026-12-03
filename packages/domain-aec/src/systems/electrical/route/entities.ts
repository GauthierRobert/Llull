/** Display bodies of a containment run: one read-only mesh per straight segment and per bend (ids `<runId>/seg-<leg>`, `<runId>/bend-<corner>`). */

import type { Entity, MeshData, Vec2, MeshSolidEntity } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { sweepMesh } from '../../../shared/mesh';
import { trayOutline } from '../../../industrial/evaluate';
import type { ContainmentRun, ContainmentSpec } from '../model';
import { ductBankSection } from './ductBank';
import { legSections } from './legSections';
import type { RunGeometry } from './runGeometry';

const CONTAINMENT_LAYER_ID = 'layer-electrical-containment';
export const ELECTRICAL_LAYER_COLORS: ReadonlyMap<string, string> = new Map([[CONTAINMENT_LAYER_ID, '#a07c2c']]);

/** Sheet thickness of the drawn tray wall, mm (display only). */
const SHEET_MM = 2;
const ROUND_SIDES = 24;

/** Outline of the cross-section of leg `leg` (x across, +y up), mm, and its overall size [width, height]; null when the spec lacks the dimensions. */
export function sectionOf(
  run: Pick<ContainmentRun, 'type' | 'widthMm' | 'size' | 'legs'> & { readonly heightMm?: number },
  spec: ContainmentSpec,
  leg = 0,
): { outline: Vec2[]; size: Vec2 } | null {
  const here = legSections(run)[leg];
  return outlineOf(run.type, spec, here?.widthMm ?? run.widthMm, here?.size ?? run.size, run.heightMm);
}

/** The leg (before or after the reducer at `index`) whose section is wider: the reducer is drawn with it. */
export function widerLeg(run: ContainmentRun, spec: ContainmentSpec, index: number): number {
  const [before, after] = [sectionOf(run, spec, index - 1), sectionOf(run, spec, index)];
  return before !== null && after !== null && before.size[0] < after.size[0] ? index : index - 1;
}

function outlineOf(
  type: ContainmentRun['type'],
  spec: ContainmentSpec,
  widthMm: number | undefined,
  sizeKey: string | undefined,
  reservedHeightMm?: number,
): { outline: Vec2[]; size: Vec2 } | null {
  if (type === 'duct_bank') {
    const bank = ductBankSection(spec, sizeKey);
    return bank === null ? null : rectangle(bank.widthMm, bank.heightMm);
  }
  if (type === 'reservation') return widthMm === undefined || reservedHeightMm === undefined ? null : rectangle(widthMm, reservedHeightMm);
  if (type === 'conduit') {
    const conduit = spec.conduitSizes.find((size) => size.size === sizeKey);
    const diameter = conduit === undefined ? undefined : (conduit.outerDiameterMm ?? conduit.innerDiameterMm);
    if (diameter === undefined) return null;
    const radius = diameter / 2;
    const outline: Vec2[] = Array.from({ length: ROUND_SIDES }, (_, k) => [
      radius * Math.cos((2 * Math.PI * k) / ROUND_SIDES),
      radius * Math.sin((2 * Math.PI * k) / ROUND_SIDES),
    ]);
    return { outline, size: [diameter, diameter] };
  }
  const height = spec.heightMm ?? spec.loadingDepthMm;
  if (widthMm === undefined || height === undefined) return null;
  if (type === 'trunking')
    return {
      outline: [
        [-widthMm / 2, -height / 2],
        [widthMm / 2, -height / 2],
        [widthMm / 2, height / 2],
        [-widthMm / 2, height / 2],
      ],
      size: [widthMm, height],
    };
  return { outline: trayOutline(widthMm, height, SHEET_MM), size: [widthMm, height] };
}

function rectangle(widthMm: number, heightMm: number): { outline: Vec2[]; size: Vec2 } {
  return {
    outline: [
      [-widthMm / 2, -heightMm / 2],
      [widthMm / 2, -heightMm / 2],
      [widthMm / 2, heightMm / 2],
      [-widthMm / 2, heightMm / 2],
    ],
    size: [widthMm, heightMm],
  };
}

function mergeMeshes(meshes: readonly MeshData[]): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of meshes) {
    const offset = positions.length / 3;
    for (const value of mesh.positions) positions.push(value);
    for (const index of mesh.indices) indices.push(index + offset);
  }
  return { positions, indices };
}

function bodyEntity(run: ContainmentRun, id: string, name: string, mesh: MeshData): MeshSolidEntity {
  return {
    id,
    kind: 'mesh',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    layerId: CONTAINMENT_LAYER_ID,
    color: '#a07c2c',
    name,
    tags: ['electrical', `containment:${run.id}`, `containment-type:${run.type}`],
    mesh,
  };
}

/** The display entities of `run` (segments, bends, then reducers; a reducer is drawn with the larger of its two sections: schematic). */
export function runEntities(run: ContainmentRun, spec: ContainmentSpec, geometry: RunGeometry): Entity[] {
  const entities: Entity[] = [];
  const label = `${run.type} ${run.id}`;
  for (const segment of geometry.segments) {
    const section = sectionOf(run, spec, segment.leg);
    if (section === null) return [];
    const mesh = sweepMesh(section.outline, [], segment.bodyFrom as Vec3, segment.bodyTo as Vec3, 0, 1);
    if (mesh !== null) entities.push(bodyEntity(run, `${run.id}/seg-${segment.leg}`, `${label} segment ${segment.leg}`, mesh));
  }
  for (const bend of geometry.bends) {
    const section = sectionOf(run, spec, bend.index - 1);
    if (section === null) return [];
    const pieces: MeshData[] = [];
    for (let k = 0; k + 1 < bend.arc.length; k++) {
      const piece = sweepMesh(section.outline, [], bend.arc[k] as Vec3, bend.arc[k + 1] as Vec3, 0, 1);
      if (piece !== null) pieces.push(piece);
    }
    if (pieces.length > 0)
      entities.push(bodyEntity(run, `${run.id}/bend-${bend.index}`, `${label} bend ${bend.index}`, mergeMeshes(pieces)));
  }
  for (const reducer of geometry.reducers) {
    const larger = sectionOf(run, spec, widerLeg(run, spec, reducer.index));
    if (larger === null) return [];
    const mesh = sweepMesh(larger.outline, [], reducer.from as Vec3, reducer.to as Vec3, 0, 1);
    if (mesh !== null) entities.push(bodyEntity(run, `${run.id}/reducer-${reducer.index}`, `${label} reducer ${reducer.index}`, mesh));
  }
  return entities;
}
