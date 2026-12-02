/**
 * What a trapeze service is, read from its run (S3P-HSP-05): a pipe (02 RTE run), an HVAC duct run (`systems/hvac`, read only) or an electrical tray / containment
 * run (`systems/electrical`, read only). One shape for all three: the point and direction where the strut crosses it, the half extents across and up (insulation
 * included) the strut position and top are derived from, and the data its weight comes from. Nothing is stored: a moved or resized run re-derives it.
 * The raw data of the weight (duct section, spec gauge and insulation; tray cables) is kept here; `trapezeAnalysis.ts` turns it into a load.
 * @invariant pure; mm, kg, N
 */

import { maxOf } from '@lib/arrayExtrema';
import { own, ownValues } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, len3, scale3, sub3 } from '@lib/vec3';
import { coveringRows, outerSize } from '../hvac/flow/covering';
import { largestDimension, sectionSize } from '../hvac/flow/section';
import { getHvac, type DuctSection } from '../hvac/model';
import { ductGeometry, pointAlong } from '../hvac/route/geometry';
import { getElectrical } from '../electrical/model';
import { buildGraph } from '../electrical/graph/containmentGraph';
import { runGeometry } from '../electrical/route/runGeometry';
import { sectionOf } from '../electrical/route/entities';
import { getPiping } from '../../plant/piping/model';
import { pipeAt, runStations, type PipeAt } from './pipeData';
import type { TrapezeService } from './model';

export const CARRIER_KINDS = ['pipe', 'duct', 'tray'] as const;
export type CarrierKind = (typeof CARRIER_KINDS)[number];

/** The kind of a service (absent in files saved before ducts and trays = pipe). */
export const kindOf = (service: Pick<TrapezeService, 'kind'>): CarrierKind => (service.kind === undefined ? 'pipe' : service.kind);

/** A direction within this (|dz| of the unit vector) is horizontal: a numerical tolerance. */
const HORIZONTAL_DZ = 1e-6;

export interface Carrier {
  readonly kind: CarrierKind;
  readonly point: Vec3;
  readonly direction: Vec3;
  readonly leg: number;
  readonly horizontal: boolean;
  /** Half extent across the strut and up, insulation included, mm. */
  readonly halfWidthMm: number;
  readonly halfDepthMm: number;
  /** "DN100", "duct 600x300", "tray 300". */
  readonly label: string;
  /** Pipe DN (0 for ducts and trays: the rod size limit follows pipes only). */
  readonly dn: number;
  readonly pipe?: PipeAt;
  /** A duct: its sheet section, the spec gauge row thickness for it (absent = no row) and its insulation thickness, mm. */
  readonly duct?: {
    readonly section: DuctSection;
    readonly gaugeMm?: number;
    readonly insulationMm: number;
    /** Sheet density, kg/m3, and the note when it is an assumption (no or unknown spec material). */
    readonly densityKgM3: number;
    readonly densityNote?: string;
    /** Lining row id (its mass is not counted: rows carry no density) and the number of inline components on the run (no mass in the model). */
    readonly liningId?: string;
    readonly components: number;
  };
  /** A tray: the service's own mass per metre (absent = unknown), the kg/m of the cables routed over the leg and the tag of the first cable without a mass. */
  readonly tray?: { readonly selfKgPerM?: number; readonly cableKgPerM: number; readonly unweighedCable?: string };
  readonly lengthMm: number;
  /** Whether the run start / end is held by a port (counts as a support for tributary lengths). */
  readonly endsHeld: readonly [boolean, boolean];
}

export interface CarrierFailure {
  readonly code: 'HSP_LINE_UNKNOWN' | 'HSP_TRAPEZE_GEOMETRY';
  readonly reason: string;
}

interface Polyline {
  readonly points: readonly Vec3[];
}

/** The point and unit direction at `atMm` along a polyline, its leg and the total length. */
function alongPolyline(line: Polyline, atMm: number): { point: Vec3; direction: Vec3; leg: number; lengthMm: number } | null {
  let start = 0;
  const total = line.points.slice(1).reduce((sum, p, k) => sum + len3(sub3(p, line.points[k] as Vec3)), 0);
  for (let k = 0; k + 1 < line.points.length; k++) {
    const [a, b] = [line.points[k] as Vec3, line.points[k + 1] as Vec3];
    const length = len3(sub3(b, a));
    if (atMm <= start + length + 1e-9 && length > 0) {
      const direction = scale3(sub3(b, a), 1 / length);
      return { point: add3(a, scale3(direction, Math.max(0, atMm - start))), direction, leg: k, lengthMm: total };
    }
    start += length;
  }
  return null;
}

const STEEL_KG_M3 = 7850;
/** Sheet densities, kg/m3, by material name (handbook values: carbon / galvanized steel 7850, stainless 8000, aluminium 2700, copper 8960). */
const SHEET_DENSITIES: ReadonlyArray<readonly [RegExp, number]> = [
  [/alumin/i, 2700],
  [/stainless/i, 8000],
  [/copper/i, 8960],
  [/steel|galvan|iron/i, STEEL_KG_M3],
];

/** The sheet density of a spec's materials (the heaviest named one), or the steel value with the reason it is assumed. */
export function sheetDensity(materials: readonly string[]): { densityKgM3: number; note?: string } {
  const known = materials.flatMap((name) => {
    const hit = SHEET_DENSITIES.find(([pattern]) => pattern.test(name));
    return hit === undefined ? [] : [hit[1]];
  });
  if (known.length === 0)
    return {
      densityKgM3: STEEL_KG_M3,
      note:
        materials.length === 0
          ? 'spec names no material: steel 7850 kg/m3 assumed'
          : `spec material ${materials.join(', ')} has no known density: steel 7850 kg/m3 assumed`,
    };
  return { densityKgM3: maxOf(known) };
}

const horizontalOf = (direction: Vec3): boolean => Math.abs(direction[2]) <= HORIZONTAL_DZ;

function pipeCarrier(doc: CadDocument, runId: string, alongMm: number): Carrier | CarrierFailure {
  const run = own(getPiping(doc).runs, runId);
  if (run === undefined) return { code: 'HSP_LINE_UNKNOWN', reason: `no pipe run ${runId}` };
  const pipe = pipeAt(doc, run, alongMm);
  if (typeof pipe === 'string') return { code: 'HSP_LINE_UNKNOWN', reason: pipe };
  const half = pipe.odMm / 2 + pipe.insulationMm;
  return {
    kind: 'pipe',
    point: pipe.point,
    direction: pipe.direction,
    leg: pipe.leg,
    horizontal: pipe.horizontal,
    halfWidthMm: half,
    halfDepthMm: half,
    label: `DN${pipe.dn}`,
    dn: pipe.dn,
    pipe,
    lengthMm: runStations(run).lengthMm,
    endsHeld: [run.start.ref !== undefined, run.end.ref !== undefined],
  };
}

function ductCarrier(doc: CadDocument, runId: string, alongMm: number): Carrier | CarrierFailure {
  const hvac = getHvac(doc);
  const run = own(hvac.runs, runId);
  if (run === undefined) return { code: 'HSP_LINE_UNKNOWN', reason: `no duct run ${runId}` };
  const spec = own(hvac.specs, run.specId);
  if (spec === undefined) return { code: 'HSP_LINE_UNKNOWN', reason: `duct run ${runId}: spec ${run.specId} is missing` };
  if (run.section === 'auto')
    return { code: 'HSP_TRAPEZE_GEOMETRY', reason: `duct run ${runId} is not sized (size_ducts): its section and weight are unknown` };
  const geometry = ductGeometry(run, spec);
  if (!geometry.ok) return { code: 'HSP_TRAPEZE_GEOMETRY', reason: `duct run ${runId}: ${geometry.reason}` };
  if (!(alongMm >= 0 && alongMm <= geometry.lengthMm + 1e-6))
    return { code: 'HSP_LINE_UNKNOWN', reason: `${alongMm} mm is outside duct run ${runId} (${+geometry.lengthMm.toFixed(3)} mm)` };
  const at = pointAlong(geometry, alongMm);
  const covering = coveringRows(run, spec);
  const insulationMm = typeof covering === 'string' || covering.insulation === undefined ? 0 : covering.insulation.thicknessMm;
  const [width, height] = outerSize(run.section, insulationMm);
  const gauge = spec.gauges.find((row) => row.maxSizeMm >= largestDimension(run.section as DuctSection) - 1e-9);
  const [sizeWidth, sizeHeight] = sectionSize(run.section);
  const sheet = sheetDensity(spec.materials);
  const components = ownValues(hvac.components, Object.keys(hvac.components)).filter((component) => component.runId === runId).length;
  return {
    kind: 'duct',
    ...at,
    horizontal: horizontalOf(at.direction),
    halfWidthMm: width / 2,
    halfDepthMm: height / 2,
    label: `duct ${sizeWidth}x${sizeHeight}`,
    dn: 0,
    duct: {
      section: run.section,
      ...(gauge === undefined ? {} : { gaugeMm: gauge.thicknessMm }),
      insulationMm,
      densityKgM3: sheet.densityKgM3,
      ...(sheet.note === undefined ? {} : { densityNote: sheet.note }),
      ...(run.liningId === undefined ? {} : { liningId: run.liningId }),
      components,
    },
    lengthMm: geometry.lengthMm,
    endsHeld: [run.from.kind !== 'point', run.toPortId !== undefined],
  };
}

function trayCarrier(doc: CadDocument, runId: string, alongMm: number, selfKgPerM: number | undefined): Carrier | CarrierFailure {
  const electrical = getElectrical(doc);
  const run = own(electrical.runs, runId);
  if (run === undefined) return { code: 'HSP_LINE_UNKNOWN', reason: `no containment run ${runId}` };
  const spec = own(electrical.specs, run.specId);
  if (spec === undefined) return { code: 'HSP_LINE_UNKNOWN', reason: `containment run ${runId}: spec ${run.specId} is missing` };
  const geometry = runGeometry(run, spec);
  if (!geometry.ok) return { code: 'HSP_TRAPEZE_GEOMETRY', reason: `containment run ${runId}: ${geometry.reason}` };
  const at = alongPolyline(geometry, alongMm);
  if (at === null) return { code: 'HSP_LINE_UNKNOWN', reason: `${alongMm} mm is outside containment run ${runId}` };
  const section = sectionOf(run, spec, at.leg);
  if (section === null)
    return { code: 'HSP_TRAPEZE_GEOMETRY', reason: `containment run ${runId}: spec ${spec.id} gives no section for leg ${at.leg}` };
  const here = buildGraph(electrical).edges.filter(
    (edge) =>
      edge.runId === runId &&
      edge.leg === at.leg &&
      len3(sub3(edge.from, at.point)) + len3(sub3(at.point, edge.to)) <= edge.lengthMm + 1e-6,
  );
  const hereIds = new Set(here.map((edge) => edge.id));
  const cables = ownValues(electrical.cables, electrical.cableOrder).filter((cable) =>
    own(electrical.paths, cable.id)?.edgeIds.some((edge) => hereIds.has(edge)),
  );
  const unweighed = cables.find((cable) => cable.kgPerM === undefined);
  return {
    kind: 'tray',
    point: at.point,
    direction: at.direction,
    leg: at.leg,
    horizontal: horizontalOf(at.direction),
    halfWidthMm: section.size[0] / 2,
    halfDepthMm: section.size[1] / 2,
    label: `${run.type} ${section.size[0]}`,
    dn: 0,
    tray: {
      ...(selfKgPerM === undefined ? {} : { selfKgPerM }),
      cableKgPerM: cables.reduce((sum, cable) => sum + (cable.kgPerM === undefined ? 0 : cable.kgPerM), 0),
      ...(unweighed === undefined ? {} : { unweighedCable: unweighed.tag }),
    },
    lengthMm: at.lengthMm,
    endsHeld: [false, false],
  };
}

/** The carrier a service names, where the strut crosses it at `alongMm`, or why it cannot be read. */
export function carrierAt(
  doc: CadDocument,
  service: Pick<TrapezeService, 'runId' | 'kind' | 'kgPerM'>,
  alongMm: number,
): Carrier | CarrierFailure {
  switch (kindOf(service)) {
    case 'duct':
      return ductCarrier(doc, service.runId, alongMm);
    case 'tray':
      return trayCarrier(doc, service.runId, alongMm, service.kgPerM);
    default:
      return pipeCarrier(doc, service.runId, alongMm);
  }
}
