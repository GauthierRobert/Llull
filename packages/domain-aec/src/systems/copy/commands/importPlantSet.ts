/** `import_plant_set` (S3P-PRJ-06): copy a plant set from a package file of another document into this one. */

import { execute } from '@core/commands/registry';
import { defineCommand, looseVec2, looseVec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { getElectrical } from '../../electrical/model';
import { getHvac } from '../../hvac/model';
import { getSupports } from '../../supports/model';
import { requirementsOf } from './exportPlantSet';
import { refuseCopy } from '../codes';
import { runCopy } from '../engine';
import { transformOf, type TransformSpec } from '../transform';
import { MAX_MAP_ENTRIES, refusal, resultOf, specMapParam, tagMapParam } from './shared';

/** 24 MB of package text: a document of a very large plant set; refused up front beyond it. */
const MAX_PACKAGE_CHARS = 24_000_000;

/** The source document read from the package text, or the reason it is not a package. */
function readPackage(doc: CadDocument, json: string, ctx: Parameters<typeof execute>[3]): CadDocument | string {
  if (json.length > MAX_PACKAGE_CHARS) return `the package is larger than ${MAX_PACKAGE_CHARS} characters`;
  const probe: CadDocument = { ...doc, entities: {}, order: [] };
  const loaded = execute(probe, 'load_document', { json }, ctx);
  // an unreadable package leaves load_document a no-op that returns its input: that is not a package
  if (loaded.rejected === true || loaded.document === probe || loaded.document === undefined) return loaded.summary;
  return loaded.document;
}

/** The package with its levels replaced by the target's (matched by elevation), or the elevations the target lacks. */
function onTargetLevels(source: CadDocument, target: CadDocument): CadDocument | { readonly missing: number[] } {
  const wanted = getBuilding(source);
  const have = getBuilding(target);
  const map = new Map<string, string>();
  const missing: number[] = [];
  for (const id of wanted.levelOrder) {
    const level = wanted.levels[id];
    const match = have.levelOrder.find(
      (candidate) => Math.abs((have.levels[candidate]?.elevation ?? Number.NaN) - (level?.elevation ?? Number.NaN)) <= 1e-6,
    );
    if (match === undefined) missing.push(level === undefined ? Number.NaN : level.elevation);
    else map.set(id, match);
  }
  const usedMissing = missing.filter((elevation) =>
    Object.values(wanted.elements).some((element) => 'levelId' in element && wanted.levels[element.levelId]?.elevation === elevation),
  );
  if (usedMissing.length > 0) return { missing: usedMissing };
  const elements = Object.fromEntries(
    Object.entries(wanted.elements).map(([id, element]) => [
      id,
      'levelId' in element ? { ...element, levelId: map.get(element.levelId) ?? element.levelId } : element,
    ]),
  );
  return { ...source, building: { ...have, elements, elementOrder: wanted.elementOrder, counters: wanted.counters } } as CadDocument;
}

/**
 * @affects creates the package's objects in this document (as copy_objects_with_relationships would, with new ids); the package is not kept
 * @invariant the package text is loaded like a document file (every plugin validates it); levels are matched by elevation and pipe specs by id, else CPY_PACKAGE_MISSING; units must agree; tags are kept unless taken (then counted on or from tagMap)
 * @failure not a package / invalid document -> CPY_PACKAGE_INVALID; missing level / spec / other units -> CPY_PACKAGE_MISSING; a run that does not derive -> CPY_COPY_FAILED; document unchanged
 */
export const importPlantSet = defineCommand({
  name: 'import_plant_set',
  description:
    'Copy a plant set from a package file (export_plant_set of another document) into this document, with new ids and relationships re-targeted: the same behaviours as copy_objects_with_relationships, optionally moved by offset / rotated about rotationCentre. ' +
    'json = the package file text (a llull document). The package is loaded and validated like a document file; its levels are matched to this document by elevation, its pipe specs by id (specMap renames them) and the units must be the same, otherwise CPY_PACKAGE_MISSING names what is missing. ' +
    'Tags are kept; a tag already used here is counted on (P-101 -> P-102) or taken from tagMap. Returns data as copy_objects_with_relationships (created, mapping, newTags, openConnections: connections the package set had that cannot exist here, warnings). ' +
    'Refusals: CPY_PACKAGE_INVALID, CPY_PACKAGE_MISSING, CPY_TRANSFORM_INVALID, CPY_TAG_INVALID, CPY_COPY_FAILED, CPY_NOTHING_COPIED, CPY_SET_TOO_LARGE (more than 5000 objects in the closed set).',
  params: z.object({
    json: z.string().min(2).describe('The package file text written by export_plant_set (data.files[0].content).'),
    offset: looseVec3('Translation [dx, dy, dz] applied to the imported set; [dx, dy] means dz = 0. Default [0, 0, 0].').optional(),
    rotationDeg: z
      .number()
      .optional()
      .describe('Rotation about a vertical axis through rotationCentre, degrees counter-clockwise, before the offset. Default 0.'),
    rotationCentre: looseVec2('Plan point [x, y] the rotation turns about. Default [0, 0].').optional(),
    tagMap: tagMapParam,
    specMap: specMapParam,
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, paths: string[] = []): CommandResult =>
      refuseCopy(doc, 'import_plant_set', code, message, [], paths);
    const read = readPackage(doc, params.json, ctx);
    if (typeof read === 'string') return fail('CPY_PACKAGE_INVALID', read, ['json']);
    if (read.units !== doc.units)
      return fail('CPY_PACKAGE_MISSING', `the package is in ${read.units}, this document in ${doc.units}`, ['json']);
    const need = requirementsOf(read);
    const specMap = params.specMap ?? {};
    const missing = [
      ...need.specs.map((id) => ({
        label: 'pipe spec',
        id: specMap[id] ?? id,
        has: doc.plant?.spec?.specs !== undefined && Object.hasOwn(doc.plant.spec.specs, specMap[id] ?? id),
      })),
      ...need.hvacSpecs.map((id) => ({ label: 'HVAC spec', id, has: Object.hasOwn(getHvac(doc).specs, id) })),
      ...need.hvacSystems.map((id) => ({ label: 'HVAC system', id, has: Object.hasOwn(getHvac(doc).systems, id) })),
      ...need.electricalSpecs.map((id) => ({ label: 'containment spec', id, has: Object.hasOwn(getElectrical(doc).specs, id) })),
      ...need.supportAssemblies.map((id) => ({ label: 'support assembly', id, has: Object.hasOwn(getSupports(doc).assemblies, id) })),
      ...need.supportComponentTypes.map((id) => ({
        label: 'support component type',
        id,
        has: getSupports(doc).catalogOrder.some((catalog) => getSupports(doc).catalogs[catalog]?.components.some((row) => row.type === id)),
      })),
    ].filter((item) => !item.has);
    if (missing.length > 0)
      return fail(
        'CPY_PACKAGE_MISSING',
        `${missing.map((item) => `${item.label} ${item.id}`).join(', ')} not in this document (import them first; specMap renames pipe specs)`,
        ['specMap'],
      );
    const mapped = onTargetLevels(read, doc);
    if ('missing' in mapped)
      return fail('CPY_PACKAGE_MISSING', `no level at elevation ${mapped.missing.join(', ')} in this document (add_level)`, ['json']);
    const given = (params.offset ?? [0, 0, 0]) as readonly number[];
    const offset: [number, number, number] = [given[0] as number, given[1] as number, given.length === 2 ? 0 : (given[2] as number)];
    const centre = params.rotationCentre ?? [0, 0];
    const rotation = ((params.rotationDeg === undefined ? 0 : params.rotationDeg) * Math.PI) / 180;
    if (![...offset, ...centre, rotation].every(Number.isFinite))
      return fail('CPY_TRANSFORM_INVALID', 'offset, rotationCentre and rotationDeg must be finite', ['offset']);
    if (Object.keys(params.tagMap ?? {}).length > MAX_MAP_ENTRIES)
      return fail('CPY_TAG_INVALID', `tagMap has more than ${MAX_MAP_ENTRIES} entries`, ['tagMap']);
    const spec: TransformSpec = { kind: 'copy', offset, rotation, origin: [centre[0] as number, centre[1] as number, 0] };
    const run = runCopy({
      doc: mapped as CadDocument,
      into: doc,
      ctx,
      everything: true,
      objectIds: [],
      transform: transformOf(spec),
      request: { tagMap: params.tagMap ?? {}, specMap: params.specMap ?? {}, behaviours: {}, fallback: 'skip', keepTags: true },
    });
    if (!run.ok)
      return refusal(
        doc,
        'import_plant_set',
        run.code === 'CPY_NOTHING_TO_COPY' ? { ...run, code: 'CPY_PACKAGE_INVALID', message: 'the package holds no objects' } : run,
      );
    return resultOf('import_plant_set', run.document, run);
  },
});
