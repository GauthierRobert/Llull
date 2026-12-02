/** Load-time validation of the optional `twin` slice (RV1 RV-M7): ids, source facts, bindings, colour maps, the replay head. */

import { BROKER_HOSTS, COLOUR_PRESETS, TWIN_MAX_BATCHES, TWIN_MAX_BINDING_ENTITIES, TWIN_MAX_TAGS } from '../../model/twin';
import { isRecord } from '../../lib/isRecord';
import { isHexColor } from '../../lib/isHexColor';
import { isReservedKey } from '../../lib/reservedKey';
import { isFiniteNumber } from '../../lib/isFiniteNumber';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const isCount = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');

function idProblem(at: string, id: string, entry: unknown): string | null {
  if (isReservedKey(id) || !ID.test(id)) return `${at}: the id must match ${ID.source} and not be a reserved JavaScript property name`;
  return isRecord(entry) && entry['id'] === id ? null : `${at} must be an object whose id is '${id}'`;
}

function tagStatsProblem(at: string, stats: unknown): string | null {
  if (!isRecord(stats) || typeof stats['tag'] !== 'string' || stats['tag'] === '') return `${at} must be an object with a tag name`;
  if (
    !isCount(stats['count']) ||
    !isFiniteNumber(stats['fromMs']) ||
    !isFiniteNumber(stats['toMs']) ||
    !isFiniteNumber(stats['min']) ||
    !isFiniteNumber(stats['max'])
  )
    return `${at} must carry an integer count and finite fromMs, toMs, min, max`;
  return stats['fromMs'] <= stats['toMs'] && stats['min'] <= stats['max'] ? null : `${at}: fromMs / min must not exceed toMs / max`;
}

function brokerProblem(at: string, broker: unknown): string | null {
  if (!isRecord(broker)) return `${at}.broker must be an object`;
  if (!BROKER_HOSTS.some((host) => host === broker['host']))
    return `${at}.broker.host must be one of ${BROKER_HOSTS.join(', ')} (no cloud brokers)`;
  const port = broker['port'];
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
    return `${at}.broker.port must be an integer in 1..65535`;
  if (!isStrings(broker['topics']) || broker['topics'].length === 0) return `${at}.broker.topics must be a non-empty list of strings`;
  return broker['payload'] === 'number' || broker['payload'] === 'json' ? null : `${at}.broker.payload must be number or json`;
}

function sourceProblem(id: string, entry: unknown): string | null {
  const at = `twin.sources['${id}']`;
  const bad = idProblem(at, id, entry);
  if (bad !== null || !isRecord(entry)) return bad;
  if (typeof entry['name'] !== 'string') return `${at}.name must be a string`;
  if (entry['kind'] !== 'file' && entry['kind'] !== 'broker') return `${at}.kind must be file or broker`;
  if (entry['format'] !== 'csv' && entry['format'] !== 'jsonl') return `${at}.format must be csv or jsonl`;
  const columns = entry['columns'];
  if (!isRecord(columns) || typeof columns['time'] !== 'string') return `${at}.columns.time must be a column name`;
  for (const key of ['tag', 'value'] as const)
    if (columns[key] !== undefined && typeof columns[key] !== 'string') return `${at}.columns.${key} must be a column name`;
  if ((columns['tag'] === undefined) !== (columns['value'] === undefined))
    return `${at}.columns: tag and value are given together or not at all`;
  if (entry['path'] !== undefined && typeof entry['path'] !== 'string') return `${at}.path must be a string`;
  if (entry['kind'] === 'broker' || entry['broker'] !== undefined) {
    const problem = brokerProblem(at, entry['broker']);
    if (problem !== null) return problem;
  }
  const batches = entry['batches'];
  if (!isStrings(batches) || !batches.every((key) => SHA256.test(key))) return `${at}.batches must be a list of 64 lowercase hex keys`;
  if (batches.length > TWIN_MAX_BATCHES) return `${at}.batches lists ${batches.length} keys (limit ${TWIN_MAX_BATCHES})`;
  const tags = entry['tags'];
  if (!Array.isArray(tags) || tags.length > TWIN_MAX_TAGS) return `${at}.tags must be a list of at most ${TWIN_MAX_TAGS} entries`;
  for (const [i, stats] of tags.entries()) {
    const problem = tagStatsProblem(`${at}.tags[${i}]`, stats);
    if (problem !== null) return problem;
  }
  return null;
}

function bindingProblem(id: string, entry: unknown, sources: Record<string, unknown>): string | null {
  const at = `twin.bindings['${id}']`;
  const bad = idProblem(at, id, entry);
  if (bad !== null || !isRecord(entry)) return bad;
  const sourceId = entry['sourceId'];
  if (typeof sourceId !== 'string' || !Object.hasOwn(sources, sourceId)) return `${at}.sourceId must name an entry of twin.sources`;
  if (typeof entry['tag'] !== 'string' || entry['tag'] === '') return `${at}.tag must be a tag name`;
  if (!isStrings(entry['entityIds'])) return `${at}.entityIds must be a list of entity ids`;
  if (entry['entityIds'].length > TWIN_MAX_BINDING_ENTITIES)
    return `${at}.entityIds lists ${entry['entityIds'].length} ids (limit ${TWIN_MAX_BINDING_ENTITIES})`;
  for (const key of ['scale', 'offset'] as const)
    if (entry[key] !== undefined && !isFiniteNumber(entry[key])) return `${at}.${key} must be a finite number`;
  return null;
}

function stopsProblem(at: string, stops: unknown): string | null {
  if (!Array.isArray(stops) || stops.length < 2 || stops.length > 16) return `${at}.stops must list 2..16 stops`;
  let previous = -Infinity;
  for (const stop of stops) {
    if (!isRecord(stop) || !isFiniteNumber(stop['value']) || !isHexColor(stop['colour']))
      return `${at}.stops entries must be { value: number, colour: #rrggbb }`;
    if (stop['value'] <= previous) return `${at}.stops must have strictly ascending values`;
    previous = stop['value'];
  }
  return null;
}

function colourMapProblem(id: string, entry: unknown, bindings: Record<string, unknown>): string | null {
  const at = `twin.colourMaps['${id}']`;
  const bad = idProblem(at, id, entry);
  if (bad !== null || !isRecord(entry)) return bad;
  if (typeof entry['name'] !== 'string') return `${at}.name must be a string`;
  const ids = entry['bindingIds'];
  if (ids !== undefined && !(isStrings(ids) && ids.every((bindingId) => Object.hasOwn(bindings, bindingId))))
    return `${at}.bindingIds must name entries of twin.bindings`;
  if (entry['interpolation'] !== 'sample_hold' && entry['interpolation'] !== 'linear')
    return `${at}.interpolation must be sample_hold or linear`;
  if (entry['staleAfterS'] !== undefined && !(isFiniteNumber(entry['staleAfterS']) && entry['staleAfterS'] > 0))
    return `${at}.staleAfterS must be a positive number`;
  if (!isHexColor(entry['staleColour']) || !isHexColor(entry['noDataColour'])) return `${at}.staleColour and noDataColour must be #rrggbb`;
  if (entry['stops'] !== undefined)
    return entry['preset'] === undefined ? stopsProblem(at, entry['stops']) : `${at} has both stops and a preset`;
  if (!COLOUR_PRESETS.some((preset) => preset === entry['preset'])) return `${at} needs stops or a preset (${COLOUR_PRESETS.join(', ')})`;
  return isFiniteNumber(entry['min']) && isFiniteNumber(entry['max']) && entry['min'] < entry['max'] ? null : `${at}.min must be below max`;
}

function playbackProblem(playback: unknown): string | null {
  if (!isRecord(playback)) return 'twin.playback must be an object';
  const { fromMs, toMs, atMs, speed } = playback;
  if (!isFiniteNumber(fromMs) || !isFiniteNumber(toMs) || !isFiniteNumber(atMs) || !isFiniteNumber(speed))
    return 'twin.playback must hold finite fromMs, toMs, atMs and speed';
  if (!(fromMs < toMs) || atMs < fromMs || atMs > toMs) return 'twin.playback needs fromMs < toMs and atMs inside the range';
  return speed > 0 ? null : 'twin.playback.speed must be positive';
}

function recordProblems(table: unknown, name: string, check: (id: string, entry: unknown) => string | null): string[] {
  if (!isRecord(table)) return [`twin.${name} must be an object keyed by id`];
  return Object.entries(table).flatMap(([id, entry]) => {
    const problem = check(id, entry);
    return problem === null ? [] : [problem];
  });
}

/** Problems of the optional `twin` field of a raw document (absent is valid). */
export function twinProblems(doc: Record<string, unknown>): string[] {
  const twin = doc['twin'];
  if (twin === undefined) return [];
  if (!isRecord(twin)) return ['twin must be an object'];
  const sources = isRecord(twin['sources']) ? twin['sources'] : {};
  const bindings = isRecord(twin['bindings']) ? twin['bindings'] : {};
  const problems = [
    ...recordProblems(twin['sources'], 'sources', sourceProblem),
    ...recordProblems(twin['bindings'], 'bindings', (id, entry) => bindingProblem(id, entry, sources)),
    ...recordProblems(twin['colourMaps'], 'colourMaps', (id, entry) => colourMapProblem(id, entry, bindings)),
  ];
  const active = twin['activeColourMapId'];
  if (active !== undefined && !(typeof active === 'string' && isRecord(twin['colourMaps']) && Object.hasOwn(twin['colourMaps'], active)))
    problems.push('twin.activeColourMapId must name an entry of twin.colourMaps');
  if (twin['playback'] !== undefined) {
    const problem = playbackProblem(twin['playback']);
    if (problem !== null) problems.push(problem);
  }
  return problems;
}
