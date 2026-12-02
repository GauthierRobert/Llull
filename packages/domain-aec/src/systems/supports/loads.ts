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
import { getSupports, type PlacedSupport } from './model';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { resolveSupport, type ResolvedSupport } from './resolve';
import { runStations } from './pipeData';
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

/**
 * Tributary length (m) of each support that still resolves, by support id: half the distance to each neighbouring resolved support; a run end on a port
 * (nozzle, tie-in, another run) counts as a support, a free end (open, capped, blind) does not — the last support carries that overhang in full.
 */
export function tributarySpans(doc: CadDocument): Map<string, number> {
  const supports = getSupports(doc);
  const bars = collectSteelBars(doc);
  const byRun = new Map<string, PlacedSupport[]>();
  for (const support of ownValues(supports.supports, supports.supportOrder)) {
    if (!resolveSupport(doc, support, bars).ok) continue;
    byRun.set(support.runId, [...(byRun.get(support.runId) ?? []), support]);
  }
  const spans = new Map<string, number>();
  for (const [runId, list] of byRun) {
    const run = own(getPiping(doc).runs, runId);
    if (run === undefined) continue;
    const length = runStations(run).lengthMm;
    const sorted = [...list].sort((a, b) => a.alongMm - b.alongMm);
    sorted.forEach((support, k) => {
      const previous = sorted[k - 1];
      const next = sorted[k + 1];
      const before =
        previous !== undefined
          ? (support.alongMm - previous.alongMm) / 2
          : run.start.ref !== undefined
            ? support.alongMm / 2
            : support.alongMm;
      const after =
        next !== undefined
          ? (next.alongMm - support.alongMm) / 2
          : run.end.ref !== undefined
            ? (length - support.alongMm) / 2
            : length - support.alongMm;
      spans.set(support.id, (before + after) / 1000);
    });
  }
  return spans;
}

/** Trunnion bending moment, N m: F (N) x lever (mm) / 1000. */
export const trunnionMomentNm = (forceN: number, leverMm: number): number => (forceN * leverMm) / 1000;

export interface SupportLoad {
  readonly loadN: number | null;
  readonly spanM: number;
  readonly mass: MassPerM;
  readonly momentNm?: number;
  readonly note?: string;
}

/** Weight load of `resolved`: tributary span x mass per m x g. */
export function weightLoad(
  resolved: ResolvedSupport,
  spanM: number,
  contents: Contents,
  insulationDensityKgM3: number | undefined,
): SupportLoad {
  const insulated = resolved.pipe.insulationMm > 0;
  const mass = massPerM(resolved.pipe.odMm, resolved.pipe.wallMm, contents, resolved.pipe.insulationMm, insulationDensityKgM3 ?? 0);
  const total = mass.steelKgPerM + mass.contentsKgPerM + mass.insulationKgPerM;
  const loadN = insulated && insulationDensityKgM3 === undefined ? null : total * spanM * GRAVITY;
  return withMoment(resolved, { loadN, spanM, mass, ...(loadN === null ? { note: 'insulated line: give insulationDensityKgM3' } : {}) });
}

function withMoment(resolved: ResolvedSupport, load: SupportLoad): SupportLoad {
  const trunnion = resolved.parts.find((part) => part.row.leverMm !== undefined);
  return trunnion === undefined || load.loadN === null
    ? load
    : { ...load, momentNm: trunnionMomentNm(load.loadN, trunnion.row.leverMm as number) };
}

/** Load from a recorded stress result: the vertical reaction |Fz| of the record whose supports include `stressSupportId` (largest over the cases, or `caseName`). */
export function stressLoad(
  doc: CadDocument,
  resolved: ResolvedSupport,
  spanM: number,
  modelId: string,
  stressSupportId: string | undefined,
  caseName: string | undefined,
): SupportLoad {
  const mass = massPerM(resolved.pipe.odMm, resolved.pipe.wallMm, 'empty', 0, 0);
  const recorded = getStress(doc).models[modelId]?.recorded;
  if (recorded === undefined) return { loadN: null, spanM, mass, note: `stress model ${modelId} has no recorded results` };
  if (stressSupportId === undefined) return { loadN: null, spanM, mass, note: 'not mapped to a stress model support' };
  const rows = recorded.supportLoads.filter(
    (row) => row.supportIds.includes(stressSupportId) && (caseName === undefined || row.case === caseName),
  );
  if (rows.length === 0) return { loadN: null, spanM, mass, note: `no recorded load for ${stressSupportId}` };
  return withMoment(resolved, { loadN: maxOf(rows.map((row) => Math.abs(row.forceN[2]))), spanM, mass });
}
