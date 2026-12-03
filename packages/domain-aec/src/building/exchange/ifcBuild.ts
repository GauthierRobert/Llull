import type { CadDocument } from '@core/model/types';
import type { ExportFilePort } from '@core/commands/types';
import { toMm } from '@core/model/units';
import { fileSlug, getBuilding } from '../model';
import { globalIdFor } from './ifcSeeds';
import { type Context, StepWriter, ifcString, placement } from './ifcStep';
import { type PipingIfc, exportPipingProducts } from './ifcPipingExport';
import { type ElectricalIfc, exportElectricalProducts } from '../../systems/electrical/exchange/ifcElectrical';
import { type HvacIfc, exportHvacProducts } from '../../systems/hvac/exchange/ifcHvac';
import { writeConnectionPlates } from '../../industrial/connections/assembly/ifcConnections';
import { writePenetrations } from '../../systems/penetrations/ifcPenetrations';
import { writeTrenches } from '../../civil/trench/trenchIfc';
import { writeSupportAssemblies } from '../../systems/supports/ifcSupports';
import { writeCableMarkers } from '../../systems/electrical/exchange/ifcMarkers';
import { writeSpaces } from '../../systems/spaces/ifcSpaces';
import { writeTapStubs } from '../../plant/piping/ifcTaps';
import { writeFireproofing } from '../../plant/structures/fireproofing/ifcFireproofing';
import { exportFoundationProducts } from '../../systems/foundations/ifcFoundation';
import { writeMaterialHandling } from '../../plant/materialHandling/ifc';
import { plantIfcView } from '../../plant/data/view';
import { type IfcOmitted, type IfcScope, omittedMessage, omittedOf, omittedTotal } from './ifcScope';
import { exportLevels } from './ifcLevels';
import { writeMapConversion } from './ifcMapConversion';
import { type PlantContext } from './ifcElements';
import {
  type ExportProxy,
  type ExportWarning,
  type IfcSchema,
  type PlantIfcOptions,
  entityCounts,
  newRun,
  plantUnits,
  predefinedTypeCounts,
  writeSystems,
} from './ifcPlant';
import { writePlantNodes } from './ifcPlantHierarchy';
import { connectRealNozzles } from './ifcNozzleConnections';
import { finishNozzles, newPortState } from './ifcPorts';
import { appendAll } from '@lib/appendAll';
import { fillEmptyName, s3dSitePlacement } from './ifcS3d';

export interface IfcExport {
  readonly filename: string;
  /** The IFC text; '' when `recordSink` is given, or when the file is `file` / `tooLarge`. */
  readonly ifc: string;
  /** Set when the text is over the string limit and the host's file sink wrote it: where, and its size in bytes (`ifc` is ''). */
  readonly file?: { readonly path: string; readonly bytes: number };
  /** Set when the text is over the string limit and no file sink was given (`ifc` is ''): its size in characters. */
  readonly tooLarge?: number;
  readonly entityCount: number;
  readonly productCount: number;
  /** Building elements that produced at least one product (a pipe or hall member may yield several). */
  readonly elementCount: number;
  /** Pipe products of the spec-driven runs (02 RTE): segments, fittings, valves, ports and systems. */
  readonly piping: Omit<PipingIfc, 'products'>;
  /** Cable containment and cables (systems 02 ELC): carrier segments, fittings, cable segments, systems and cable-in-carrier connections. */
  readonly electrical: Omit<ElectricalIfc, 'products'>;
  /** HVAC ductwork (systems 01 HVC): duct segments, fittings, dampers and other components, air terminals with ports, systems. */
  readonly hvac: Omit<HvacIfc, 'products'>;
  readonly schema: IfcSchema;
  /** Entity counts of the classes the plant data touches (plant 08 DAT), zeros included. */
  readonly counts: Record<string, number>;
  /** `{ IfcValve: { ISOLATING: 1 } }`: products written per class and PredefinedType. */
  readonly predefinedTypes: Record<string, Record<string, number>>;
  /** Plant distribution ports, plant port connections, and the ports no connection reaches. */
  readonly ports: number;
  readonly connections: number;
  readonly openPorts: number;
  /** Equipment exported as IfcBuildingElementProxy (IFC4X3_ADD2) and why. */
  readonly proxies: readonly ExportProxy[];
  readonly warnings: readonly ExportWarning[];
  /** Id of the hierarchy node the export is limited to (plant.scope), null for the whole document. */
  readonly scope: string | null;
  /** What the scope left out: building elements and routed lines, with no plant object or with one outside the subtree (null without a scope). */
  readonly omitted: IfcOmitted | null;
}

interface IfcTextParts {
  readonly schema: IfcSchema;
  readonly x3: boolean;
  readonly name: string;
  readonly timestamp: string;
  readonly project: ReturnType<typeof getBuilding>['project'];
}

/** Characters above which the text is not built as one string (V8 refuses strings near 536 million characters). */
export const ifcTextLimits = { stringChars: 400_000_000 };
/** Records per chunk written to a file sink. */
const FILE_CHUNK_RECORDS = 50_000;

function headerLines(parts: IfcTextParts): string[] {
  const { schema, x3, name, timestamp, project } = parts;
  return [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('ViewDefinition [${x3 ? 'DesignTransferView' : 'DesignTransferView_V1.0'}]'),'2;1');`,
    `FILE_NAME(${ifcString(`${name}.ifc`)},${ifcString(timestamp)},(${ifcString(project.author)}),(''),'llull','llull',${ifcString(project.drawingNumber)});`,
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
  ];
}

const FOOTER_LINES = ['ENDSEC;', 'END-ISO-10303-21;', ''];

function ifcText(writer: StepWriter, parts: IfcTextParts): string {
  return [...headerLines(parts), writer.data(), ...FOOTER_LINES].join('\n');
}

/** Characters of the whole file text (`#n=record;` lines joined by newlines, header and footer included). */
function ifcTextLength(writer: StepWriter, parts: IfcTextParts): number {
  let length = 0;
  for (const line of headerLines(parts)) length += line.length + 1;
  writer.list().forEach((record, index) => {
    length += record.length + String(index + 1).length + 4;
  });
  for (const line of FOOTER_LINES) length += line.length + 1;
  return length;
}

/** Writes the same bytes `ifcText` would give, in chunks, to `sink`; null when the host cannot open a file. */
function writeIfcFile(sink: ExportFilePort, writer: StepWriter, parts: IfcTextParts): { path: string; bytes: number } | null {
  const file = sink.open(`${parts.name}.ifc`);
  if (file === null) return null;
  const encoder = new TextEncoder();
  let bytes = 0;
  const put = (text: string): void => {
    const chunk = encoder.encode(text);
    bytes += chunk.length;
    file.write(chunk);
  };
  try {
    put(`${headerLines(parts).join('\n')}\n`);
    const records = writer.list();
    for (let from = 0; from < records.length; from += FILE_CHUNK_RECORDS) {
      const lines: string[] = [];
      for (let index = from; index < Math.min(records.length, from + FILE_CHUNK_RECORDS); index++)
        lines.push(`#${index + 1}=${records[index]};`);
      put(`${lines.join('\n')}${from + FILE_CHUNK_RECORDS < records.length ? '\n' : ''}`);
    }
    put(`\n${FOOTER_LINES.join('\n')}`);
    return { path: file.close().path, bytes };
  } catch (error) {
    file.abort();
    throw error;
  }
}

/** The text fields of the result: the whole text, or '' with the file the sink wrote / the size that did not fit; '' for a caller that only wants the records. */
function ifcOutput(
  writer: StepWriter,
  parts: IfcTextParts,
  recordsOnly: boolean,
  fileSink: ExportFilePort | null | undefined,
): Pick<IfcExport, 'ifc' | 'file' | 'tooLarge'> {
  if (recordsOnly) return { ifc: '' };
  const length = ifcTextLength(writer, parts);
  if (length <= ifcTextLimits.stringChars) return { ifc: ifcText(writer, parts) };
  const file = fileSink == null ? null : writeIfcFile(fileSink, writer, parts);
  return file === null ? { ifc: '', tooLarge: length } : { ifc: '', file };
}

export function buildIfc(
  doc: CadDocument,
  timestamp: string,
  schema: IfcSchema,
  options: PlantIfcOptions,
  scope: IfcScope | null,
  recordSink?: { records: readonly string[] },
  fileSink?: ExportFilePort | null,
): IfcExport {
  const building = getBuilding(doc);
  const view = scope?.view ?? plantIfcView(doc);
  const run = newRun(schema, options, view);
  const ports = newPortState();
  const writer = new StepWriter(options.s3d === undefined ? undefined : fillEmptyName);
  const factor = toMm(doc, 1);
  const origin = writer.add('IFCCARTESIANPOINT((0.,0.,0.))');
  const zAxis = writer.add('IFCDIRECTION((0.,0.,1.))');
  const xAxis = writer.add('IFCDIRECTION((1.,0.,0.))');
  const worldAxes = writer.add(`IFCAXIS2PLACEMENT3D(${origin},${zAxis},${xAxis})`);
  const modelContext = writer.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${worldAxes},$)`);
  writeMapConversion(writer, doc, modelContext, run.warnings);
  const body = writer.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${modelContext},$,.MODEL_VIEW.,$)`);
  const context: Context = { writer, guid: (seed) => globalIdFor(building.uid, seed), mm: (value) => value * factor, body, zAxis, xAxis };
  const units = [
    writer.add('IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)'),
    writer.add('IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)'),
    writer.add('IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)'),
    writer.add('IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)'),
  ];
  if (run.x3) appendAll(units, plantUnits(context, units[2] as string));
  const unitAssignment = writer.add(`IFCUNITASSIGNMENT((${units.join(',')}))`);
  const { project } = building;
  const projectRef = writer.add(
    `IFCPROJECT('${context.guid('project')}',$,${ifcString(project.name)},${ifcString(project.client)},$,$,$,(${modelContext}),${unitAssignment})`,
  );
  const sitePlacement =
    options.s3d === undefined ? writer.add(`IFCLOCALPLACEMENT($,${worldAxes})`) : s3dSitePlacement(context, options.s3d);
  const plantNodes = run.x3 && options.hierarchy && view.nodes.length > 0;
  const ownSite = plantNodes && view.nodes.some((node) => node.kind === 'site');
  const site = ownSite
    ? null
    : writer.add(
        `IFCSITE('${context.guid('site')}',$,${ifcString(options.s3d?.siteName ?? 'Site')},${ifcString(project.address)},$,${sitePlacement},$,$,.ELEMENT.,$,$,$,$,$)`,
      );
  const spatialFirst = ownSite ? writePlantNodes(context, view, projectRef, null) : null;
  const buildingParent = spatialFirst?.firstSite ?? (site as string);
  const buildingPlacement = placement(context, sitePlacement, 0, 0, 0);
  const buildingRef = writer.add(
    `IFCBUILDING('${context.guid('building')}',$,${ifcString(options.s3d?.buildingName ?? project.name)},$,$,${buildingPlacement},$,$,.ELEMENT.,$,$,$)`,
  );
  if (site !== null) writer.add(`IFCRELAGGREGATES('${context.guid('rel:project-site')}',$,$,$,${projectRef},(${site}))`);
  writer.add(`IFCRELAGGREGATES('${context.guid('rel:site-building')}',$,$,$,${buildingParent},(${buildingRef}))`);
  const spatial = spatialFirst ?? (plantNodes ? writePlantNodes(context, view, projectRef, site) : null);
  const plant: PlantContext = {
    run,
    ports,
    spatial,
    view,
    ...(scope === null ? {} : { lineInScope: (objectId: string) => scope.hasObject(objectId) }),
  };
  const levels = exportLevels(context, doc, buildingPlacement, plant, scope);
  const { storeys, byMaterial, plantContained } = levels;
  let productCount = levels.productCount;
  for (const [container, refs] of plantContained) {
    writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid(`rel:contains:plant:${container}`)}',$,$,$,(${refs.join(',')}),${container})`,
    );
  }
  if (run.x3 && options.ports) {
    finishNozzles(context, doc, ports, scope === null ? undefined : (objectId) => scope.hasObject(objectId));
    connectRealNozzles(context, doc, ports);
  }
  if (run.x3 && options.systems === 'line') writeSystems(context, run);
  const piping = exportPipingProducts(
    context,
    doc,
    buildingPlacement,
    ports,
    scope === null ? undefined : (lineId) => scope.lineMembership(lineId) === 'inScope',
    options.s3d === undefined
      ? undefined
      : (lineId) => {
          const plant = view.forTarget('pipeLine', lineId);
          return plant === undefined ? null : (options.s3d?.systemPath(plant) ?? null);
        },
  );
  if (piping.products.length > 0) {
    writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:piping')}',$,$,$,(${piping.products.join(',')}),${buildingRef})`,
    );
    productCount += piping.productCount;
  }
  const electrical = exportElectricalProducts(context, doc, buildingPlacement, buildingRef);
  productCount += electrical.productCount;
  const hvac = exportHvacProducts(context, doc, buildingPlacement, buildingRef);
  productCount += hvac.productCount;
  productCount += writeFireproofing(context, doc, levels.productRefs);
  productCount += writeConnectionPlates(context, doc, buildingPlacement, buildingRef);
  productCount += writePenetrations(context, doc, buildingPlacement, buildingRef, levels.productRefs);
  productCount += exportFoundationProducts(context, doc, buildingPlacement, buildingRef).productCount;
  productCount += writeTrenches(context, doc, buildingPlacement, buildingRef, run.x3);
  productCount += writeSupportAssemblies(context, doc, buildingPlacement, buildingRef);
  productCount += writeCableMarkers(context, doc, buildingPlacement, buildingRef);
  productCount += writeSpaces(context, doc, buildingPlacement, buildingRef);
  productCount += writeTapStubs(context, doc, buildingPlacement, buildingRef);
  productCount += writeMaterialHandling(context, doc, buildingPlacement, buildingRef);
  if (storeys.length > 0) {
    writer.add(`IFCRELAGGREGATES('${context.guid('rel:building-storeys')}',$,$,$,${buildingRef},(${storeys.join(',')}))`);
  }
  for (const [material, refs] of byMaterial) {
    const materialRef = writer.add(`IFCMATERIAL(${ifcString(material)},$,$)`);
    writer.add(`IFCRELASSOCIATESMATERIAL('${context.guid(`rel:material:${material}`)}',$,$,$,(${refs.join(',')}),${materialRef})`);
  }
  const omitted = scope === null ? null : omittedOf(doc, scope, levels.omittedElements);
  if (scope !== null && omitted !== null && omittedTotal(omitted) > 0)
    run.warnings.push({ code: 'DAT_IFC_SCOPE_OMITTED', id: scope.nodeId, message: omittedMessage(omitted) });
  if (recordSink !== undefined) recordSink.records = writer.list();
  const name = fileSlug(project.name, 'project');
  const text = ifcOutput(writer, { schema, x3: run.x3, name, timestamp, project }, recordSink !== undefined, fileSink);
  const { products, ...pipingSummary } = piping;
  void products;
  const { products: electricalProducts, ...electricalSummary } = electrical;
  void electricalProducts;
  const { products: hvacProducts, ...hvacSummary } = hvac;
  void hvacProducts;
  return {
    filename: `${name}.ifc`,
    ...text,
    entityCount: writer.count,
    productCount,
    elementCount: levels.elementCount,
    piping: pipingSummary,
    electrical: electricalSummary,
    hvac: hvacSummary,
    schema,
    counts: entityCounts(context),
    predefinedTypes: predefinedTypeCounts(run),
    ports: ports.portCount,
    connections: ports.connectionCount,
    openPorts: ports.portCount - ports.connected.size,
    proxies: run.proxies,
    warnings: run.warnings,
    scope: scope?.nodeId ?? null,
    omitted,
  };
}
