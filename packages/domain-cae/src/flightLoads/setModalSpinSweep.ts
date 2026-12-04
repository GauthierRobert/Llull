/** set_modal_spin_sweep: natural frequencies of a spinning structure at a list of speeds (14 FLL-D25, centrifugal stiffening about the rotation axis). */

import { defineCommand, looseVec3, z } from '@core/commands/schema';
import { changed } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { SPIN_SWEEP_MAX_SPEEDS, type SpinSweep } from '@core/model/spinSweep';
import { caseOf, withCase } from '../shared/access';
import { analysisIdSchema } from '../shared/schemas';
import { spinSweepProblem } from '../decks/spinSweep';
import { refuseSpin } from './spinCodes';
import { rotorSpinAxis } from './spinRotor';

const NAME = 'set_modal_spin_sweep';

const finiteVector = (value: readonly number[] | undefined): value is [number, number, number] =>
  value !== undefined && value.length === 3 && value.every((component) => Number.isFinite(component));

/**
 * @affects doc.analysis.cases[analysisId].spinSweep (part of the analysis input hash: a recorded mesh stays valid, results become stale)
 * @invariant modal cases only; the rotation axis and point come from rotorId (the rotor's thrust axis through its hub) or from axis + point, never both; rpm strictly increasing,
 *   all above 0, 1 to SPIN_SWEEP_MAX_SPEEDS values; the unspun point (0 rpm) is always solved first and is not stored; clear true removes the sweep (the plain modal case)
 * @failure a minimum in frequencyRangeHz -> FLL_SPIN_BAND; gyroscopic with any frequencyRangeHz -> FLL_SPIN_GYRO_BAND; a non-zero prescribed displacement -> FLL_SPIN_DISPLACEMENT; unknown analysis -> FEA_ANALYSIS_NOT_FOUND; non-modal -> FLL_NOT_MODAL; both or neither of rotorId and axis + point -> FLL_SPIN_SOURCE; zero / non-finite axis or point -> FLL_SPIN_AXIS;
 *   empty, non-positive, non-finite or non-increasing rpm -> FLL_SPIN_RPM; more than the cap -> FLL_SPIN_TOO_MANY; unknown rotor -> FLL_SPIN_ROTOR_UNKNOWN (unchanged doc)
 */
export const setModalSpinSweep = defineCommand({
  name: NAME,
  description:
    'Configure the SPIN SWEEP (Campbell diagram, 14 FLL) of an EXISTING case (create it first with create_analysis): it solves the structure at several rotation speeds with centrifugal stiffening: ' +
    'the structure turns about a fixed axis, and for each speed CalculiX runs a static step with the centrifugal load (*DLOAD CENTRIF, omega squared, point, axis) and then a ' +
    '*FREQUENCY step about that stressed state (stress stiffening, and the centrifugal softening of in-plane modes). The unspun point (0 rpm) is always solved first ' +
    'and is the plain modal result, so analysis_report data.eigen.modes stays the unspun case and data.eigen.spin lists the frequencies per speed (unspun first, then the swept rpm in ' +
    'order, solver order, the n-th lowest mode at each speed; the mode shapes of each speed are reduced to MAC matrices between adjacent speeds and the spun shapes are not stored, so mode k stays the unspun mode k in every result view). The axis is the thrust axis through the hub of rotorId (add_rotor, document units), or axis + point. ' +
    'Needs supports (add_fea_constraint) and a material density; loads of the case are NOT applied in the sweep (the summary names them) and a non-zero prescribed displacement is refused (FLL_SPIN_DISPLACEMENT); a minimum in frequencyRangeHz is refused (FLL_SPIN_BAND, the modes that stiffen across it would shift the mode positions). Without gyroscopic the gyroscopic splitting is NOT computed. gyroscopic true adds, per speed, a *COMPLEX FREQUENCY, CORIOLIS step after the perturbation *FREQUENCY (CalculiX 2.21, any solid / beam / shell / plane part): the frequencies split into FORWARD whirl (orbit turning with the spin, frequency rising with speed) and BACKWARD whirl (against it); analysis_report data.eigen.spin[].whirl lists per speed { rotatingHz (what ccx prints, rotating frame), inertialHz (seen from the inertial frame), sense forward|backward|none, purity } and check_rotor_resonance draws forward and backward lines. The inertial-frame lines are exact only for an AXISYMMETRIC rotor on ISOTROPIC supports (a shaft with disks); other structures keep the rotating-frame numbers (rotatingHz). It is refused with a frequencyRangeHz (FLL_SPIN_GYRO_BAND) and when the spun mode shapes (read for the whirl sense) exceed the size budget (FLL_SPIN_GYRO_SHAPES at solve). The BDF export refuses a sweep. ' +
    `rpm: 1 to ${SPIN_SWEEP_MAX_SPEEDS} strictly increasing speeds above 0 (rev/min; the cap bounds the deck and solve time, one step pair per speed). check_rotor_resonance reads a solved sweep and draws piecewise-linear Campbell lines. ` +
    'Results are stale until re-solved. clear true removes the sweep.',
  params: z.object({
    analysisId: analysisIdSchema.describe('Id of a MODAL analysis (create_analysis analysisType modal).'),
    rotorId: z
      .string()
      .optional()
      .describe('Flight-model rotor (add_rotor) whose thrust axis through its hub is the rotation axis. Give this OR axis + point.'),
    axis: looseVec3(
      'Rotation axis direction [x, y, z] in document axes, non-zero (normalized by the deck). With point; not with rotorId.',
    ).optional(),
    point: looseVec3('A point [x, y, z] on the rotation axis, in document length units. With axis; not with rotorId.').optional(),
    rpm: z
      .array(z.number())
      .optional()
      .describe(
        `Rotor speeds to solve, rev/min: strictly increasing, each above 0, 1 to ${SPIN_SWEEP_MAX_SPEEDS} values (e.g. spanning the operating band). 0 rpm is always solved and is not listed. Required unless clear is true.`,
      ),
    gyroscopic: z
      .boolean()
      .optional()
      .describe(
        'true adds the gyroscopic (Coriolis) forward / backward whirl split per speed (CalculiX *COMPLEX FREQUENCY, CORIOLIS); results are read as inertial-frame whirl lines for an axisymmetric rotor on isotropic supports. Default false.',
      ),
    clear: z.boolean().optional().describe('true removes the spin sweep of the analysis (other fields ignored). Default false.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const { analysisId } = params;
    const fail = (code: string, message: string, paths: readonly string[] = []): CommandResult =>
      refuseSpin(doc, NAME, code, message, [analysisId], paths);
    const found = caseOf(doc, analysisId);
    if (found === undefined) return fail('FEA_ANALYSIS_NOT_FOUND', `no analysis '${analysisId}'`, ['analysisId']);
    if (found.type !== 'modal') return fail('FLL_NOT_MODAL', `analysis '${analysisId}' is ${found.type}, not modal`, ['analysisId']);
    const { spinSweep: _previous, ...rest } = found;
    void _previous;
    if (params.clear === true)
      return changed(
        withCase(doc, rest),
        `${NAME}: cleared the spin sweep of '${analysisId}' (plain modal case). Results are stale until re-solved.`,
        [analysisId],
      );
    if (params.gyroscopic === true && found.frequencyRangeHz !== undefined)
      return fail(
        'FLL_SPIN_GYRO_BAND',
        'a gyroscopic sweep cannot be combined with frequencyRangeHz: the complex step would not match the perturbation modes',
        ['analysisId'],
      );
    const problem = spinSweepProblem(found);
    if (problem !== null) return fail(problem.code, problem.message, ['analysisId']);
    const byAxis = params.axis !== undefined || params.point !== undefined;
    if ((params.rotorId !== undefined) === byAxis)
      return fail('FLL_SPIN_SOURCE', 'give either rotorId or axis together with point, not both and not neither', [
        'rotorId',
        'axis',
        'point',
      ]);
    const speeds = params.rpm ?? [];
    if (speeds.length === 0) return fail('FLL_SPIN_RPM', 'rpm is empty: give the speeds to solve, rev/min', ['rpm']);
    if (speeds.length > SPIN_SWEEP_MAX_SPEEDS)
      return fail('FLL_SPIN_TOO_MANY', `${speeds.length} speeds given, at most ${SPIN_SWEEP_MAX_SPEEDS} are solved`, ['rpm']);
    const bad = speeds.findIndex(
      (speed, index) => !(Number.isFinite(speed) && speed > 0 && (index === 0 || speed > (speeds[index - 1] ?? 0))),
    );
    if (bad >= 0)
      return fail('FLL_SPIN_RPM', `rpm[${bad}] = ${speeds[bad] ?? Number.NaN} is not above 0 and above the speed before it`, ['rpm']);
    let source: { axis: readonly number[]; point: readonly number[]; rotorId?: string };
    if (params.rotorId !== undefined) {
      const rotor = rotorSpinAxis(doc, params.rotorId, ctx);
      if (typeof rotor === 'string') return fail('FLL_SPIN_ROTOR_UNKNOWN', rotor, ['rotorId']);
      source = { ...rotor, rotorId: params.rotorId };
    } else source = { axis: params.axis ?? [], point: params.point ?? [] };
    if (!finiteVector(source.axis) || !finiteVector(source.point) || source.axis.every((component) => component === 0))
      return fail('FLL_SPIN_AXIS', 'axis must be a finite non-zero [x, y, z] and point a finite [x, y, z]', ['axis', 'point']);
    const spinSweep: SpinSweep = {
      axis: source.axis,
      point: source.point,
      ...(source.rotorId === undefined ? {} : { rotorId: source.rotorId }),
      rpm: [...speeds],
      ...(params.gyroscopic === true ? { gyroscopic: true } : {}),
    };
    return changed(
      withCase(doc, { ...rest, spinSweep }),
      `${NAME}: '${analysisId}' sweeps ${speeds.length} speed(s) ${speeds[0]}..${speeds[speeds.length - 1]} rpm (plus the unspun point) about axis [${spinSweep.axis.join(', ')}] through [${spinSweep.point.join(', ')}]${spinSweep.rotorId === undefined ? '' : ` (rotor '${spinSweep.rotorId}')`}. ${spinSweep.gyroscopic === true ? ' Gyroscopic: forward / backward whirl (CORIOLIS complex frequencies, inertial-frame lines for an axisymmetric rotor on isotropic supports).' : ' No gyroscopic splitting.'}${found.loadOrder.length === 0 ? '' : ` The loads of the case are NOT applied in the sweep (centrifugal preload only): ${found.loadOrder.map((id) => found.loads[id]?.name ?? id).join(', ')}.`} Results are stale until re-solved.`,
      [analysisId],
    );
  },
});
