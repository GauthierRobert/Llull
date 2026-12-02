/**
 * Display bodies of a duct run (L8): one read-only mesh per straight segment, elbow, inline component and air terminal (ids `<runId>/seg-<leg>`,
 * `<runId>/elbow-<corner>`, `<runId>/comp-<id>`, `<runId>/term-<id>`). An unsized (`auto`) run is drawn with the smallest spec size of its shape (display only;
 * no clash body until size_ducts).
 */

import type { Entity, MeshData, MeshSolidEntity, Vec2 } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, scale3 } from '@lib/vec3';
import { sweepMesh } from '../../../shared/mesh';
import { sectionSize } from '../flow/section';
import type { AirTerminal, DuctRun, DuctSection, HvacComponent, HvacSpec } from '../model';
import { pointAlong, type DuctGeometry } from './geometry';

const HVAC_LAYER_ID = 'layer-hvac-ductwork';
export const HVAC_LAYER_COLORS: ReadonlyMap<string, string> = new Map([[HVAC_LAYER_ID, '#7da7c7']]);

const ROUND_SIDES = 24;
/** Inline components are drawn this much larger than the duct, and terminals as a plate of this size relative to it (display proportions). */
const COMPONENT_SCALE = 1.2;
const TERMINAL_PLATE = 1.5;
const TERMINAL_DEPTH_MM = 60;

/** Outline of `section` in the sweep frame (x across, y up), mm. */
export function sectionOutline(section: DuctSection): Vec2[] {
  if (section.shape === 'rect') {
    const [w, h] = [section.widthMm / 2, section.depthMm / 2];
    return [
      [-w, -h],
      [w, -h],
      [w, h],
      [-w, h],
    ];
  }
  const radius = (section.shape === 'round' ? section.diameterMm : section.minorMm) / 2;
  const half = section.shape === 'round' ? 0 : (section.majorMm - section.minorMm) / 2;
  const sides = ROUND_SIDES / 2;
  const arc = (cx: number, from: number): Vec2[] =>
    Array.from({ length: sides + 1 }, (_, k) => {
      const phi = from + (Math.PI * k) / sides;
      return [cx + radius * Math.cos(phi), radius * Math.sin(phi)];
    });
  if (half === 0)
    return Array.from({ length: ROUND_SIDES }, (_, k) => [
      radius * Math.cos((2 * Math.PI * k) / ROUND_SIDES),
      radius * Math.sin((2 * Math.PI * k) / ROUND_SIDES),
    ]);
  return [...arc(half, -Math.PI / 2), ...arc(-half, Math.PI / 2)];
}

/** The section a run is drawn with: its own, or the smallest spec size of its shape while unsized. */
export function displaySection(run: Pick<DuctRun, 'section' | 'shape'>, spec: HvacSpec): DuctSection | null {
  if (run.section !== 'auto') return run.section;
  if (run.shape === 'round') return spec.roundSizesMm[0] === undefined ? null : { shape: 'round', diameterMm: spec.roundSizesMm[0] };
  if (run.shape === 'rect') {
    const [w, d] = [spec.rectWidthsMm[0], spec.rectDepthsMm[0]];
    return w === undefined || d === undefined ? null : { shape: 'rect', widthMm: w, depthMm: d };
  }
  const oval = spec.flatOvalSizes[0];
  return oval === undefined ? null : { shape: 'flat_oval', ...oval };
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

function body(run: DuctRun, id: string, name: string, mesh: MeshData, kind: string): MeshSolidEntity {
  return {
    id,
    kind: 'mesh',
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    layerId: HVAC_LAYER_ID,
    color: kind === 'terminal' ? '#e8eef3' : kind === 'component' ? '#4f7da3' : '#7da7c7',
    name,
    tags: ['hvac', `duct-run:${run.id}`, `hvac-system:${run.systemId}`, `hvac-part:${kind}`],
    mesh,
  };
}

const scaled = (outline: readonly Vec2[], factor: number): Vec2[] => outline.map(([x, y]) => [x * factor, y * factor]);

/** Display entities of `run` with its components and terminals. */
export function runEntities(
  run: DuctRun,
  section: DuctSection,
  geometry: DuctGeometry,
  components: readonly HvacComponent[],
  terminals: readonly AirTerminal[],
): Entity[] {
  const outline = sectionOutline(section);
  const label = `duct ${run.id}`;
  const entities: Entity[] = [];
  for (const segment of geometry.segments) {
    const mesh = sweepMesh(outline, [], segment.bodyFrom, segment.bodyTo, 0, 1);
    if (mesh !== null) entities.push(body(run, `${run.id}/seg-${segment.leg}`, `${label} segment ${segment.leg}`, mesh, 'segment'));
  }
  for (const elbow of geometry.elbows) {
    const pieces: MeshData[] = [];
    for (let k = 0; k + 1 < elbow.arc.length; k++) {
      const piece = sweepMesh(outline, [], elbow.arc[k] as Vec3, elbow.arc[k + 1] as Vec3, 0, 1);
      if (piece !== null) pieces.push(piece);
    }
    if (pieces.length > 0)
      entities.push(body(run, `${run.id}/elbow-${elbow.index}`, `${label} elbow ${elbow.index}`, mergeMeshes(pieces), 'elbow'));
  }
  for (const component of components) {
    const centre = pointAlong(geometry, component.atMm);
    const half = scale3(centre.direction, component.lengthMm / 2);
    const mesh = sweepMesh(scaled(outline, COMPONENT_SCALE), [], add3(centre.point, scale3(half, -1)), add3(centre.point, half), 0, 1);
    if (mesh !== null) entities.push(body(run, `${run.id}/comp-${component.id}`, `${component.type} ${component.id}`, mesh, 'component'));
  }
  const [across, up] = sectionSize(section);
  for (const terminal of terminals) {
    const at = pointAlong(geometry, terminal.atMm);
    const plate = Math.max(across, up) * TERMINAL_PLATE;
    const square: Vec2[] = [
      [-plate / 2, -plate / 2],
      [plate / 2, -plate / 2],
      [plate / 2, plate / 2],
      [-plate / 2, plate / 2],
    ];
    const end = terminal.atMm >= geometry.lengthMm - 1e-6;
    const axis: Vec3 = end ? at.direction : [0, 0, -1];
    const base = end ? at.point : add3(at.point, [0, 0, -up / 2]);
    const mesh = sweepMesh(square, [], base, add3(base, scale3(axis, TERMINAL_DEPTH_MM)), 0, 1);
    if (mesh !== null) entities.push(body(run, `${run.id}/term-${terminal.id}`, `${terminal.type} ${terminal.id}`, mesh, 'terminal'));
  }
  return entities;
}
