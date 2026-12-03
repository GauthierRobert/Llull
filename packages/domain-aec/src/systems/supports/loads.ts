/**
 * Support loads (FR-S3P-12, §5.3): the tributary length of a support is half the distance to each neighbouring resolved support on its run (a run end on a
 * port carries its half; a free end is carried in full by the last support); load = (pipe steel + contents + insulation) per m x tributary length x g, with steel
 * pi (OD - t) t rho_steel, contents pi/4 (OD - 2t)^2 rho, insulation pi/4 ((OD + 2i)^2 - OD^2) rho_insulation. A trunnion adds the moment F x lever.
 * Source "stress" reads the recorded support loads of a pipe stress model (07 PST) through an explicit map to its supports.
 * @invariant pure; N, m, kg/m; standard gravity 9.80665 m/s2, carbon steel 7850 kg/m3, water 998.2 kg/m3 at 20 degC (physical constants)
 */

import { own, ownValues } from '../shared/own';
import { maxOf } from '@lib/arrayExtrema';
import type { CadDocument } from '@core/model/types';
import { getStress } from '../../plant/stress/model/store';
import { getSupports } from './model';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { resolveSupport, type ResolvedSupport } from './resolve';
import { kindOf } from './carriers';
import { resolveTrapeze } from './resolveTrapeze';
import { resolveDesigned } from './designed/resolve';
import { runStations, type PipeAt } from './pipeData';
import { getPiping } from '../../plant/piping/model';

export const GRAVITY = 9.80665;
export const STEEL_DENSITY = 7850;
export const WATER_DENSITY = 998.2;

export type Contents = 'empty' | 'water' | { readonly densityKgM3: number };

export interface MassPerM {
  readonly steelKgPerM: number;
  readonly contentsKgPerM: number;
  readonly insulationKgPerM: number;
}

/** Masses per metre of the pipe at `od` / `wall` (mm). */
export function massPerM(odMm: number, wallMm: number, contents: Contents, insulationMm: number, insulationDensityKgM3: number): MassPerM {
  const density = contents === 'empty' ? 0 : contents === 'water' ? WATER_DENSITY : contents.densityKgM3;
  const inner = (odMm - 2 * wallMm) / 1000;
  const outer = (odMm + 2 * insulationMm) / 1000;
  return {
    steelKgPerM: Math.PI * (odMm - wallMm) * wallMm * STEEL_DENSITY * 1e-6,
    contentsKgPerM: (Math.PI / 4) * inner * inner * density,
    insulationKgPerM: (Math.PI / 4) * (outer * outer - (odMm / 1000) * (odMm / 1000)) * insulationDensityKgM3,
  };
}

/** Key of one service of a trapeze in the tributary map and in the stress-support map: `<trapeze id or mark>#<service index from 0>`. */
/** Key of a designed support in the tributary map. */
export const designedKey = (designedId: string): string => `${designedId}#0`;

export const serviceKey = (trapezeId: string, index: number): string => `${trapezeId}#${index}`;

/**
 * Tributary length (m) of each support that still resolves, by support id (a trapeze service by `serviceKey`): half the distance to each neighbouring resolved
 * support or trapeze service on its run; a run end on a port (nozzle, tie-in, another run) counts as a support, a free end (open, capped, blind) does not —
 * the last support carries that overhang in full.
 */
export function tributarySpans(doc: CadDocument): Map<string, number> {
  const supports = getSupports(doc);
  const bars = collectSteelBars(doc);
  interface Station {
    readonly key: string;
    readonly alongMm: number;
  }
  interface RunStations {
    readonly lengthMm: number;
    readonly held: readonly [boolean, boolean];
    readonly stations: Station[];
  }
  const byRun = new Map<string, RunStations>();
  const add = (runKey: string, lengthMm: number, held: readonly [boolean, boolean], station: Station): void => {
    const known = byRun.get(runKey);
    if (known === undefined) byRun.set(runKey, { lengthMm, held, stations: [station] });
    else known.stations.push(station);
  };
  for (const support of ownValues(supports.supports, supports.supportOrder)) {
    const run = own(getPiping(doc).runs, support.runId);
    if (run !== undefined && resolveSupport(doc, support, bars).ok)
      add(`pipe:${support.runId}`, runStations(run).lengthMm, [run.start.ref !== undefined, run.end.ref !== undefined], {
        key: support.id,
        alongMm: support.alongMm,
      });
  }
  for (const trapeze of ownValues(supports.trapezes, supports.trapezeOrder)) {
    const resolved = resolveTrapeze(doc, trapeze, bars);
    if (resolved.ok)
      for (const item of resolved.services)
        add(`${kindOf(item.service)}:${item.service.runId}`, item.carrier.lengthMm, item.carrier.endsHeld, {
          key: serviceKey(trapeze.id, item.index),
          alongMm: item.alongMm,
        });
  }
  for (const designed of ownValues(supports.designed, supports.designedOrder)) {
    const resolved = resolveDesigned(doc, designed);
    const run = own(getPiping(doc).runs, designed.runId);
    if (resolved.ok && run !== undefined)
      add(`pipe:${designed.runId}`, runStations(run).lengthMm, [run.start.ref !== undefined, run.end.ref !== undefined], {
        key: designedKey(designed.id),
        alongMm: designed.alongMm,
      });
  }
  const spans = new Map<string, number>();
  for (const { lengthMm: length, held, stations } of byRun.values()) {
    const sorted = [...stations].sort((a, b) => a.alongMm - b.alongMm);
    sorted.forEach((support, k) => {
      const previous = sorted[k - 1];
      const next = sorted[k + 1];
      const before = previous !== undefined ? (support.alongMm - previous.alongMm) / 2 : held[0] ? support.alongMm / 2 : support.alongMm;
      const after =
        next !== undefined ? (next.alongMm - support.alongMm) / 2 : held[1] ? (length - support.alongMm) / 2 : length - support.alongMm;
      spans.set(support.key, (before + after) / 1000);
    });
  }
  return spans;
}

/** Trunnion bending moment, N m: F (N) x lever (mm) / 1000. */
export const trunnionMomentNm = (forceN: number, leverMm: number): number => (forceN * leverMm) / 1000;

/** What `support_loads` / `check_supports` read the loads from. */
export interface LoadOptions {
  readonly source: 'weight' | 'stress';
  readonly contents: Contents;
  readonly insulationDensityKgM3?: number | undefined;
  readonly modelId?: string | undefined;
  readonly caseName?: string | undefined;
  readonly stressSupportIds?: Readonly<Record<string, string>> | undefined;
}

export interface SupportLoad {
  readonly loadN: number | null;
  readonly spanM: number;
  readonly mass: MassPerM;
  readonly momentNm?: number;
  readonly note?: string;
}

/** Weight load of the pipe `pipe` over `spanM`: mass per m x span x g (null on an insulated line without insulation density). */
export function pipeWeightLoad(pipe: PipeAt, spanM: number, contents: Contents, insulationDensityKgM3: number | undefined): SupportLoad {
  const insulated = pipe.insulationMm > 0;
  const mass = massPerM(pipe.odMm, pipe.wallMm, contents, pipe.insulationMm, insulationDensityKgM3 ?? 0);
  const total = mass.steelKgPerM + mass.contentsKgPerM + mass.insulationKgPerM;
  const loadN = insulated && insulationDensityKgM3 === undefined ? null : total * spanM * GRAVITY;
  return { loadN, spanM, mass, ...(loadN === null ? { note: 'insulated line: give insulationDensityKgM3' } : {}) };
}

/** Weight load of `resolved`: tributary span x mass per m x g. */
export const weightLoad = (
  resolved: ResolvedSupport,
  spanM: number,
  contents: Contents,
  insulationDensityKgM3: number | undefined,
): SupportLoad => withMoment(resolved, pipeWeightLoad(resolved.pipe, spanM, contents, insulationDensityKgM3));

function withMoment(resolved: ResolvedSupport, load: SupportLoad): SupportLoad {
  const trunnion = resolved.parts.find((part) => part.row.leverMm !== undefined);
  return trunnion === undefined || load.loadN === null
    ? load
    : { ...load, momentNm: trunnionMomentNm(load.loadN, trunnion.row.leverMm as number) };
}

/** Load from a recorded stress result: the vertical reaction |Fz| of the record whose supports include `stressSupportId` (largest over the cases, or `caseName`). */
export function recordedLoad(
  doc: CadDocument,
  pipe: PipeAt,
  spanM: number,
  modelId: string,
  stressSupportId: string | undefined,
  caseName: string | undefined,
): SupportLoad {
  const mass = massPerM(pipe.odMm, pipe.wallMm, 'empty', 0, 0);
  const recorded = getStress(doc).models[modelId]?.recorded;
  if (recorded === undefined) return { loadN: null, spanM, mass, note: `stress model ${modelId} has no recorded results` };
  if (stressSupportId === undefined) return { loadN: null, spanM, mass, note: 'not mapped to a stress model support' };
  const rows = recorded.supportLoads.filter(
    (row) => row.supportIds.includes(stressSupportId) && (caseName === undefined || row.case === caseName),
  );
  if (rows.length === 0) return { loadN: null, spanM, mass, note: `no recorded load for ${stressSupportId}` };
  return { loadN: maxOf(rows.map((row) => Math.abs(row.forceN[2]))), spanM, mass };
}

/** Load of a support from a recorded stress result, with the trunnion moment. */
export const stressLoad = (
  doc: CadDocument,
  resolved: ResolvedSupport,
  spanM: number,
  modelId: string,
  stressSupportId: string | undefined,
  caseName: string | undefined,
): SupportLoad => withMoment(resolved, recordedLoad(doc, resolved.pipe, spanM, modelId, stressSupportId, caseName));
