/** Modal deck of a spinning structure (14 FLL-D25): the unspun `*FREQUENCY` step, then one `*STATIC` (CENTRIF) + `*STEP, PERTURBATION` `*FREQUENCY` pair per speed. */

import type { AnalysisCase } from '@core/model/analysis';
import { boundaryData } from './mechanical';
import { ALL_ELEMENTS, type DeckContext, type DeckRefusal, type DeckSections } from './context';
import { frequencyLine } from './eigen';
import { appendAll } from '@lib/appendAll';
import { hypotOf } from '@lib/hypotOf';
import { commentText, idLines, linesText, num, row } from './format';
import { SPIN_MAC_NSET, spinMacSample } from './spinSample';
import { spunModesOf } from './spinModesRequested';

const refuse = (code: string, message: string, ids: readonly string[]): DeckRefusal => ({ code, message, ids });

/**
 * What a spin sweep cannot be solved with: a minimum in `frequencyRangeHz` (a mode that stiffens across it enters the spun tables and shifts every later mode position of the Campbell lines),
 * or a non-zero prescribed displacement (it would become a preload of the centrifugal static step).
 */
export function spinSweepProblem(analysis: AnalysisCase): { readonly code: string; readonly message: string } | null {
  if (analysis.frequencyRangeHz?.min !== undefined)
    return {
      code: 'FLL_SPIN_BAND',
      message: `frequencyRangeHz.min = ${analysis.frequencyRangeHz.min} Hz with a spin sweep: the modes that stiffen across it would shift the mode positions of the spun tables`,
    };
  if (analysis.spinSweep?.gyroscopic === true && analysis.frequencyRangeHz !== undefined)
    return {
      code: 'FLL_SPIN_GYRO_BAND',
      message:
        'a gyroscopic sweep with frequencyRangeHz: ccx 2.21 returned the complex modes of the unbanded set (measured), which no longer match the perturbation modes row by row',
    };
  for (const id of analysis.constraintOrder) {
    const constraint = analysis.constraints[id];
    if (constraint?.kind === 'displacement' && Object.values(constraint.dofs ?? {}).some((value) => value !== 0))
      return {
        code: 'FLL_SPIN_DISPLACEMENT',
        message: `constraint '${id}' prescribes a non-zero displacement: the centrifugal static step of a spin sweep would take it as a preload`,
      };
  }
  return null;
}

/**
 * Steps of a modal case with a `spinSweep`.
 * @invariant step 1 is the plain modal step (constraints, eigenvectors in the `.frd`), so its `.dat` table and mode sets are the unspun case; every speed then adds
 *   `*STEP[, NLGEOM]` `*STATIC` with `*DLOAD EALL, CENTRIF, omega^2, point, axis` and `*STEP, PERTURBATION` `*FREQUENCY` (the static steps write `*NODE FILE, FREQUENCY=0`: step 1's `*NODE FILE U` stays active in later steps, measured, and would write the static displacement into the `.frd`; each perturbation step writes `*NODE FILE, NSET=NSPINMAC` `U` (solid models: a deterministic sample of at most SPIN_MAC_NODE_CAP mesh nodes, `*NSET` before the first step; models with a beam / shell / plane part: every node, ccx writes their expanded nodes, which no set can name), so the `.frd` holds the unspun modes (all nodes, step 1) and the sampled mode shapes of every speed; the later modal steps feed the MAC tracking of the Campbell lines and are split off by `splitSpinResults` before the artifact is stored; when the estimated size of the spun shapes exceeds SPIN_SHAPES_BUDGET_BYTES they are written with FREQUENCY=0, i.e. not at all), eigenvalue tables in step order;
 * @invariant extraction margin (FLL-D38): step 1 requests `modes`; the perturbation `*FREQUENCY` of a plain sweep requests `modes + SPIN_EXTRA_MODES` (llull default, AF-31), so a spun table has more rows than the unspun one; the MAC pairing keeps the lines that start at an unspun mode
 *   measured with ccx 2.21: each pair restarts from the undeformed state (loads of steps before a perturbation step are not accumulated), so the pairs are independent;
 *   NLGEOM is written unless a part is a beam, shell or plane part (ccx 2.21 stops with `meanrotmpc: MPC has wrong number of terms` on NLGEOM with expanded beam and shell elements; the linear static step gives the same stress stiffening)
 * @invariant with `gyroscopic` the perturbation `*FREQUENCY` carries STORAGE=YES (required: ccx stops with 'the .eig-file was created without perturbation info' otherwise, measured) and is followed by
 *   `*STEP, PERTURBATION` `*COMPLEX FREQUENCY, CORIOLIS` with the same number of modes as the perturbation step, which is `modes` for a gyroscopic sweep (FLL-D38: a margin there makes ccx drop the lowest forward whirl silently, measured; a plain `*STEP` there is refused by ccx, measured), writing `PU` (magnitude and phase) of the sampled nodes: the sense of each whirl is read from them. The CORIOLIS frequencies are those of the ROTATING frame
 * @failure gyroscopic and the sampled spun shapes over budget -> FLL_SPIN_GYRO_SHAPES (the sense of a whirl needs mode shapes)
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
  const problem = spinSweepProblem(ctx.analysis);
  if (problem !== null) return refuse(problem.code, `spin sweep of '${ctx.analysisId}': ${problem.message}`, [ctx.analysisId]);
  const boundary = boundaryData(ctx);
  if (!Array.isArray(boundary)) return boundary;
  const length = hypotOf([...sweep.axis]);
  if (!(length > 0)) return refuse('FEA_PARAM_INVALID', `spin sweep of '${ctx.analysisId}' has a zero axis`, [ctx.analysisId]);
  const axis = sweep.axis.map((component) => component / length);
  const point = sweep.point.map((component) => component * ctx.lengthToAnalysis);
  const linear = Object.values(ctx.analysis.parts).some((idealization) => idealization.kind !== 'solid');
  const frequency = frequencyLine(ctx);
  const spunFrequency = frequencyLine(ctx, spunModesOf(ctx));
  const ignored = ctx.analysis.loadOrder.map((id) => ctx.analysis.loads[id]?.name ?? id);
  const sample = spinMacSample(ctx);
  const gyroscopic = sweep.gyroscopic === true;
  if (gyroscopic && sample === null)
    return refuse(
      'FLL_SPIN_GYRO_SHAPES',
      `gyroscopic spin sweep of '${ctx.analysisId}': the estimated size of the spun mode shapes (with the whirl shapes) exceeds the budget, and the sense of a whirl is read from them: sweep fewer speeds or extract fewer modes`,
      [ctx.analysisId],
    );
  const lines = [
    ...(sample === null
      ? ['** spun mode shapes are not written (their estimated size exceeds the budget): the Campbell lines are the sorted modes']
      : sample.nodes === null
        ? [`** spun mode shapes of every node (about ${sample.count} written nodes: expanded beam / shell parts)`]
        : [`** spun mode shapes of ${sample.count} sampled nodes`, `*NSET, NSET=${SPIN_MAC_NSET}`, ...idLines(sample.nodes)]),
    ...(ignored.length === 0
      ? []
      : [
          `** loads of the case are not written (the preload of a spin sweep is the centrifugal load only): ${commentText(ignored.join(', '), 200)}`,
        ]),
    '** modal analysis, unspun (no rotation)',
    '*STEP',
    '*FREQUENCY',
    frequency,
    '*BOUNDARY',
  ];
  appendAll(lines, boundary);
  lines.push('*NODE FILE', 'U', '*END STEP');
  for (const rpm of sweep.rpm) {
    const omega = (2 * Math.PI * rpm) / 60;
    lines.push(
      `** spin ${num(rpm)} rpm: centrifugal preload, then the frequencies about that state`,
      linear ? '*STEP' : '*STEP, NLGEOM',
      '*STATIC',
      '*BOUNDARY',
    );
    appendAll(lines, boundary);
    lines.push('*NODE FILE, FREQUENCY=0', 'U', '*DLOAD', `${ALL_ELEMENTS}, CENTRIF, ${row(omega * omega, ...point, ...axis)}`, '*END STEP');
    lines.push(
      '*STEP, PERTURBATION',
      gyroscopic ? '*FREQUENCY, STORAGE=YES' : '*FREQUENCY',
      spunFrequency,
      sample === null ? '*NODE FILE, FREQUENCY=0' : sample.nodes === null ? '*NODE FILE' : `*NODE FILE, NSET=${SPIN_MAC_NSET}`,
      'U',
      '*END STEP',
    );
    if (gyroscopic)
      lines.push(
        '*STEP, PERTURBATION',
        '*COMPLEX FREQUENCY, CORIOLIS',
        String(spunModesOf(ctx)),
        sample === null || sample.nodes === null ? '*NODE FILE' : `*NODE FILE, NSET=${SPIN_MAC_NSET}`,
        'PU',
        '*END STEP',
      );
  }
  return { text: linesText(lines) };
}
