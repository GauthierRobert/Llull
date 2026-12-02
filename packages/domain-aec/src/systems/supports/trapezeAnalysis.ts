/**
 * Trapeze analysis (FR-SVC-11, TR-SVC-05): the load of every service (tributary weight, a recorded stress reaction or the service's own recorded `loadN`), the strut as
 * a simply supported beam under those point loads and the recorded point loads, the rods / posts in tension (compression) and their picked or fixed catalogue
 * rows, and the findings with their stable codes. Stable codes: HSP_TRAPEZE_OVERSTRESS (alias of SVC_SUPPORT_OVERSTRESS), HSP_TRAPEZE_DEFLECTION
 * (SVC_SUPPORT_DEFLECTION), HSP_ROD_UNDERSIZED (SVC_ROD_UNDERSIZED), plus the plugin's HSP_OVERLOADED, HSP_UNVERIFIED_RATING, HSP_LOAD_UNKNOWN.
 * @invariant pure; N, mm, MPa
 */

import { maxOf } from '@lib/arrayExtrema';
import type { CadDocument } from '@core/model/types';
import { GRAVITY, pipeWeightLoad, recordedLoad, serviceKey, type LoadOptions } from './loads';
import { kindOf, type Carrier } from './carriers';
import { sectionArea, sectionPerimeter } from '../hvac/flow/section';
import { outerSize } from '../hvac/flow/covering';
import type { DuctSection } from '../hvac/model';
import { catalogRows, type ResolvedTrapeze } from './resolveTrapeze';
import { checkStrut, pickConnector, simpleBeam, type BeamLoad, type BeamResult, type ConnectorPick, type StrutCheck } from './strut';

/** Span / deflection a strut must keep at least (L / 240) unless the check names another limit. */
export const DEFAULT_DEFLECTION_LIMIT = 240;

export interface ServiceLoad {
  readonly index: number;
  readonly kind: 'pipe' | 'duct' | 'tray';
  /** "DN100", "duct 600x300", "tray 300". */
  readonly label: string;
  readonly runId: string;
  readonly alongMm: number;
  readonly xMm: number;
  readonly loadN: number | null;
  readonly spanM: number;
  /** True when the load is the service's own recorded `loadN` (not derived). */
  readonly recorded: boolean;
  readonly note?: string;
}

export interface RodCheck {
  readonly side: 'left' | 'right';
  readonly tensionN: number;
  readonly utilisation?: number;
  /** Utilisation of the structure part (beam clamp, base plate) under the same tension. */
  readonly structureUtilisation?: number;
}

export interface TrapezeAnalysis {
  /** False when a service load is unknown (the beam is not analysed). */
  readonly complete: boolean;
  readonly services: readonly ServiceLoad[];
  readonly totalLoadN: number;
  readonly strutWeightN: number;
  readonly beam?: BeamResult;
  readonly strut?: StrutCheck;
  readonly connector?: ConnectorPick | null;
  readonly rods: readonly RodCheck[];
}

/** Load of a duct or tray over `spanM` (null with a note when a mass is unknown): sheet (spec material density) + insulation of a duct, own mass + cables of a tray. Flanges, hangers and contents are not counted. */
function carrierLoad(carrier: Carrier, spanM: number, insulationDensityKgM3: number | undefined): { loadN: number | null; note?: string } {
  const unknown = (note: string): { loadN: null; note: string } => ({ loadN: null, note });
  if (carrier.duct !== undefined) {
    const { section, gaugeMm, insulationMm, densityKgM3, densityNote, liningId, components } = carrier.duct;
    if (gaugeMm === undefined) return unknown('the spec has no gauge row for this duct size');
    let kgPerM = (sectionPerimeter(section) / 1000) * (gaugeMm / 1000) * densityKgM3;
    if (insulationMm > 0) {
      if (insulationDensityKgM3 === undefined) return unknown('insulated duct: give insulationDensityKgM3');
      const [width, height] = outerSize(section, insulationMm);
      const grown: DuctSection =
        section.shape === 'round'
          ? { shape: 'round', diameterMm: width }
          : section.shape === 'rect'
            ? { shape: 'rect', widthMm: width, depthMm: height }
            : { shape: 'flat_oval', majorMm: width, minorMm: height };
      kgPerM += ((sectionArea(grown) - sectionArea(section)) / 1e6) * insulationDensityKgM3;
    }
    const notes = [
      ...(densityNote === undefined ? [] : [densityNote]),
      ...(liningId === undefined ? [] : [`lining ${liningId} mass not counted (the covering row has no density)`]),
      ...(components === 0
        ? []
        : [`${components} inline component(s) on the run (dampers, silencers) not counted: the model carries no mass for them`]),
    ];
    return { loadN: kgPerM * spanM * GRAVITY, ...(notes.length === 0 ? {} : { note: notes.join('; ') }) };
  }
  const tray = carrier.tray;
  if (tray === undefined) return unknown('no mass data');
  if (tray.selfKgPerM === undefined)
    return unknown('tray mass unknown (the electrical model has none): give kgPerM on the service or its loadN');
  if (tray.unweighedCable !== undefined) return unknown(`cable ${tray.unweighedCable} on the tray has no kgPerM`);
  return { loadN: (tray.selfKgPerM + tray.cableKgPerM) * spanM * GRAVITY };
}

function serviceLoads(
  doc: CadDocument,
  resolved: ResolvedTrapeze,
  spans: ReadonlyMap<string, number>,
  options: LoadOptions,
): ServiceLoad[] {
  const { trapeze } = resolved;
  return resolved.services.map((item) => {
    const tributary = spans.get(serviceKey(trapeze.id, item.index));
    const spanM = tributary === undefined ? 0 : tributary;
    const base = {
      index: item.index,
      kind: kindOf(item.service),
      label: item.carrier.label,
      runId: item.service.runId,
      alongMm: item.alongMm,
      xMm: item.xMm,
      spanM,
    };
    if (item.service.loadN !== undefined) return { ...base, loadN: item.service.loadN, recorded: true };
    const mapped =
      options.stressSupportIds?.[serviceKey(trapeze.id, item.index)] ?? options.stressSupportIds?.[serviceKey(trapeze.mark, item.index)];
    const { carrier } = item;
    const load =
      carrier.pipe === undefined
        ? carrierLoad(carrier, spanM, options.insulationDensityKgM3)
        : options.source === 'weight'
          ? pipeWeightLoad(carrier.pipe, spanM, options.contents, options.insulationDensityKgM3)
          : recordedLoad(doc, carrier.pipe, spanM, options.modelId as string, mapped, options.caseName);
    return { ...base, loadN: load.loadN, recorded: false, ...(load.note === undefined ? {} : { note: load.note }) };
  });
}

/** Loads, beam, strut check, rods and structure parts of a resolved trapeze. */
export function analyseTrapeze(
  doc: CadDocument,
  resolved: ResolvedTrapeze,
  spans: ReadonlyMap<string, number>,
  options: LoadOptions,
): TrapezeAnalysis {
  const { trapeze } = resolved;
  const services = serviceLoads(doc, resolved, spans, options);
  const strutKgPerM = resolved.strut.row.weightKgPerM;
  const strutWeightN = ((strutKgPerM === undefined ? 0 : strutKgPerM) * trapeze.spanMm * GRAVITY) / 1000;
  if (services.some((item) => item.loadN === null)) return { complete: false, services, totalLoadN: 0, strutWeightN, rods: [] };
  const loads: BeamLoad[] = [
    ...services.map((item) => ({ xMm: item.xMm, loadN: item.loadN as number })),
    ...trapeze.pointLoads.map((item) => ({ xMm: item.positionMm, loadN: item.loadN })),
  ];
  const beam = simpleBeam(trapeze.spanMm, loads);
  const strut = checkStrut(resolved.strut.row, trapeze.spanMm, loads, beam);
  const tensions: Array<['left' | 'right', number]> = [
    ['left', beam.reactionLeftN + strutWeightN / 2],
    ['right', beam.reactionRightN + strutWeightN / 2],
  ];
  const connector = pickConnector(
    catalogRows(doc, trapeze.connectorType ?? (trapeze.mounting === 'hung' ? 'rod' : 'post')),
    trapeze.connectorDiameter,
    maxOf(tensions.map(([, tension]) => tension)),
    resolved.maxDn,
  );
  const rods = tensions.map(
    ([side, tensionN]): RodCheck => ({
      side,
      tensionN,
      ...(connector === null ? {} : { utilisation: tensionN / connector.row.ratedLoadN }),
      ...(resolved.structure === undefined ? {} : { structureUtilisation: tensionN / resolved.structure.row.ratedLoadN }),
    }),
  );
  return {
    complete: true,
    services,
    totalLoadN: loads.reduce((sum, item) => sum + item.loadN, 0),
    strutWeightN,
    beam,
    strut,
    connector,
    rods,
  };
}

export interface TrapezeFinding {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly ids: readonly string[];
  readonly detail: Record<string, unknown>;
}

/** Findings of one analysed trapeze (the strut, the rods / posts, the structure parts, unverified ratings, unknown loads). */
export function trapezeFindings(resolved: ResolvedTrapeze, analysis: TrapezeAnalysis, deflectionLimit: number): TrapezeFinding[] {
  const { trapeze } = resolved;
  const mark = trapeze.mark;
  const ids = [trapeze.id];
  const out: TrapezeFinding[] = [];
  const rowKind = trapeze.mounting === 'hung' ? 'rod' : 'post';
  for (const [label, entry] of [
    ['strut', resolved.strut],
    ['structure part', resolved.structure],
  ] as const)
    if (entry !== undefined && entry.row.source === undefined)
      out.push({
        code: 'HSP_UNVERIFIED_RATING',
        severity: 'warning',
        message: `${mark}: ${label} ${entry.row.type} has no source`,
        ids,
        detail: { component: entry.row.type, catalogId: entry.catalogId },
      });
  for (const item of analysis.services.filter((candidate) => candidate.loadN === null))
    out.push({
      code: 'HSP_LOAD_UNKNOWN',
      severity: 'warning',
      message: `${mark}: service ${item.index + 1}: ${item.note ?? 'no load'}`,
      ids,
      detail: { service: item.index },
    });
  if (!analysis.complete || analysis.strut === undefined || analysis.connector === undefined) return out;
  const { strut, connector } = analysis;
  if (strut.missing.length > 0)
    out.push({
      code: 'HSP_TRAPEZE_SECTION_MISSING',
      severity: 'warning',
      message: `${mark}: strut ${trapeze.strut} lacks ${strut.missing.join(', ')}: not fully checked`,
      ids,
      detail: { missing: strut.missing },
    });
  if (strut.utilisation !== undefined && strut.utilisation > 1)
    out.push({
      code: 'HSP_TRAPEZE_OVERSTRESS',
      severity: 'error',
      message: `${mark}: strut ${trapeze.strut} at ${strut.utilisation.toFixed(4)} of its allowable bending`,
      ids,
      detail: {
        utilisation: strut.utilisation,
        stressMpa: strut.stressMpa ?? null,
        momentNm: analysis.beam === undefined ? 0 : analysis.beam.momentNmm / 1000,
      },
    });
  if (strut.spanOverDeflection !== undefined && strut.spanOverDeflection < deflectionLimit)
    out.push({
      code: 'HSP_TRAPEZE_DEFLECTION',
      severity: 'error',
      message: `${mark}: strut deflection L/${Math.round(strut.spanOverDeflection)} is beyond L/${deflectionLimit}`,
      ids,
      detail: { spanOverDeflection: strut.spanOverDeflection, deflectionMm: strut.deflectionMm ?? null, limit: deflectionLimit },
    });
  if (connector === null)
    out.push({
      code: 'HSP_ROD_UNDERSIZED',
      severity: 'error',
      message: `${mark}: no ${trapeze.connectorType ?? rowKind} row${trapeze.connectorDiameter === undefined ? '' : ` of diameter ${trapeze.connectorDiameter}`} in the catalogues`,
      ids,
      detail: {},
    });
  else {
    if (connector.row.source === undefined)
      out.push({
        code: 'HSP_UNVERIFIED_RATING',
        severity: 'warning',
        message: `${mark}: ${connector.row.type} rating has no source`,
        ids,
        detail: { component: connector.row.type, catalogId: connector.catalogId },
      });
    const worst = maxOf(analysis.rods.map((rod) => rod.tensionN));
    if (!connector.adequate)
      out.push({
        code: 'HSP_ROD_UNDERSIZED',
        severity: 'error',
        message: `${mark}: ${rowKind} ${connector.row.diameter ?? connector.row.type} carries ${connector.row.ratedLoadN} N, needs ${+worst.toFixed(2)} N${connector.row.maxPipeDn !== undefined && resolved.maxDn > connector.row.maxPipeDn ? ` and is limited to DN${connector.row.maxPipeDn} (pipes up to DN${resolved.maxDn})` : ''}`,
        ids,
        detail: {
          tensionN: worst,
          ratedLoadN: connector.row.ratedLoadN,
          diameter: connector.row.diameter ?? null,
          maxPipeDn: connector.row.maxPipeDn ?? null,
          fixed: connector.fixed,
        },
      });
  }
  for (const rod of analysis.rods.filter((candidate) => candidate.structureUtilisation !== undefined && candidate.structureUtilisation > 1))
    out.push({
      code: 'HSP_OVERLOADED',
      severity: 'error',
      message: `${mark}: ${trapeze.structureType ?? 'structure part'} (${rod.side}) at ${(rod.structureUtilisation as number).toFixed(4)} of its rated load`,
      ids,
      detail: { component: trapeze.structureType ?? null, side: rod.side, utilisation: rod.structureUtilisation as number },
    });
  return out;
}

/** The governing component of an analysed trapeze: the largest utilisation among the strut, the rod / post and the structure part. */
export function governingOf(
  analysis: TrapezeAnalysis,
  trapezeStrut: string,
  connectorType: string,
): { utilisation: number; governing: string } | null {
  const candidates: Array<{ utilisation: number; governing: string }> = [];
  if (analysis.strut?.utilisation !== undefined) candidates.push({ utilisation: analysis.strut.utilisation, governing: trapezeStrut });
  const rod = maxOf([0, ...analysis.rods.flatMap((item) => (item.utilisation === undefined ? [] : [item.utilisation]))]);
  if (analysis.connector !== undefined && analysis.connector !== null) candidates.push({ utilisation: rod, governing: connectorType });
  const part = maxOf([0, ...analysis.rods.flatMap((item) => (item.structureUtilisation === undefined ? [] : [item.structureUtilisation]))]);
  if (part > 0) candidates.push({ utilisation: part, governing: 'structure part' });
  return candidates.length === 0 ? null : candidates.reduce((best, item) => (item.utilisation > best.utilisation ? item : best));
}

/** The data row of an analysed trapeze (`place_trapeze`, `check_supports`, `support_loads`): geometry, loads, statics, rods and the governing utilisation. */
export function trapezeRow(resolved: ResolvedTrapeze, analysis: TrapezeAnalysis): Record<string, unknown> {
  const { trapeze } = resolved;
  const governing = governingOf(analysis, trapeze.strut, analysis.connector?.row.type ?? 'rod');
  const connector = analysis.connector;
  return {
    id: trapeze.id,
    mark: trapeze.mark,
    type: 'trapeze',
    strut: trapeze.strut,
    mounting: trapeze.mounting,
    spanMm: trapeze.spanMm,
    strutTopMm: resolved.topMm,
    services: analysis.services.map((item) => ({ ...item })),
    pointLoads: trapeze.pointLoads.map((item) => ({ ...item })),
    rods: resolved.rods.map((rod) => ({
      side: rod.side,
      lengthMm: rod.lengthMm,
      bearsOn: rod.bearing.label,
      steelLevelMm: rod.bearing.steelLevelMm,
      ...(rod.bearing.memberId === undefined ? {} : { memberId: rod.bearing.memberId }),
      ...(analysis.rods.find((check) => check.side === rod.side) ?? {}),
      ...(connector === undefined || connector === null
        ? {}
        : {
            type: connector.row.type,
            diameter: connector.row.diameter ?? null,
            ratedLoadN: connector.row.ratedLoadN,
            catalogId: connector.catalogId,
          }),
    })),
    loadN: analysis.complete ? analysis.totalLoadN : null,
    strutWeightN: analysis.strutWeightN,
    ...(analysis.beam === undefined
      ? {}
      : {
          reactionLeftN: analysis.beam.reactionLeftN,
          reactionRightN: analysis.beam.reactionRightN,
          momentNm: analysis.beam.momentNmm / 1000,
          momentAtMm: analysis.beam.momentAtMm,
        }),
    ...(analysis.strut === undefined
      ? {}
      : {
          ...(analysis.strut.stressMpa === undefined ? {} : { stressMpa: analysis.strut.stressMpa }),
          ...(analysis.strut.utilisation === undefined ? {} : { strutUtilisation: analysis.strut.utilisation }),
          ...(analysis.strut.deflectionMm === undefined ? {} : { deflectionMm: analysis.strut.deflectionMm }),
          ...(analysis.strut.spanOverDeflection === undefined ? {} : { spanOverDeflection: analysis.strut.spanOverDeflection }),
        }),
    ...(governing === null ? {} : governing),
  };
}
