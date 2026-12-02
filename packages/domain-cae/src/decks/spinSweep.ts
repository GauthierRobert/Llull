/** Modal deck of a spinning structure (14 FLL-D25): the unspun `*FREQUENCY` step, then one `*STATIC` (CENTRIF) + `*STEP, PERTURBATION` `*FREQUENCY` pair per speed. */

import { boundaryData } from './mechanical';
import { ALL_ELEMENTS, type DeckContext, type DeckRefusal, type DeckSections } from './context';
import { frequencyLine } from './eigen';
import { appendAll } from '@lib/appendAll';
import { hypotOf } from '@lib/hypotOf';
import { linesText, num, row } from './format';

const refuse = (code: string, message: string, ids: readonly string[]): DeckRefusal => ({ code, message, ids });

/**
 * Steps of a modal case with a `spinSweep`.
 * @invariant step 1 is the plain modal step (constraints, eigenvectors in the `.frd`), so its `.dat` table and mode sets are the unspun case; every speed then adds
 *   `*STEP[, NLGEOM]` `*STATIC` with `*DLOAD EALL, CENTRIF, omega^2, point, axis` and `*STEP, PERTURBATION` `*FREQUENCY` (no `.frd` output), eigenvalue tables in step order;
 *   measured with ccx 2.21: each pair restarts from the undeformed state (loads of steps before a perturbation step are not accumulated), so the pairs are independent;
 *   NLGEOM is written unless a part is a beam (ccx 2.21 stops with `meanrotmpc: MPC has wrong number of terms` on NLGEOM with expanded beams; the linear static step gives the same stress stiffening)
 * @failure no constraint (the static step would be singular) -> FEA_NO_CONSTRAINTS; unresolved constraint target -> FEA_TARGET_UNRESOLVED; zero axis -> FEA_PARAM_INVALID
 */
export function spinSweepSteps(ctx: DeckContext): DeckSections {
  const sweep = ctx.analysis.spinSweep;
  if (sweep === undefined) return refuse('FEA_PARAM_INVALID', `analysis '${ctx.analysisId}' has no spin sweep`, [ctx.analysisId]);
  if (ctx.analysis.constraintOrder.length === 0)
    return refuse(
      'FEA_NO_CONSTRAINTS',
      `spin sweep of '${ctx.analysisId}': the preload step needs supports (add_fea_constraint); a free-spinning structure is not built`,
      [ctx.analysisId],
    );
  const boundary = boundaryData(ctx);
  if (!Array.isArray(boundary)) return boundary;
  const length = hypotOf([...sweep.axis]);
  if (!(length > 0)) return refuse('FEA_PARAM_INVALID', `spin sweep of '${ctx.analysisId}' has a zero axis`, [ctx.analysisId]);
  const axis = sweep.axis.map((component) => component / length);
  const point = sweep.point.map((component) => component * ctx.lengthToAnalysis);
  const beam = Object.values(ctx.analysis.parts).some((idealization) => idealization.kind === 'beam');
  const frequency = frequencyLine(ctx);
  const lines = ['** modal analysis, unspun (no rotation)', '*STEP', '*FREQUENCY', frequency, '*BOUNDARY'];
  appendAll(lines, boundary);
  lines.push('*NODE FILE', 'U', '*END STEP');
  for (const rpm of sweep.rpm) {
    const omega = (2 * Math.PI * rpm) / 60;
    lines.push(
      `** spin ${num(rpm)} rpm: centrifugal preload, then the frequencies about that state`,
      beam ? '*STEP' : '*STEP, NLGEOM',
      '*STATIC',
      '*BOUNDARY',
    );
    appendAll(lines, boundary);
    lines.push('*DLOAD', `${ALL_ELEMENTS}, CENTRIF, ${row(omega * omega, ...point, ...axis)}`, '*END STEP');
    lines.push('*STEP, PERTURBATION', '*FREQUENCY', frequency, '*END STEP');
  }
  return { text: linesText(lines) };
}
