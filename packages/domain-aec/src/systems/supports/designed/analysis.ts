/**
 * Statics of a designed support (FR-SVC-11): the pipe weight over its tributary span as one point load P on the frame. Goal post: beam simply supported on the two posts,
 * M = P L / 4, post axial P / 2, delta = P L3 / (48 E I). T post: beam cantilevered from the post, the pipe e from it, M = P e, delta = P e3 / (3 E I) (post bending P e). Cantilever:
 * arm of length a from the post, M = P a at the post base, delta = P a3 / (3 E I) + P a2 h / (E I) (the post of length h turns by P a h / (E I) under the moment; the T post beam likewise with a = e). Stress = M / S, utilisation = the larger of stress / allowable and M / permissible moment.
 * Box and I frames (S3P-HSP-02): rigid-jointed planar frame with hinged bases (`rigidFrame.ts`, `frame2d.ts`): the governing member moment and the base thrust come from the frame solve.
 * @invariant pure; N, mm, MPa; the self weight of the members is not in the moment or deflection; the deflection limit is span / limit, span = the beam length (cantilever: twice the reach)
 */

import { maxOf } from '@lib/arrayExtrema';
import { powInt } from '@lib/powInt';
import { designedKey, pipeWeightLoad, type LoadOptions } from '../loads';
import type { ResolvedDesigned, UnresolvedDesigned } from './resolve';
import { DEFAULT_DEFLECTION_LIMIT } from '../trapezeAnalysis';
import { solveRigidFrame } from './rigidFrame';

export interface DesignedAnalysis {
  readonly loadN: number | null;
  readonly spanM: number;
  readonly note?: string;
  /** Governing bending moment, N mm. */
  readonly momentNmm?: number;
  readonly reactions?: readonly number[];
  /** Box / I frame: horizontal thrust at each base, N. */
  readonly thrustN?: number;
  readonly stressMpa?: number;
  readonly utilisation?: number;
  readonly deflectionMm?: number;
  readonly spanOverDeflection?: number;
  readonly missing: readonly string[];
}

export interface DesignedFinding {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly ids: string[];
  readonly detail: Record<string, unknown>;
}

export function analyseDesigned(resolved: ResolvedDesigned, spans: ReadonlyMap<string, number>, options: LoadOptions): DesignedAnalysis {
  const spanM = spans.get(designedKey(resolved.designed.id)) ?? 0;
  const load = pipeWeightLoad(resolved.pipe, spanM, options.contents, options.insulationDensityKgM3);
  const base = { loadN: load.loadN, spanM, ...(load.note === undefined ? {} : { note: load.note }) };
  if (load.loadN === null) return { ...base, missing: [] };
  const { designed, section } = resolved;
  const row = section.row;
  const { momentArmMm, spanMm } = resolved.reach;
  const p = load.loadN;
  const rigid = solveRigidFrame(resolved, p);
  if (rigid !== null) return rigidAnalysis(base, resolved, rigid);
  const goal = designed.frame === 'goal_post';
  const momentNmm = p * momentArmMm;
  const reactions: number[] = goal ? [p / 2, p / 2] : [p];
  const stiffness = goal ? 48 : 3;
  const missing: string[] = [];
  const stressMpa = row.sectionModulusMm3 === undefined ? undefined : momentNmm / row.sectionModulusMm3;
  if (stressMpa === undefined) missing.push('sectionModulusMm3');
  const ratios: number[] = [];
  if (stressMpa !== undefined && row.allowableStressMpa !== undefined) ratios.push(stressMpa / row.allowableStressMpa);
  if (row.allowableMomentNm !== undefined) ratios.push(momentNmm / 1000 / row.allowableMomentNm);
  if (ratios.length === 0) missing.push('allowableStressMpa or allowableMomentNm');
  let deflectionMm: number | undefined;
  if (row.elasticModulusMpa === undefined || row.inertiaMm4 === undefined) missing.push('elasticModulusMpa and inertiaMm4');
  else {
    const length = goal ? spanMm : momentArmMm;
    const ei = row.elasticModulusMpa * row.inertiaMm4;
    const rotation = goal ? 0 : (p * powInt(momentArmMm, 2) * (resolved.postLengthMm + resolved.depthMm / 2)) / ei;
    deflectionMm = (p * powInt(length, 3)) / (stiffness * ei) + rotation;
  }
  return {
    ...base,
    momentNmm,
    reactions,
    ...(stressMpa === undefined ? {} : { stressMpa }),
    ...(ratios.length === 0 ? {} : { utilisation: maxOf(ratios) }),
    ...(deflectionMm === undefined ? {} : { deflectionMm }),
    ...(deflectionMm === undefined || deflectionMm <= 0 ? {} : { spanOverDeflection: spanMm / deflectionMm }),
    missing,
  };
}

function rigidAnalysis(
  base: Pick<DesignedAnalysis, 'loadN' | 'spanM' | 'note'>,
  resolved: ResolvedDesigned,
  rigid: NonNullable<ReturnType<typeof solveRigidFrame>>,
): DesignedAnalysis {
  const { row } = resolved.section;
  const missing: string[] = [];
  const stressMpa = row.sectionModulusMm3 === undefined ? undefined : rigid.momentNmm / row.sectionModulusMm3;
  if (stressMpa === undefined) missing.push('sectionModulusMm3');
  const ratios: number[] = [];
  if (stressMpa !== undefined && row.allowableStressMpa !== undefined) ratios.push(stressMpa / row.allowableStressMpa);
  if (row.allowableMomentNm !== undefined) ratios.push(rigid.momentNmm / 1000 / row.allowableMomentNm);
  if (ratios.length === 0) missing.push('allowableStressMpa or allowableMomentNm');
  if (rigid.deflectionMm === undefined) missing.push('elasticModulusMpa and inertiaMm4');
  const { deflectionMm } = rigid;
  return {
    ...base,
    momentNmm: rigid.momentNmm,
    reactions: [...rigid.reactionsN],
    thrustN: rigid.thrustN,
    ...(stressMpa === undefined ? {} : { stressMpa }),
    ...(ratios.length === 0 ? {} : { utilisation: maxOf(ratios) }),
    ...(deflectionMm === undefined ? {} : { deflectionMm }),
    ...(deflectionMm === undefined || deflectionMm <= 0 ? {} : { spanOverDeflection: resolved.reach.spanMm / deflectionMm }),
    missing,
  };
}

export function designedFindings(
  resolved: ResolvedDesigned,
  analysis: DesignedAnalysis,
  deflectionLimit: number = DEFAULT_DEFLECTION_LIMIT,
): DesignedFinding[] {
  const { designed } = resolved;
  const make = (
    code: string,
    severity: DesignedFinding['severity'],
    message: string,
    detail: Record<string, unknown>,
  ): DesignedFinding => ({ code, severity, message: `${designed.mark}: ${message}`, ids: [designed.id], detail });
  const out: DesignedFinding[] = [];
  if (analysis.loadN === null) return [make('HSP_LOAD_UNKNOWN', 'warning', analysis.note ?? 'the pipe load is unknown', {})];
  if (analysis.missing.length > 0)
    out.push(
      make(
        'HSP_DESIGNED_SECTION_MISSING',
        'warning',
        `section ${designed.section} lacks ${analysis.missing.join(', ')}: not fully checked`,
        { missing: analysis.missing },
      ),
    );
  if (analysis.utilisation !== undefined && analysis.utilisation > 1)
    out.push(
      make(
        'HSP_DESIGNED_OVERSTRESS',
        'error',
        `utilisation ${+analysis.utilisation.toFixed(3)} > 1 (${+(analysis.stressMpa ?? 0).toFixed(2)} MPa)`,
        { utilisation: analysis.utilisation, stressMpa: analysis.stressMpa },
      ),
    );
  if (analysis.spanOverDeflection !== undefined && analysis.spanOverDeflection < deflectionLimit)
    out.push(
      make('HSP_DESIGNED_DEFLECTION', 'error', `span / deflection ${+analysis.spanOverDeflection.toFixed(1)} < ${deflectionLimit}`, {
        spanOverDeflection: analysis.spanOverDeflection,
        limit: deflectionLimit,
      }),
    );
  return out;
}

/** The `support_loads` / `check_supports` row of a designed support. */
export function designedRow(resolved: ResolvedDesigned, analysis: DesignedAnalysis): Record<string, unknown> {
  const { designed } = resolved;
  return {
    id: designed.id,
    mark: designed.mark,
    type: 'designed',
    frame: designed.frame,
    runId: designed.runId,
    alongMm: designed.alongMm,
    spanM: analysis.spanM,
    loadN: analysis.loadN,
    ...(analysis.reactions === undefined ? {} : { reactionsN: analysis.reactions }),
    ...(analysis.momentNmm === undefined ? {} : { momentNm: analysis.momentNmm / 1000 }),
    ...(analysis.thrustN === undefined ? {} : { thrustN: analysis.thrustN }),
    ...(analysis.stressMpa === undefined ? {} : { stressMpa: analysis.stressMpa }),
    ...(analysis.utilisation === undefined ? {} : { utilisation: analysis.utilisation }),
    ...(analysis.deflectionMm === undefined ? {} : { deflectionMm: analysis.deflectionMm }),
    ...(analysis.spanOverDeflection === undefined ? {} : { spanOverDeflection: analysis.spanOverDeflection }),
    ...(analysis.note === undefined ? {} : { note: analysis.note }),
  };
}

export const unresolvedRow = (item: UnresolvedDesigned): Record<string, unknown> => ({
  id: item.designed.id,
  mark: item.designed.mark,
  type: 'designed',
  loadN: null,
  note: `${item.code}: ${item.reason}`,
});
