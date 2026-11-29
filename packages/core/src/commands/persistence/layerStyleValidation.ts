/** Load-time checks of the EN11 line-style fields: layer / entity linetype + lineweight, layer filters, per-view layer overrides. */

import { isRecord } from '../../lib/isRecord';
import { isHexColor } from '../../lib/isHexColor';
import { isLinetypeName, isLinetypeScale, isLineweightMm, LINETYPE_NAMES, LINEWEIGHTS_MM } from '../../model/layerStyle';

const MAX_PATTERN_LENGTH = 200;

/** Problems of the `linetype` / `lineweight` fields of `record`, labelled `where`. */
function styleFieldProblems(record: Record<string, unknown>, where: string): string[] {
  const { linetype, lineweight } = record;
  return [
    ...(linetype !== undefined && !isLinetypeName(linetype) ? [`${where}: linetype must be ${LINETYPE_NAMES.join(' | ')}`] : []),
    ...(lineweight !== undefined && !isLineweightMm(lineweight)
      ? [`${where}: lineweight must be one of ${LINEWEIGHTS_MM.join(', ')} (mm)`]
      : []),
  ];
}

function layerProblems(layers: Record<string, unknown>): string[] {
  return Object.entries(layers).flatMap(([id, layer]) => {
    if (!isRecord(layer)) return [];
    const where = `layer '${id}'`;
    const { linetypeScale, plot, color } = layer;
    return [
      ...styleFieldProblems(layer, where),
      ...(linetypeScale !== undefined && !isLinetypeScale(linetypeScale) ? [`${where}: linetypeScale must be a number 0.001..1000`] : []),
      ...(plot !== undefined && typeof plot !== 'boolean' ? [`${where}: plot must be a boolean`] : []),
      ...(color !== undefined && !isHexColor(color) ? [`${where}: color must be a #rrggbb hex string`] : []),
    ];
  });
}

function filterProblems(filters: unknown, layers: Record<string, unknown>): string[] {
  if (filters === undefined) return [];
  if (!isRecord(filters)) return ['layerFilters must be an object keyed by filter id'];
  return Object.entries(filters).flatMap(([id, filter]) => {
    const where = `layerFilter '${id}'`;
    if (!isRecord(filter) || filter['id'] !== id || typeof filter['name'] !== 'string')
      return [`${where}: needs id (matching its key) and a string name`];
    if (filter['kind'] === 'group') {
      const ids = filter['layerIds'];
      if (!Array.isArray(ids) || !ids.every((layerId) => typeof layerId === 'string'))
        return [`${where}: layerIds must be an array of strings`];
      return (ids as string[])
        .filter((layerId) => !Object.hasOwn(layers, layerId))
        .map((layerId) => `${where}: layerId '${layerId}' does not reference a known layer`);
    }
    if (filter['kind'] !== 'property') return [`${where}: kind must be property | group`];
    const { namePattern, color, visible, locked } = filter;
    return [
      ...(namePattern !== undefined && !(typeof namePattern === 'string' && namePattern.length <= MAX_PATTERN_LENGTH)
        ? [`${where}: namePattern must be a string of at most ${MAX_PATTERN_LENGTH} characters`]
        : []),
      ...(color !== undefined && !isHexColor(color) ? [`${where}: color must be a #rrggbb hex string`] : []),
      ...(visible !== undefined && typeof visible !== 'boolean' ? [`${where}: visible must be a boolean`] : []),
      ...(locked !== undefined && typeof locked !== 'boolean' ? [`${where}: locked must be a boolean`] : []),
    ];
  });
}

function overrideProblems(drawings: unknown, layers: Record<string, unknown>): string[] {
  const sheets = isRecord(drawings) && isRecord(drawings['sheets']) ? Object.values(drawings['sheets']) : [];
  return sheets.flatMap((sheet) =>
    (isRecord(sheet) && Array.isArray(sheet['views']) ? (sheet['views'] as unknown[]) : []).flatMap((view) => {
      if (!isRecord(view) || view['layerOverrides'] === undefined) return [];
      const [viewId, overrides] = [String(view['id']), view['layerOverrides']];
      if (!isRecord(overrides)) return [`view '${viewId}': layerOverrides must be an object keyed by layer id`];
      return Object.entries(overrides).flatMap(([layerId, override]) => {
        const where = `view '${viewId}' layerOverrides['${layerId}']`;
        if (!Object.hasOwn(layers, layerId)) return [`${where}: does not reference a known layer`];
        if (!isRecord(override)) return [`${where}: must be an object`];
        const { visible, color } = override;
        return [
          ...styleFieldProblems(override, where),
          ...(visible !== undefined && typeof visible !== 'boolean' ? [`${where}: visible must be a boolean`] : []),
          ...(color !== undefined && !isHexColor(color) ? [`${where}: color must be a #rrggbb hex string`] : []),
        ];
      });
    }),
  );
}

/** Errors of the line-style fields of a raw document record. */
export function layerStyleProblems(doc: Record<string, unknown>): string[] {
  const layers = isRecord(doc['layers']) ? doc['layers'] : {};
  const entities = isRecord(doc['entities']) ? doc['entities'] : {};
  return [
    ...layerProblems(layers),
    ...Object.entries(entities).flatMap(([id, entity]) => (isRecord(entity) ? styleFieldProblems(entity, `entity ${id}`) : [])),
    ...filterProblems(doc['layerFilters'], layers),
    ...overrideProblems(doc['drawings'], layers),
  ];
}
