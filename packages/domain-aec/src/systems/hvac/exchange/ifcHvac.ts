/**
 * IFC export of HVAC ductwork (FR-S3P-05, HVC §7): every straight segment an IfcDuctSegment (RIGIDSEGMENT), every elbow an IfcDuctFitting (BEND), every branch
 * an IfcDuctFitting (JUNCTION) and every in-line section change one (TRANSITION), components as IfcDamper (BALANCINGDAMPER / FIREDAMPER / SMOKEDAMPER /
 * FIRESMOKEDAMPER), IfcDuctSilencer (by duct shape), IfcAirTerminalBox (VAV: VARIABLEFLOWPRESSUREINDEPENDANT), IfcFilter, IfcCoil (USERDEFINED), terminals as IfcAirTerminal (DIFFUSER / GRILLE / LOUVRE / USERDEFINED) with an
 * IfcDistributionPort (SINK for supply / outdoor, SOURCE for return / exhaust) nested by IfcRelNests, one IfcDistributionSystem per system (VENTILATION /
 * EXHAUST) by IfcRelAssignsToGroup; insulation / lining rows of a run become IfcCovering entities on its segments and fittings (exchange/ifcCovering.ts). World mm coordinates; sized runs only (unsized runs are named in skipped).
 * @invariant pure; same document -> same entities in the same order
 */

import { own } from '../../shared/own';
import { appendAll } from '@lib/appendAll';
import { minOf } from '@lib/arrayExtrema';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, scale3, sub3 } from '@lib/vec3';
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
import { sectionLabel, sectionSize } from '../flow/section';
import { unitVector } from '../../shared/linearRoute';
import {
  getHvac,
  type ComponentType,
  type DuctRun,
  type DuctSection,
  type HvacSpec,
  type HvacSystemType,
  type TerminalType,
} from '../model';
import { writeCoverings, type CoverTarget } from './ifcCovering';
import { buildNetwork } from '../network/network';
import { sectionOutline } from '../route/entities';
import { pointAlong } from '../route/geometry';

export interface HvacIfc {
  readonly products: readonly string[];
  readonly productCount: number;
  readonly segmentCount: number;
  readonly fittingCount: number;
  readonly componentCount: number;
  readonly terminalCount: number;
  readonly coveringCount: number;
  readonly systemCount: number;
  readonly skippedRuns: readonly string[];
}

const EMPTY: HvacIfc = {
  products: [],
  productCount: 0,
  segmentCount: 0,
  fittingCount: 0,
  componentCount: 0,
  terminalCount: 0,
  coveringCount: 0,
  systemCount: 0,
  skippedRuns: [],
};

const COMPONENT_CLASS: Readonly<Record<ComponentType, readonly [string, string]>> = {
  volume_damper: ['IFCDAMPER', '.BALANCINGDAMPER.'],
  fire_damper: ['IFCDAMPER', '.FIREDAMPER.'],
  smoke_damper: ['IFCDAMPER', '.SMOKEDAMPER.'],
  fire_smoke_damper: ['IFCDAMPER', '.FIRESMOKEDAMPER.'],
  silencer: ['IFCDUCTSILENCER', '.ROUND.'],
  vav: ['IFCAIRTERMINALBOX', '.VARIABLEFLOWPRESSUREINDEPENDANT.'],
  filter: ['IFCFILTER', '.AIRPARTICLEFILTER.'],
  coil: ['IFCCOIL', '.USERDEFINED.'],
  fan: ['IFCFAN', '.NOTDEFINED.'],
};

/** IfcDuctSilencerTypeEnum follows the duct shape. */
const SILENCER_BY_SHAPE: Readonly<Record<DuctSection['shape'], string>> = {
  round: '.ROUND.',
  rect: '.RECTANGULAR.',
  flat_oval: '.FLATOVAL.',
};

const TERMINAL_PREDEFINED: Readonly<Record<TerminalType, string>> = {
  diffuser: '.DIFFUSER.',
  grille: '.GRILLE.',
  louvre: '.LOUVRE.',
  nozzle: '.USERDEFINED.',
};

const SYSTEM_PREDEFINED: Readonly<Record<HvacSystemType, string>> = {
  supply: '.VENTILATION.',
  return: '.VENTILATION.',
  exhaust: '.EXHAUST.',
  outdoor: '.VENTILATION.',
};

function extrudeBetween(context: Context, a: Vec3, b: Vec3, section: DuctSection): string | null {
  const frame = sweepFrame(a, b);
  if (frame === null) return null;
  const { writer } = context;
  const axes = writer.add(
    `IFCAXIS2PLACEMENT3D(${point3(context, a[0], a[1], a[2])},${direction(context, frame.d)},${direction(context, frame.u)})`,
  );
  const profile =
    section.shape === 'round' ? circleProfile(context, section.diameterMm / 2) : polygonProfile(context, sectionOutline(section));
  return writer.add(`IFCEXTRUDEDAREASOLID(${profile},${axes},${context.zAxis},${ifcReal(frame.length)})`);
}

interface Writer {
  readonly context: Context;
  readonly identity: string;
  readonly products: string[];
  readonly members: Map<string, string[]>;
  readonly coverable: CoverTarget[];
}

function product(
  out: Writer,
  run: DuctRun,
  spec: HvacSpec,
  entity: string,
  id: string,
  name: string,
  objectType: string,
  solid: string | null,
  predefined: string,
): string | null {
  if (solid === null) return null;
  const { context } = out;
  const ref = context.writer.add(
    `${entity}('${context.guid(id)}',$,${ifcString(id)},${ifcString(name)},${ifcString(objectType)},${out.identity},${shape(context, [solid])},${ifcString(id)},${predefined})`,
  );
  addPropertySet(context, { id, ref }, 'Pset_llullHvac', [
    `IFCPROPERTYSINGLEVALUE('Run','Duct run id',IFCLABEL(${ifcString(run.id)}),$)`,
    `IFCPROPERTYSINGLEVALUE('System','HVAC system id',IFCLABEL(${ifcString(run.systemId)}),$)`,
    `IFCPROPERTYSINGLEVALUE('Spec','HVAC spec id',IFCLABEL(${ifcString(run.specId)}),$)`,
  ]);
  out.products.push(ref);
  if (entity === 'IFCDUCTSEGMENT' || entity === 'IFCDUCTFITTING') out.coverable.push({ ref, id, run, spec });
  out.members.set(run.systemId, [...(out.members.get(run.systemId) ?? []), ref]);
  return ref;
}

/** Appends the HVAC products of `doc` to the IFC being written, contained in `spatialParent`. */
export function exportHvacProducts(context: Context, doc: CadDocument, parentPlacement: string, spatialParent: string): HvacIfc {
  const hvac = getHvac(doc);
  if (hvac.runOrder.length === 0 || doc.units !== 'mm') return EMPTY;
  const identity = context.writer.add(
    `IFCLOCALPLACEMENT(${parentPlacement},${context.writer.add(`IFCAXIS2PLACEMENT3D(${point3(context, 0, 0, 0)},$,$)`)})`,
  );
  const out: Writer = { context, identity, products: [], members: new Map(), coverable: [] };
  const counts = { segments: 0, fittings: 0, components: 0, terminals: 0 };
  const skipped: string[] = [];
  for (const systemId of hvac.systemOrder) {
    const system = own(hvac.systems, systemId);
    const network = buildNetwork(hvac, systemId);
    appendAll(
      skipped,
      network.broken.map((item) => item.runId),
    );
    for (const node of network.nodes.values()) {
      const { run, geometry } = node;
      if (run.section === 'auto') {
        skipped.push(run.id);
        continue;
      }
      const section = run.section;
      const label = sectionLabel(section);
      for (const segment of geometry.segments)
        if (
          product(
            out,
            run,
            node.spec,
            'IFCDUCTSEGMENT',
            `${run.id}/seg-${segment.leg}`,
            `duct ${label}`,
            run.shape,
            extrudeBetween(context, segment.bodyFrom, segment.bodyTo, section),
            '.RIGIDSEGMENT.',
          ) !== null
        )
          counts.segments += 1;
      for (const elbow of geometry.elbows) {
        const before = unitVector(sub3(elbow.point, geometry.points[elbow.index - 1] as Vec3));
        const stub = minOf(sectionSize(section)) / 2;
        const [a, b] =
          elbow.radiusMm > 0 ? [elbow.arc[0] as Vec3, elbow.arc.at(-1) as Vec3] : [sub3(elbow.point, scale3(before, stub)), elbow.point];
        const solid = extrudeBetween(context, a, b, section);
        if (
          product(
            out,
            run,
            node.spec,
            'IFCDUCTFITTING',
            `${run.id}/elbow-${elbow.index}`,
            `elbow ${+elbow.angleDeg.toFixed(2)} deg`,
            elbow.fitting.type,
            solid,
            '.BEND.',
          ) !== null
        )
          counts.fittings += 1;
      }
      for (const child of node.children) {
        const at = pointAlong(geometry, child.atMm);
        const childRun = network.nodes.get(child.runId)?.run;
        const kind =
          child.kind === 'branch'
            ? '.JUNCTION.'
            : childRun !== undefined && JSON.stringify(childRun.section) !== JSON.stringify(section)
              ? '.TRANSITION.'
              : null;
        if (kind === null) continue;
        const half = scale3(at.direction, Math.max(1, minOf(sectionSize(section))) / 4);
        if (
          product(
            out,
            run,
            node.spec,
            'IFCDUCTFITTING',
            `${run.id}>${child.runId}`,
            kind === '.JUNCTION.' ? 'tee' : 'transition',
            kind === '.JUNCTION.' ? 'tee' : 'transition',
            extrudeBetween(context, sub3(at.point, half), add3(at.point, half), section),
            kind,
          ) !== null
        )
          counts.fittings += 1;
      }
      for (const component of node.components) {
        const at = pointAlong(geometry, component.atMm);
        const half = scale3(at.direction, component.lengthMm / 2);
        const [entity, listed] = COMPONENT_CLASS[component.type];
        const predefined = component.type === 'silencer' ? SILENCER_BY_SHAPE[section.shape] : listed;
        if (
          product(
            out,
            run,
            node.spec,
            entity,
            component.id,
            component.type,
            component.type,
            extrudeBetween(context, sub3(at.point, half), add3(at.point, half), section),
            predefined,
          ) !== null
        )
          counts.components += 1;
      }
      for (const terminal of node.terminals) {
        const at = pointAlong(geometry, terminal.atMm);
        const ref = product(
          out,
          run,
          node.spec,
          'IFCAIRTERMINAL',
          terminal.id,
          `${terminal.type} ${terminal.designFlowM3s} m3/s`,
          terminal.type,
          extrudeBetween(context, at.point, add3(at.point, [0, 0, -50]), section),
          TERMINAL_PREDEFINED[terminal.type],
        );
        if (ref === null) continue;
        counts.terminals += 1;
        const flow = system?.type === 'return' || system?.type === 'exhaust' ? '.SOURCE.' : '.SINK.';
        const port = context.writer.add(
          `IFCDISTRIBUTIONPORT('${context.guid(`${terminal.id}:port`)}',$,${ifcString(`${terminal.id} port`)},$,$,${identity},$,${flow},.DUCT.,.VENTILATION.)`,
        );
        context.writer.add(`IFCRELNESTS('${context.guid(`${terminal.id}:nests`)}',$,$,$,${ref},(${port}))`);
      }
    }
  }
  if (out.products.length > 0)
    context.writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:hvac')}',$,$,$,(${out.products.join(',')}),${spatialParent})`,
    );
  const coverings = writeCoverings(context, out.coverable);
  let systems = 0;
  for (const systemId of hvac.systemOrder) {
    const members = out.members.get(systemId);
    const system = own(hvac.systems, systemId);
    if (members === undefined || system === undefined) continue;
    const ref = context.writer.add(
      `IFCDISTRIBUTIONSYSTEM('${context.guid(`hvac:system:${systemId}`)}',$,${ifcString(system.name)},${ifcString(`HVAC ${system.type}`)},${ifcString(system.type)},$,${SYSTEM_PREDEFINED[system.type]})`,
    );
    context.writer.add(`IFCRELASSIGNSTOGROUP('${context.guid(`hvac:system-members:${systemId}`)}',$,$,$,(${members.join(',')}),$,${ref})`);
    systems += 1;
  }
  return {
    products: out.products,
    productCount: out.products.length,
    segmentCount: counts.segments,
    fittingCount: counts.fittings,
    componentCount: counts.components,
    terminalCount: counts.terminals,
    coveringCount: coverings,
    systemCount: systems,
    skippedRuns: [...new Set(skipped)],
  };
}
