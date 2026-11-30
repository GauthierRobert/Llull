/** Load-time validation of the optional `links` / `linkOrder` slice and of `Component.linkId` (RV1 RV-M5): ids, references, source facts, overrides, tiles. */

import { isRecord } from '../../lib/isRecord';
import { appendAll } from '../../lib/appendAll';
import { isReservedKey } from '../../lib/reservedKey';
import { DOCUMENT_UNITS } from '../../model/types';
import { appearanceShapeProblem, appearanceTextureProblems } from './appearanceValidation';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const isCount = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isFiniteVec3 = (value: unknown): boolean =>
  Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number' && Number.isFinite(n));

function sourceProblem(at: string, source: unknown): string | null {
  if (!isRecord(source)) return `${at}.source must be an object`;
  if (typeof source['path'] !== 'string') return `${at}.source.path must be a string`;
  if (typeof source['key'] !== 'string' || !SHA256.test(source['key'])) return `${at}.source.key must be 64 lowercase hex characters`;
  if (!DOCUMENT_UNITS.some((unit) => unit === source['units'])) return `${at}.source.units must be one of ${DOCUMENT_UNITS.join(', ')}`;
  if (!isCount(source['entities']) || !isCount(source['triangles']))
    return `${at}.source.entities and triangles must be non-negative integers`;
  return null;
}

function overridesProblem(
  at: string,
  overrides: unknown,
  mainEntities: Record<string, unknown>,
  textures: Record<string, unknown>,
): string | null {
  if (!isRecord(overrides)) return `${at}.overrides must be an object`;
  if (typeof overrides['visible'] !== 'boolean') return `${at}.overrides.visible must be a boolean`;
  const appearance = overrides['appearance'];
  if (appearance !== undefined) {
    const problem =
      appearanceShapeProblem(`${at}.overrides.appearance`, appearance) ??
      appearanceTextureProblems(`${at}.overrides.appearance`, appearance, textures)[0] ??
      null;
    if (problem !== null) return problem;
  }
  const hidden = overrides['hiddenEntityIds'];
  if (hidden === undefined) return null;
  if (!(Array.isArray(hidden) && hidden.every((id) => typeof id === 'string')))
    return `${at}.overrides.hiddenEntityIds must be a list of entity ids`;
  const stray = hidden.find((id) => !Object.hasOwn(mainEntities, id as string));
  return stray === undefined ? null : `${at}.overrides.hiddenEntityIds: '${String(stray)}' is not an entity of the link's main component`;
}

function tilesProblem(at: string, tiles: unknown): string | null {
  if (tiles === undefined) return null;
  if (!isRecord(tiles) || typeof tiles['key'] !== 'string' || !SHA256.test(tiles['key']))
    return `${at}.tiles.key must be 64 lowercase hex characters`;
  const bounds = tiles['bounds'];
  if (!isCount(tiles['tiles']) || !isCount(tiles['levels']) || !isCount(tiles['triangles']) || typeof tiles['rootError'] !== 'number')
    return `${at}.tiles must carry integer tiles, levels, triangles and a numeric rootError`;
  if (!isRecord(bounds) || !isFiniteVec3(bounds['min']) || !isFiniteVec3(bounds['max']))
    return `${at}.tiles.bounds must hold finite min and max`;
  if (tiles['memberChannel'] !== undefined && tiles['memberChannel'] !== true) return `${at}.tiles.memberChannel must be true when present`;
  return null;
}

function linkProblem(id: string, entry: unknown, doc: Record<string, unknown>, claimed: Set<string>): string | null {
  const at = `links['${id}']`;
  if (isReservedKey(id) || !ID.test(id)) return `${at}: the id must match ${ID.source} and not be a reserved JavaScript property name`;
  if (!isRecord(entry) || entry['id'] !== id) return `${at} must be an object whose id is '${id}'`;
  if (typeof entry['name'] !== 'string') return `${at}.name must be a string`;
  const components = isRecord(doc['components']) ? doc['components'] : {};
  const entities = isRecord(doc['entities']) ? doc['entities'] : {};
  const componentId = entry['componentId'];
  const component = typeof componentId === 'string' && Object.hasOwn(components, componentId) ? components[componentId] : undefined;
  if (!isRecord(component) || component['linkId'] !== id) return `${at}.componentId must name a component whose linkId is '${id}'`;
  const instanceId = entry['instanceId'];
  const instance = typeof instanceId === 'string' && Object.hasOwn(entities, instanceId) ? entities[instanceId] : undefined;
  if (!isRecord(instance) || instance['kind'] !== 'instance' || instance['componentId'] !== componentId)
    return `${at}.instanceId must name an instance entity of component '${String(componentId)}'`;
  for (const claim of [`component '${String(componentId)}'`, `instance '${String(instanceId)}'`]) {
    if (claimed.has(claim)) return `${at} claims ${claim}, which another link already owns`;
    claimed.add(claim);
  }
  const appearance = isRecord(doc['appearance']) && isRecord(doc['appearance']['textures']) ? doc['appearance']['textures'] : {};
  const mainEntities = isRecord(component['entities']) ? component['entities'] : {};
  return (
    sourceProblem(at, entry['source']) ??
    overridesProblem(at, entry['overrides'], mainEntities, appearance) ??
    tilesProblem(at, entry['tiles'])
  );
}

function orphanComponentProblems(links: Record<string, unknown>, doc: Record<string, unknown>): string[] {
  if (!isRecord(doc['components'])) return [];
  return Object.entries(doc['components']).flatMap(([id, component]) => {
    const linkId = isRecord(component) ? component['linkId'] : undefined;
    if (linkId === undefined) return [];
    return typeof linkId === 'string' && Object.hasOwn(links, linkId) ? [] : [`components['${id}'].linkId must name an entry of links`];
  });
}

/** Problems of the optional `links` / `linkOrder` fields and the `linkId` of every component of a raw document (absent is valid). */
export function linkProblems(doc: Record<string, unknown>): string[] {
  const links = doc['links'];
  if (links !== undefined && !isRecord(links)) return ['links must be an object keyed by link id'];
  const order = doc['linkOrder'];
  const known = links ?? {};
  const problems: string[] = [];
  if (order !== undefined) {
    const keys = Object.keys(known);
    if (!Array.isArray(order) || order.length !== keys.length || !order.every((id) => typeof id === 'string' && keys.includes(id)))
      problems.push('linkOrder must list every id of links exactly once');
  }
  const claimed = new Set<string>();
  for (const [id, entry] of Object.entries(known)) {
    const problem = linkProblem(id, entry, doc, claimed);
    if (problem !== null) problems.push(problem);
  }
  appendAll(problems, orphanComponentProblems(known, doc));
  return problems;
}
