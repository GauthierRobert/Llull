/** The time-history requests of an explicit case as job data (`timeHistories` of job.json, solver crates/llull-explicit/src/history.rs) and their units. */

import { SHELL_PART_QUANTITIES, type ExplicitSpec } from '@core/model/explicit';
import { locate } from './constraints';
import type { ExplicitMesh } from './mesh';

export interface JobTimeHistory {
  /** Id `th-<step>.<k>` of the request. */
  readonly id: string;
  readonly name: string;
  readonly kind: 'node' | 'part' | 'element' | 'rigid_wall' | 'contact';
  /** kind node: mesh node indices. */
  readonly nodes?: readonly number[];
  /** kind part: index in the sorted part ids (the `elementPart` value). */
  readonly part?: number;
  /** kind element: 0-based indices among the part's shells, in mesh order. */
  readonly elements?: readonly number[];
  /** kind rigid_wall: index into the job walls. */
  readonly wall?: number;
  /** kind contact: index into the job contacts. */
  readonly contact?: number;
  readonly quantities: readonly string[];
  /** Seconds; absent = the controls' history interval. */
  readonly interval?: number;
}

interface Refusal {
  readonly code: string;
  readonly message: string;
  readonly ids: readonly string[];
}

/** Unit of one recorded quantity in the case unit system (`length`, `stress` and `energy` are the case units). */
export function historyUnit(
  quantity: string,
  units: { readonly length: string; readonly stress: string; readonly energy: string; readonly force: string },
): string {
  const mass = units.length === 'mm' ? 't' : 'kg';
  switch (quantity) {
    case 'displacement':
      return units.length;
    case 'velocity':
      return `${units.length}/s`;
    case 'acceleration':
      return `${units.length}/s^2`;
    case 'mass':
      return mass;
    case 'momentum':
    case 'normal_impulse':
      return `${units.force}*s`;
    case 'normal_force':
    case 'bending_moment_max':
    case 'bending_moment':
      return units.force;
    case 'von_mises_max':
    case 'von_mises':
      return units.stress;
    case 'plastic_strain_max':
    case 'plastic_strain':
      return '-';
    case 'membrane_resultant_max':
    case 'membrane_force':
      return `${units.force}/${units.length}`;
    default:
      return units.energy;
  }
}

/**
 * The requests resolved to mesh nodes, part and wall indices, in request order.
 * @failure a node target that does not resolve, a vanished part / wall / contact, or a shell-only quantity on a solid part -> EXP_TIME_HISTORY_INVALID
 */
export function jobTimeHistories(
  spec: ExplicitSpec,
  mesh: ExplicitMesh,
  partIds: readonly string[],
  toCase: number,
): readonly JobTimeHistory[] | Refusal {
  const resolved: JobTimeHistory[] = [];
  for (const id of spec.timeHistoryOrder ?? []) {
    const history = spec.timeHistories?.[id];
    if (history === undefined) continue;
    const refuse = (message: string): Refusal => ({
      code: 'EXP_TIME_HISTORY_INVALID',
      message: `time history '${history.name}': ${message}`,
      ids: [id],
    });
    const base = {
      id,
      name: history.name,
      kind: history.kind,
      quantities: history.quantities,
      ...(history.intervalS !== undefined ? { interval: history.intervalS } : {}),
    };
    if (history.kind === 'rigid_wall') {
      const wall = spec.rigidWallOrder.indexOf(history.wallId ?? '');
      if (wall < 0) return refuse(`rigid wall '${history.wallId}' is not in the case`);
      resolved.push({ ...base, wall });
    } else if (history.kind === 'contact') {
      const contact = (spec.contactOrder ?? []).indexOf(history.contactId ?? '');
      if (contact < 0) return refuse(`contact '${history.contactId}' is not in the case`);
      resolved.push({ ...base, contact });
    } else if (history.kind === 'element') {
      const entityId = history.target?.entityId ?? '';
      if (!Object.hasOwn(spec.shells ?? {}, entityId)) return refuse(`'${entityId}' is not meshed as shells`);
      const part = partIds.indexOf(entityId);
      if (part < 0) return refuse(`'${entityId}' is no longer a part of the case`);
      const elements = history.elementIds ?? [];
      const shellCount = mesh.elementPart.slice(mesh.hex8.length / 8 + mesh.tet4.length / 4).filter((owner) => owner === entityId).length;
      const outside = elements.find((element) => element >= shellCount);
      if (outside !== undefined) return refuse(`element ${outside} is outside the ${shellCount} shells of '${entityId}'`);
      resolved.push({ ...base, part, elements });
    } else if (history.kind === 'part') {
      const entityId = history.target?.entityId ?? '';
      const shellOnly = history.quantities.find((quantity) => (SHELL_PART_QUANTITIES as readonly string[]).includes(quantity));
      if (shellOnly !== undefined && !Object.hasOwn(spec.shells ?? {}, entityId))
        return refuse(`'${shellOnly}' needs a part meshed as shells ('${entityId}' is a solid part)`);
      const part = partIds.indexOf(entityId);
      if (part < 0) return refuse(`'${entityId}' is no longer a part of the case`);
      resolved.push({ ...base, part });
    } else {
      if (history.target === undefined) return refuse('no target');
      const located = locate(mesh, history.target, toCase);
      if (typeof located === 'string') return refuse(located);
      if (located.nodes.length === 0) return refuse('the target selects no node');
      resolved.push({ ...base, nodes: located.nodes });
    }
  }
  return resolved;
}
