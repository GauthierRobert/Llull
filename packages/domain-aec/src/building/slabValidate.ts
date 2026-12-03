/** Load validation of slab composition (type, layers) and boundary edges: the same bounds the commands enforce (slabLayers.ts, slabBoundaryDerive.ts). */

import { isFiniteNumber } from '@lib/isFiniteNumber';
import { isRecord } from '@lib/isRecord';
import { isVec2 } from './model';
import { SLAB_TYPE_MAX_LENGTH, parseSlabLayers } from './elements/slabLayers';
import { SLAB_EDGES_MAX, SLAB_EDGES_MIN, SLAB_EDGE_OFFSET_MAX } from './elements/slabBoundaryDerive';

type Fields = Record<string, unknown>;

function edgeProblem(edge: unknown): string | null {
  if (!isRecord(edge)) return 'is not an object';
  const offset = edge['offset'];
  if (!isFiniteNumber(offset) || Math.abs(offset) > SLAB_EDGE_OFFSET_MAX) return 'needs a finite offset';
  if (edge['kind'] === 'grid') return typeof edge['gridId'] === 'string' ? null : 'needs a gridId';
  if (edge['kind'] === 'member') return typeof edge['memberId'] === 'string' ? null : 'needs a memberId';
  if (edge['kind'] === 'line') return isVec2(edge['start']) && isVec2(edge['end']) ? null : 'needs start and end [x, y]';
  return "kind must be 'grid', 'member' or 'line'";
}

/** @returns the messages for a slab's `slabType`, `layers` (sum = thickness) and `edges` (one per boundary vertex) */
export function slabCompositionErrors(key: string, element: Fields): string[] {
  const errors: string[] = [];
  const type = element['slabType'];
  if (type !== undefined && !(typeof type === 'string' && type.length <= SLAB_TYPE_MAX_LENGTH))
    errors.push(`building element ${key}: slabType must be text of at most ${SLAB_TYPE_MAX_LENGTH} characters`);
  const rawLayers = element['layers'];
  if (rawLayers !== undefined) {
    const layers = parseSlabLayers(rawLayers);
    const thickness = element['thickness'];
    if (typeof layers === 'string') errors.push(`building element ${key}: ${layers}`);
    else if (!(rawLayers as unknown[]).every((layer) => isRecord(layer) && typeof layer['function'] === 'string'))
      errors.push(`building element ${key}: every stored layer needs a function`);
    else {
      const total = layers.reduce((sum, layer) => sum + layer.thickness, 0);
      if (typeof thickness === 'number' && Math.abs(total - thickness) > 1e-6 * Math.max(1, thickness))
        errors.push(`building element ${key}: layer thicknesses must add up to the slab thickness`);
    }
  }
  const edges = element['edges'];
  if (edges !== undefined) {
    const boundary = element['boundary'];
    if (!Array.isArray(edges) || edges.length < SLAB_EDGES_MIN || edges.length > SLAB_EDGES_MAX)
      errors.push(`building element ${key}: edges must be ${SLAB_EDGES_MIN}-${SLAB_EDGES_MAX} boundary edges`);
    else {
      edges.forEach((edge, index) => {
        const problem = edgeProblem(edge);
        if (problem !== null) errors.push(`building element ${key}: edges[${index}] ${problem}`);
      });
      if (Array.isArray(boundary) && boundary.length !== edges.length)
        errors.push(`building element ${key}: edges must have one entry per boundary vertex`);
    }
  }
  return errors;
}
