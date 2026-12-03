/**
 * IFC export of electrical containment and cables (TR-ELC-10, FR-S3P-09): every run segment is an IfcCableCarrierSegment (CABLELADDERSEGMENT, CABLETRAYSEGMENT,
 * CABLETRUNKINGSEGMENT, CONDUITSEGMENT), every bend an IfcCableCarrierFitting (BEND, the chord between its tangent points swept with the run section: schematic),
 * every routed cable an IfcCableSegment (CABLESEGMENT, one round extrusion per path leg), one IfcDistributionSystem per segregation class (IfcRelAssignsToGroup)
 * and IfcRelConnectsElements from each cable to the carrier segments it runs in. Coordinates are the plant's world mm; mm documents only.
 * @invariant pure; same document -> same entities in the same order; runs that do not derive are skipped and named
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import {
  addPropertySet,
  circleProfile,
  direction,
  ifcReal,
  ifcString,
  point3,
  polygonProfile,
  shape,
  type Context,
} from '../../../building/exchange/ifcStep';
import { sweepFrame } from '../../../shared/mesh';
import { buildGraph } from '../graph/containmentGraph';
import { getElectrical, type ContainmentRun, type ContainmentType } from '../model';
import { sectionOf, widerLeg } from '../route/entities';
import { sectionLabel } from '../route/legSections';
import { junctionProduct } from './ifcJunctions';

export interface ElectricalIfc {
  readonly products: readonly string[];
  readonly productCount: number;
  readonly segmentCount: number;
  readonly fittingCount: number;
  readonly cableCount: number;
  readonly systemCount: number;
  readonly connectionCount: number;
  readonly brokenRuns: readonly string[];
}

const PREDEFINED: Readonly<Record<ContainmentType, string>> = {
  ladder: '.CABLELADDERSEGMENT.',
  tray: '.CABLETRAYSEGMENT.',
  basket: '.CABLETRAYSEGMENT.',
  trunking: '.CABLETRUNKINGSEGMENT.',
  conduit: '.CONDUITSEGMENT.',
  duct_bank: '.USERDEFINED.',
  reservation: '.USERDEFINED.',
};

const EMPTY: ElectricalIfc = {
  products: [],
  productCount: 0,
  segmentCount: 0,
  fittingCount: 0,
  cableCount: 0,
  systemCount: 0,
  connectionCount: 0,
  brokenRuns: [],
};

/** Extrusion of `profile` (local XY, ref'd by `section`) from `a` to `b`; null for a zero-length piece. */
function extrudeBetween(context: Context, a: Vec3, b: Vec3, profile: (frameU: Vec3) => string): string | null {
  const frame = sweepFrame(a, b);
  if (frame === null) return null;
  const { writer } = context;
  const axes = writer.add(
    `IFCAXIS2PLACEMENT3D(${point3(context, a[0], a[1], a[2])},${direction(context, frame.d)},${direction(context, frame.u)})`,
  );
  return writer.add(`IFCEXTRUDEDAREASOLID(${profile(frame.u)},${axes},${context.zAxis},${ifcReal(frame.length)})`);
}

function sectionProfile(
  context: Context,
  run: ContainmentRun,
  outline: ReadonlyArray<readonly [number, number]>,
  diameter: number,
): string {
  return run.type === 'conduit'
    ? circleProfile(context, diameter / 2)
    : polygonProfile(
        context,
        outline.map(([x, y]) => [x, y]),
      );
}

/** Appends the electrical products of `doc` to the IFC being written, contained in `spatialParent` (the IfcBuilding); `parentPlacement` is the world placement they are placed in. */
export function exportElectricalProducts(
  context: Context,
  doc: CadDocument,
  parentPlacement: string,
  spatialParent: string,
): ElectricalIfc {
  const electrical = getElectrical(doc);
  if ((electrical.runOrder.length === 0 && electrical.cableOrder.length === 0) || doc.units !== 'mm') return EMPTY;
  const { writer } = context;
  const graph = buildGraph(electrical);
  const identity = writer.add(
    `IFCLOCALPLACEMENT(${parentPlacement},${writer.add(`IFCAXIS2PLACEMENT3D(${point3(context, 0, 0, 0)},$,$)`)})`,
  );
  const products: string[] = [];
  const byClass = new Map<string, string[]>();
  const segmentProducts = new Map<string, string>();
  let segments = 0;
  let fittings = 0;
  for (const runId of electrical.runOrder) {
    const run = electrical.runs[runId];
    const spec = run === undefined ? undefined : electrical.specs[run.specId];
    const geometry = graph.geometry.get(runId);
    if (run === undefined || spec === undefined || geometry === undefined) continue;
    const profileOf = (leg: number): ((u: Vec3) => string) | null => {
      const section = sectionOf(run, spec, leg);
      return section === null ? null : () => sectionProfile(context, run, section.outline, section.size[0]);
    };
    const pset = (id: string, ref: string): void =>
      addPropertySet(context, { id, ref }, 'Pset_llullElectrical', [
        `IFCPROPERTYSINGLEVALUE('Run','Containment run id',IFCLABEL(${ifcString(runId)}),$)`,
        `IFCPROPERTYSINGLEVALUE('Spec','Containment spec id',IFCLABEL(${ifcString(run.specId)}),$)`,
        `IFCPROPERTYSINGLEVALUE('Type','Containment type',IFCLABEL(${ifcString(run.type)}),$)`,
        `IFCPROPERTYSINGLEVALUE('SegregationClass','Segregation class',IFCLABEL(${ifcString(run.classes.join('/'))}),$)`,
        ...(run.ways === undefined ? [] : [`IFCPROPERTYSINGLEVALUE('Ways','Conduits (ways) of the duct bank',IFCINTEGER(${run.ways}),$)`]),
      ]);
    const classRefs = (ref: string): void => {
      for (const className of new Set(run.classes)) byClass.set(className, [...(byClass.get(className) ?? []), ref]);
    };
    for (const segment of geometry.segments) {
      const profile = profileOf(segment.leg);
      const solid = profile === null ? null : extrudeBetween(context, segment.bodyFrom, segment.bodyTo, profile);
      if (solid === null) continue;
      const id = `${runId}/seg-${segment.leg}`;
      const ref = writer.add(
        `IFCCABLECARRIERSEGMENT('${context.guid(id)}',$,${ifcString(id)},${ifcString(`${run.type} ${runId}`)},${ifcString(run.type)},${identity},${shape(context, [solid])},${ifcString(id)},${PREDEFINED[run.type]})`,
      );
      pset(id, ref);
      classRefs(ref);
      segmentProducts.set(`${runId}|${segment.leg}`, ref);
      products.push(ref);
      segments += 1;
    }
    for (const bend of geometry.bends) {
      const [first, last] = [bend.arc[0] as Vec3, bend.arc.at(-1) as Vec3];
      const profile = profileOf(bend.index - 1);
      const solid = profile === null ? null : extrudeBetween(context, first, last, profile);
      if (solid === null) continue;
      const id = `${runId}/bend-${bend.index}`;
      const ref = writer.add(
        `IFCCABLECARRIERFITTING('${context.guid(id)}',$,${ifcString(id)},${ifcString(`bend ${+bend.angleDeg.toFixed(2)} deg R${bend.radiusMm}`)},${ifcString('bend')},${identity},${shape(context, [solid])},${ifcString(id)},.BEND.)`,
      );
      pset(id, ref);
      classRefs(ref);
      products.push(ref);
      fittings += 1;
    }
    for (const reducer of geometry.reducers) {
      const profile = profileOf(widerLeg(run, spec, reducer.index));
      const solid = profile === null ? null : extrudeBetween(context, reducer.from, reducer.to, profile);
      if (solid === null) continue;
      const id = `${runId}/reducer-${reducer.index}`;
      const ref = writer.add(
        `IFCCABLECARRIERFITTING('${context.guid(id)}',$,${ifcString(id)},${ifcString(`reducer ${sectionLabel(reducer.before)} / ${sectionLabel(reducer.after)}`)},${ifcString('reducer')},${identity},${shape(context, [solid])},${ifcString(id)},.REDUCER.)`,
      );
      pset(id, ref);
      classRefs(ref);
      products.push(ref);
      fittings += 1;
    }
  }
  for (const junction of graph.junctions.filter((candidate) => candidate.kind !== 'angle')) {
    const ref = junctionProduct(context, electrical, graph, junction, identity);
    products.push(ref.ref);
    fittings += 1;
    const host = electrical.runs[junction.hostRunId] as ContainmentRun;
    byClass.set(host.classes[0] as string, [...(byClass.get(host.classes[0] as string) ?? []), ref.ref]);
  }
  let cables = 0;
  let connections = 0;
  for (const cableId of electrical.cableOrder) {
    const cable = electrical.cables[cableId];
    const path = electrical.paths[cableId];
    if (cable === undefined || path === undefined) continue;
    const solids = path.points.slice(1).flatMap((point, k) => {
      const solid = extrudeBetween(context, path.points[k] as Vec3, point, () => circleProfile(context, cable.odMm / 2));
      return solid === null ? [] : [solid];
    });
    if (solids.length === 0) continue;
    const ref = writer.add(
      `IFCCABLESEGMENT('${context.guid(cableId)}',$,${ifcString(cable.tag)},${ifcString(cable.type ?? 'cable')},${ifcString(cable.tag)},${identity},${shape(context, solids)},${ifcString(cable.tag)},.CABLESEGMENT.)`,
    );
    addPropertySet(context, { id: cableId, ref }, 'Pset_llullElectrical', [
      `IFCPROPERTYSINGLEVALUE('Tag','Cable tag',IFCLABEL(${ifcString(cable.tag)}),$)`,
      `IFCPROPERTYSINGLEVALUE('OutsideDiameter','Cable outside diameter, mm',IFCLENGTHMEASURE(${ifcReal(cable.odMm)}),$)`,
      `IFCPROPERTYSINGLEVALUE('RoutedLength','Routed length, mm',IFCLENGTHMEASURE(${ifcReal(path.routedLengthMm)}),$)`,
      `IFCPROPERTYSINGLEVALUE('SegregationClass','Segregation class',IFCLABEL(${ifcString(cable.segregation)}),$)`,
    ]);
    byClass.set(cable.segregation, [...(byClass.get(cable.segregation) ?? []), ref]);
    products.push(ref);
    cables += 1;
    const carriers = new Set(
      path.edgeIds.flatMap((edgeId) => {
        const edge = graph.byId.get(edgeId);
        const carrier = edge === undefined ? undefined : segmentProducts.get(`${edge.runId}|${edge.leg}`);
        return carrier === undefined ? [] : [carrier];
      }),
    );
    for (const carrier of carriers) {
      writer.add(`IFCRELCONNECTSELEMENTS('${context.guid(`${cableId}:in:${carrier}`)}',$,$,$,$,${carrier},${ref})`);
      connections += 1;
    }
  }
  if (products.length > 0)
    writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:electrical')}',$,$,$,(${products.join(',')}),${spatialParent})`,
    );
  let systems = 0;
  for (const [className, members] of [...byClass].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const system = writer.add(
      `IFCDISTRIBUTIONSYSTEM('${context.guid(`electrical:system:${className}`)}',$,${ifcString(className)},${ifcString(`electrical ${className}`)},${ifcString(className)},$,.ELECTRICAL.)`,
    );
    writer.add(
      `IFCRELASSIGNSTOGROUP('${context.guid(`electrical:system-members:${className}`)}',$,$,$,(${members.join(',')}),$,${system})`,
    );
    systems += 1;
  }
  return {
    products,
    productCount: products.length,
    segmentCount: segments,
    fittingCount: fittings,
    cableCount: cables,
    systemCount: systems,
    connectionCount: connections,
    brokenRuns: [...graph.broken.keys()],
  };
}
