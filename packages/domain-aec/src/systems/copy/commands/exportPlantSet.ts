/** `export_plant_set` (S3P-PRJ-06): a self-contained package file of a closed plant set, written as a llull document of just that set. */

import { confirmExportControlled, defineCommand, z } from '@core/commands/schema';
import { exportRefusal } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { sha256Hex } from '@lib/sha256';
import { getBuilding } from '../../../building/model';
import { withIdSource, stepIdSource } from '@lib/id';
import { getPiping } from '../../../plant/piping/model';
import { EMPTY_ELECTRICAL, getElectrical } from '../../electrical/model';
import { EMPTY_HVAC, getHvac } from '../../hvac/model';
import { EMPTY_SUPPORTS, getSupports } from '../../supports/model';
import { runCopy } from '../engine';
import { refuseCopy } from '../codes';
import { copyTransform } from '../transform';
import { exportObjectIdsParam, refusal } from './shared';

export const PACKAGE_FORMAT = 'llull-plant-set/1';

/** The empty document an export writes into: same units, levels, pipe specs / catalogues, HVAC specs and systems, containment specs and support assemblies as the source (the references of the set), no objects. */
function seedOf(doc: CadDocument): CadDocument {
  const building = getBuilding(doc);
  const hvac = getHvac(doc);
  const electrical = getElectrical(doc);
  const supports = getSupports(doc);
  return {
    ...createEmptyDocument(),
    units: doc.units,
    building: { ...building, elements: {}, elementOrder: [] },
    plant: {
      ...(doc.plant?.spec === undefined ? {} : { spec: doc.plant.spec }),
      ...(doc.plant?.catalog === undefined ? {} : { catalog: doc.plant.catalog }),
    },
    systems: {
      ...(hvac.specOrder.length + hvac.systemOrder.length === 0
        ? {}
        : { hvac: { ...EMPTY_HVAC, specs: hvac.specs, specOrder: hvac.specOrder, systems: hvac.systems, systemOrder: hvac.systemOrder } }),
      ...(electrical.specOrder.length === 0
        ? {}
        : { electrical: { ...EMPTY_ELECTRICAL, specs: electrical.specs, specOrder: electrical.specOrder } }),
      ...(supports.assemblyOrder.length + supports.catalogOrder.length === 0
        ? {}
        : {
            supports: {
              ...EMPTY_SUPPORTS,
              catalogs: supports.catalogs,
              catalogOrder: supports.catalogOrder,
              assemblies: supports.assemblies,
              assemblyOrder: supports.assemblyOrder,
            },
          }),
    },
  };
}

/** What a target document must hold for the set in `packaged` to derive: pipe specs, HVAC specs and systems, containment specs, support assemblies. */
export function requirementsOf(packaged: CadDocument): {
  specs: string[];
  hvacSpecs: string[];
  hvacSystems: string[];
  electricalSpecs: string[];
  supportAssemblies: string[];
  supportComponentTypes: string[];
} {
  const piping = getPiping(packaged);
  const hvac = getHvac(packaged);
  const electrical = getElectrical(packaged);
  const supports = getSupports(packaged);
  const unique = (values: Iterable<string>): string[] => [...new Set(values)];
  return {
    specs: unique(piping.lineOrder.flatMap((id) => piping.lines[id]?.spec ?? [])),
    hvacSpecs: unique(hvac.runOrder.flatMap((id) => hvac.runs[id]?.specId ?? [])),
    hvacSystems: unique(hvac.runOrder.flatMap((id) => hvac.runs[id]?.systemId ?? [])),
    electricalSpecs: unique(electrical.runOrder.flatMap((id) => electrical.runs[id]?.specId ?? [])),
    supportAssemblies: unique(supports.supportOrder.flatMap((id) => supports.supports[id]?.assemblyId ?? [])),
    supportComponentTypes: unique([
      ...supports.trapezeOrder.flatMap((id) => {
        const trapeze = supports.trapezes[id];
        return trapeze === undefined
          ? []
          : [
              trapeze.strut,
              trapeze.connectorType ?? (trapeze.mounting === 'hung' ? 'rod' : 'post'),
              ...(trapeze.structureType === undefined ? [] : [trapeze.structureType]),
            ];
      }),
      ...supports.designedOrder.flatMap((id) => supports.designed[id]?.section ?? []),
    ]),
  };
}

/**
 * @affects none (query: returns the same document; the package is in `data.files[]`)
 * @invariant the package is a complete llull document file (derived geometry omitted, restored on load) holding only the closed set, tags unchanged, ids re-minted; it opens as a document and `import_plant_set` reads it into another document
 * @failure unknown / ambiguous object -> CPY_OBJECT_UNKNOWN / CPY_OBJECT_AMBIGUOUS; nothing copyable -> CPY_NOTHING_COPIED
 */
export const exportPlantSet = defineCommand({
  name: 'export_plant_set',
  description:
    'Export a plant set as a self-contained package file (read-only): the same closed set as copy_objects_with_relationships (equipment with nozzles, service ports, foundation; the runs between them, supports, members, trays, spaces, fireproofing, provisions, duct and containment runs with cables) ' +
    'written as a llull document of just that set, with the levels and the pipe specs and catalogues it refers to, tags unchanged. data.files = [{ name, format, content, sha256 }] (save content to a file; it also opens as a document), data.requires = { specs, hvacSpecs, hvacSystems, electricalSpecs, supportAssemblies, supportComponentTypes, levels [elevation] } what a target document must have (the package itself carries them, so it also opens on its own), ' +
    'data.openConnections = the connections that leave the set (not in the package), data.libraryReferences, data.counts. Import it into another document with import_plant_set. Refusals: CPY_OBJECT_UNKNOWN, CPY_OBJECT_AMBIGUOUS, CPY_NOTHING_COPIED, CPY_SET_TOO_LARGE (more than 5000 objects in the closed set).',
  annotations: { readOnly: true },
  params: z.object({ objectIds: exportObjectIdsParam, confirmExportControlled }),
  run: (doc, params, ctx): CommandResult => {
    const gated = exportRefusal(doc, 'export_plant_set', 'save', params.confirmExportControlled, ctx);
    if (gated !== null) return gated;
    // ids are minted under a scope derived from the content (the source records and the set asked for): two identical exports are identical files
    const scope = sha256Hex(
      JSON.stringify({ ids: params.objectIds, building: doc.building, plant: doc.plant, systems: doc.systems }),
    ).slice(0, 12);
    const run = withIdSource(stepIdSource(scope), () =>
      runCopy({
        doc,
        ctx,
        into: seedOf(doc),
        objectIds: params.objectIds,
        transform: copyTransform([0, 0, 0], 0, [0, 0, 0]),
        request: { tagMap: {}, specMap: {}, behaviours: {}, fallback: 'skip', keepTags: true },
      }),
    );
    if (!run.ok) return refusal(doc, 'export_plant_set', run);
    // derived bodies are omitted and re-derived on load; a run's list of its own bodies is cleared with them (the loader appends what it derives)
    const hvac = getHvac(run.document);
    const electrical = getElectrical(run.document);
    const systems = {
      ...run.document.systems,
      ...(hvac.runOrder.length === 0
        ? {}
        : { hvac: { ...hvac, runs: Object.fromEntries(Object.entries(hvac.runs).map(([id, item]) => [id, { ...item, entityIds: [] }])) } }),
      ...(electrical.runOrder.length === 0
        ? {}
        : {
            electrical: {
              ...electrical,
              runs: Object.fromEntries(Object.entries(electrical.runs).map(([id, item]) => [id, { ...item, entityIds: [] }])),
            },
          }),
    };
    const packaged: CadDocument = { ...run.document, systems, entities: {}, order: [], selection: [] };
    const content = JSON.stringify({ format: 'llull-document', version: 3, document: packaged });
    const requires = requirementsOf(run.document);
    const specs = requires.specs;
    const building = getBuilding(run.document);
    const levels = [
      ...new Set(
        Object.values(building.elements).flatMap((element) =>
          'levelId' in element ? [building.levels[element.levelId]?.elevation ?? 0] : [],
        ),
      ),
    ];
    const counts: Record<string, number> = {};
    for (const item of run.created) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    if (run.created.length === 0) return refuseCopy(doc, 'export_plant_set', 'CPY_NOTHING_COPIED', 'nothing to export', [], ['objectIds']);
    return {
      document: doc,
      summary: `export_plant_set: ${run.created.length} object(s) (${Object.entries(counts)
        .map(([kind, count]) => `${count} ${kind}`)
        .join(
          ', ',
        )}) in ${content.length} bytes; ${run.openConnections.length} connection(s) leave the set; needs specs ${specs.join(', ') || 'none'}.`,
      affected: [],
      data: {
        files: [{ name: 'plant-set.llull', format: PACKAGE_FORMAT, content, sha256: sha256Hex(content) }],
        requires: { ...requires, levels },
        counts,
        newTags: run.newTags,
        openConnections: run.openConnections,
        libraryReferences: run.libraryReferences,
        skipped: run.skipped,
        warnings: run.warnings,
      },
    };
  },
});
