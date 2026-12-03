import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, z, confirmExportControlled } from '@core/commands/schema';
import { noop, report, exportRefusal, codedRejection } from '@core/commands/noop';
import { getBuilding } from '../model';
import { getPiping } from '../../plant/piping/model';
import { getElectrical } from '../../systems/electrical/model';
import { getHvac } from '../../systems/hvac/model';
import { refuseDat } from '../../plant/data/codes';
import { buildIfc, type IfcExport } from './ifcBuild';
import { ifcScopeOf, omittedMessage } from './ifcScope';
import { type IfcS3dData, exportIfcS3d } from './ifcS3dExport';

/** The summary sentence of the pipe products (empty without runs). */
function electricalNote(electrical: IfcExport['electrical']): string {
  return electrical.productCount === 0
    ? ''
    : ` Electrical: ${electrical.segmentCount} carrier segment(s), ${electrical.fittingCount} fitting(s), ${electrical.cableCount} cable(s), ${electrical.systemCount} system(s).`;
}

function hvacNote(hvac: IfcExport['hvac']): string {
  return hvac.productCount === 0 && hvac.skippedRuns.length === 0
    ? ''
    : ` HVAC: ${hvac.segmentCount} duct segment(s), ${hvac.fittingCount} fitting(s), ${hvac.componentCount} component(s), ${hvac.terminalCount} terminal(s), ${hvac.systemCount} system(s)${hvac.skippedRuns.length === 0 ? '' : `; skipped (unsized / broken): ${hvac.skippedRuns.join(', ')}`}.`;
}

function pipingNote(piping: IfcExport['piping']): string {
  return piping.productCount === 0 && piping.brokenRuns.length === 0
    ? ''
    : ` Pipe runs: ${piping.productCount} product(s), ${piping.portCount} port(s), ${piping.connectionCount} port connection(s), ${piping.systemCount} system(s)${piping.bodiless > 0 ? `; ${piping.bodiless} part(s) without a product (bolt sets, stub-ins)` : ''}${piping.brokenRuns.length > 0 ? `; broken runs not exported: ${piping.brokenRuns.join(', ')}` : ''}.`;
}

/** The summary sentence of the plant ports and proxies (IFC4X3_ADD2 only). */
function plantNote(result: IfcExport): string {
  if (result.schema !== 'IFC4X3_ADD2') return '';
  const open = result.openPorts > 0 ? `, ${result.openPorts} open` : '';
  const proxies =
    result.proxies.length > 0 ? ` ${result.proxies.length} equipment exported as IfcBuildingElementProxy (data.proxies).` : '';
  return ` Plant: ${result.ports} port(s), ${result.connections} connection(s)${open}.${proxies}`;
}

/** The summary sentence of the S3D profile (empty without it). */
function s3dNote(s3d: IfcS3dData | null): string {
  if (s3d === null) return '';
  const errors = s3d.findings.filter((finding) => finding.severity === 'error').length;
  return ` S3D profile: site placement ${s3d.sitePlacementMm.join(', ')} mm, ${s3d.findings.length} finding(s) (${errors} error(s))${s3d.forced ? ', forced' : ''}.`;
}

function headerDateNote(timestamp: string | undefined, projectDate: string, isoDate: boolean, stamp: string): string {
  return timestamp === undefined && projectDate !== '' && !isoDate
    ? ` Project date "${projectDate}" is not YYYY-MM-DD, so the header uses ${stamp}.`
    : '';
}

function tooLargeRefusal(doc: CadDocument, result: IfcExport): CommandResult | null {
  return result.tooLarge === undefined
    ? null
    : codedRejection(
        doc,
        'export_ifc',
        'EXPORT_SINK_UNAVAILABLE',
        `the IFC text is ${result.tooLarge} characters, over what one string holds, and this host has no file sink to write it in chunks`,
        'run the export through the llull CLI or the desktop app (they write large IFC files to the export folder, data.file.path), or limit it with plant.scope',
        [],
      );
}

/**
 * @affects none; data = { filename, ifc, entityCount, productCount, elementCount, piping, schema, counts, predefinedTypes, ports, connections, openPorts, proxies, warnings, scope, omitted }; with profile s3d also s3d = { lengthUnit, sitePlacementMm, bboxModelM, bboxPlantM, ifc4x3EntityCount, proxies, findings, selfCheck, forced, reviewRequired }
 * @invariant IFC4 (default) is unchanged except the Tag of classified equipment and pipes; IFC4X3_ADD2 adds the plant hierarchy, class mapping, pipe decomposition, ports, systems, SI units and property sets
 * @invariant profile s3d: IFC4 only, the plant offset and rotation in the IfcSite placement, mapped Plant / Area names, Pset_llullS3D.S3D_SystemPath, byte-identical for the same document and profile; without profile the output is unchanged
 * @failure profile s3d without a profile -> S3D_PROFILE_MISSING, with IFC4X3_ADD2 -> S3D_PROFILE_SCHEMA, error findings -> S3D_EXPORT_BLOCKED (force + forceReason overrides), L0 / L4 error -> S3D_SELFCHECK_FAILED; no levels and no pipe runs -> no data; plant.scope naming no (or an ambiguous) hierarchy node -> DAT_HIERARCHY_UNKNOWN; export-controlled document without confirmExportControlled -> refused
 */
export const exportIfc = defineCommand({
  name: 'export_ifc',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Export the building model as IFC4 (OpenBIM, ISO 16739; schema IFC4X3_ADD2 on request) for Revit, ArchiCAD, Tekla, Solibri, BIMcollab, Navisworks…: project / site ' +
    '/ building / storeys, walls with real openings (IfcOpeningElement) filled by doors and windows, slabs (floor / roof / base slab), ' +
    'columns, beams, stairs, spaces and materials. Spec-driven pipe runs (route_pipe) are exported too: IfcPipeSegment for every pipe piece, IfcPipeFitting (BEND, JUNCTION, TRANSITION, CONNECTOR, OBSTRUCTION) for ' +
    'elbows, tees, olets, reducers, flanges, gaskets and caps, IfcValve for valves, each with an IfcDistributionPort per connection nested in it (IfcRelNests) and IfcRelConnectsPorts between ports that meet, and one ' +
    'IfcDistributionSystem per pipe line named by its line number; the pipe geometry is the same as the viewport and the STEP export draw. GlobalIds are stable across exports. data.ifc holds the file text; data.piping counts ' +
    'the pipe products, ports, connections and systems and lists the runs that do not derive (not exported). With schema "IFC4X3_ADD2" the plant data (define_plant_hierarchy, assign_plant_object) is exported too: hierarchy as IfcSite / IfcFacility ' +
    '/ IfcFacilityPartCommon, classified equipment as the IFC class and PredefinedType of its plant class (IfcTank, IfcPump, ... ; unmapped = IfcBuildingElementProxy listed in data.proxies), pipes split into IfcPipeSegment per straight and ' +
    'IfcPipeFitting BEND per vertex with IfcDistributionPort (SINK in, SOURCE out), IfcRelNests and one IfcRelConnectsPorts per connection (RelatingPort = SOURCE), nozzle ports inferred where a line from/to meets its equipment, one ' +
    'IfcDistributionSystem per process line, SI units (Pa, K, kg, m3/s) and Pset_llullPlant. Tag = plant tag in both schemas. data.counts, predefinedTypes, ports, connections, openPorts, proxies and warnings describe the result. ' +
    'plant.scope limits the file to one hierarchy node: only the building elements and routed lines whose plant object sits at that node or below are written (anything without a plant object is left out), ' +
    'under the spatial nodes from the root down to it; a port whose partner is outside the scope stays open (data.openPorts); data.scope is the node id; data.omitted counts what it left out ({ elements, routedLines } each { noPlantObject, outsideScope }) and the warning DAT_IFC_SCOPE_OMITTED repeats it; storeys without an exported product are not written; systems and nozzle ports carry nothing of a line outside the scope. Unknown, empty or ambiguous node: DAT_HIERARCHY_UNKNOWN.',
  params: z.object({
    confirmExportControlled,
    profile: z
      .enum(['s3d'])
      .optional()
      .describe(
        'Target profile. "s3d" writes the Smart 3D reference model (set_s3d_profile first): IFC4 only, the plant origin offset and rotation (profile.origin) in the IfcSite placement, names filled (tag, else mark, else id), Plant / Area names from the hierarchy table, Pset_llullS3D.S3D_SystemPath, single-value properties, no IFC4X3 entity; runs the S3D reference checks and adds data.s3d. Omit for the plain export.',
      ),
    force: z
      .boolean()
      .optional()
      .describe(
        'With profile s3d: write although error findings exist (needs forceReason). L0 / L4 self-check errors are never forced. Default false.',
      ),
    forceReason: z
      .string()
      .min(1)
      .optional()
      .describe('With profile s3d and force: why the errors are accepted (a reviewer decision), recorded in data.s3d.forceReason.'),
    timestamp: z
      .string()
      .optional()
      .describe('ISO 8601 timestamp written in the file header. Default: project date or 1970-01-01T00:00:00.'),
    schema: z
      .enum(['IFC4', 'IFC4X3_ADD2'])
      .optional()
      .describe(
        'IFC schema written in FILE_SCHEMA. IFC4 (default) is the building export; IFC4X3_ADD2 adds the plant mapping (hierarchy, classes, ports, systems, units).',
      ),
    plant: z
      .object({
        ports: z
          .boolean()
          .optional()
          .describe(
            'Write distribution ports, nests and port connections. IFC4 and IFC4X3_ADD2: the ports of equipment nozzles (03 EQP) and their connections to routed pipes; IFC4X3_ADD2 also the pipe ports and the nozzle ports inferred from line from/to. Default true.',
          ),
        systems: z
          .enum(['line', 'none'])
          .optional()
          .describe('IFC4X3_ADD2: "line" writes one IfcDistributionSystem per process line (default); "none" writes none.'),
        scope: z
          .string()
          .optional()
          .describe(
            'Hierarchy node (code, path S1/P1/U10 or id) to limit the export to: its plant objects and everything below it, with the nodes above it as the spatial structure. Elements and routed lines with no plant object are left out. Omit for the whole document.',
          ),
        hierarchy: z
          .boolean()
          .optional()
          .describe(
            'IFC4X3_ADD2: write the plant hierarchy as IfcSite / IfcFacility / IfcFacilityPartCommon and contain classified products in it. Default true.',
          ),
      })
      .optional()
      .describe(
        'Plant export options: ports applies to both schemas, systems and hierarchy to IFC4X3_ADD2 only. Omit for the defaults: ports, line systems and hierarchy on.',
      ),
  }),
  run: (doc, { confirmExportControlled, timestamp, schema: requested, plant, profile, force, forceReason }, ctx): CommandResult => {
    const refused = exportRefusal(doc, 'export_ifc', 'data', confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const scoped = plant?.scope === undefined ? null : ifcScopeOf(doc, plant.scope);
    if (scoped?.ok === false) return refuseDat(doc, 'export_ifc', 'DAT_HIERARCHY_UNKNOWN', scoped.message, [], ['plant.scope']);
    const building = getBuilding(doc);
    if (
      building.levelOrder.length === 0 &&
      getPiping(doc).runOrder.length === 0 &&
      getElectrical(doc).runOrder.length === 0 &&
      getHvac(doc).runOrder.length === 0
    )
      return noop(doc, 'export_ifc: the building model has no levels (add_level / draw_walls first) and no pipe runs.');
    const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(building.project.date);
    const stamp = timestamp ?? (isoDate ? `${building.project.date}T00:00:00` : '1970-01-01T00:00:00');
    const schema = requested ?? 'IFC4';
    const options = { ports: plant?.ports ?? true, systems: plant?.systems ?? 'line', hierarchy: plant?.hierarchy ?? true } as const;
    const s3dOutcome =
      profile === undefined
        ? null
        : exportIfcS3d(doc, {
            stamp,
            options,
            scope: scoped?.scope ?? null,
            requestedSchema: schema,
            force,
            forceReason,
            scopeNode: plant?.scope,
            confirm: confirmExportControlled,
          });
    if (s3dOutcome?.ok === false) return s3dOutcome.refusal;
    const result = s3dOutcome?.result ?? buildIfc(doc, stamp, schema, options, scoped?.scope ?? null, undefined, ctx?.exportFiles ?? null);
    const tooLarge = tooLargeRefusal(doc, result);
    if (tooLarge !== null) return tooLarge;
    const dateNote = headerDateNote(timestamp, building.project.date, isoDate, stamp);
    return report(
      doc,
      `${schema} ${result.filename}: ${result.elementCount} building element(s) as ${result.productCount} IFC product(s) on ${result.counts['IfcBuildingStorey'] ?? 0} storey(s), ${result.entityCount} STEP entities.${pipingNote(result.piping)}${electricalNote(result.electrical)}${hvacNote(result.hvac)}${plantNote(result)}${result.scope === null || result.omitted === null ? '' : ` Scope: hierarchy node ${result.scope}; ${omittedMessage(result.omitted)}.`}${dateNote}${s3dNote(s3dOutcome?.ok === true ? s3dOutcome.s3d : null)}`,
      s3dOutcome === null ? result : { ...result, s3d: s3dOutcome.s3d },
    );
  },
});
