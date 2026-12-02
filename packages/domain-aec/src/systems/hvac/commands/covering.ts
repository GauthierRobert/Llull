/** `set_duct_covering` (HVC §4, FR-HVC-13): put an insulation and / or a lining row of the spec on duct runs, or take them off. */

import { own } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { noop } from '@core/commands/noop';
import { refuse } from '../codes';
import { COVERING_KINDS, getHvac, systemRuns, withHvac, type DuctRun } from '../model';
import { withDuctsEntities } from '../route/derive';
import { ductGeometry } from '../route/geometry';

/** `run` with the covering ids changed (`clear` kinds removed first, then the given ids set). */
function recovered(
  run: DuctRun,
  change: { insulationId?: string | undefined; liningId?: string | undefined },
  clear: readonly string[],
): DuctRun {
  const { insulationId, liningId, ...rest } = run;
  const nextInsulation = change.insulationId ?? (clear.includes('insulation') ? undefined : insulationId);
  const nextLining = change.liningId ?? (clear.includes('lining') ? undefined : liningId);
  return {
    ...rest,
    ...(nextInsulation === undefined ? {} : { insulationId: nextInsulation }),
    ...(nextLining === undefined ? {} : { liningId: nextLining }),
  };
}

/**
 * @affects systems.hvac.runs[*].insulationId / liningId of the target runs, their derived bodies
 * @invariant a covering is a row of the run's spec (thickness, material, lining roughness, source): nothing is applied unless every target run accepts it; lining changes the free section (flows, sizing, drops re-derive), insulation the outer envelope (clash, takeoff, IFC); the sheet size stays
 * @failure no target, unknown run / system -> HVC_RUN_UNKNOWN / HVC_SYSTEM_UNKNOWN; nothing to change -> HVC_COVERING_INVALID; row missing from the spec, wrong kind, or a lining that fills the duct -> HVC_COVERING_INVALID (nothing applied)
 */
export const setDuctCovering = defineCommand({
  name: 'set_duct_covering',
  description:
    'Put duct insulation and / or internal lining on HVAC runs, by id of a covering row of the run\'s spec (spec.coverings: { id, kind "insulation"|"lining", material, thicknessMm, roughnessMm? (lining), source? }), or remove them with clear. ' +
    'Targets: runIds and / or every run of systemId. A lining shrinks the FREE section by its thickness on every side (velocity, friction, sizing and pressure drop use it, and the lining roughness when the row has one; the spec size stays the sheet size: re-run size_ducts); ' +
    'an insulation grows the outer envelope for clash checks (insulation aspect), hvac_takeoff reports insulation and lining areas by type, IFC gets an IfcCovering. Nothing is applied unless every target run accepts the row.',
  params: z.object({
    runIds: z.array(z.string()).describe('Duct run ids to change.').optional(),
    systemId: z.string().describe('Change every run of this system (in addition to runIds).').optional(),
    insulationId: z.string().describe('Id of an `insulation` row of the run spec to put on the runs.').optional(),
    liningId: z.string().describe('Id of a `lining` row of the run spec to put on the runs.').optional(),
    clear: z.array(z.enum(COVERING_KINDS)).describe('Kinds to take off the runs ("insulation", "lining").').optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, ids: string[] = [], paths: string[] = []): CommandResult =>
      refuse(doc, 'set_duct_covering', code, reason, ids, paths);
    const hvac = getHvac(doc);
    if (params.systemId !== undefined && own(hvac.systems, params.systemId) === undefined)
      return fail('HVC_SYSTEM_UNKNOWN', `no HVAC system ${params.systemId}`, [params.systemId], ['systemId']);
    const unknown = (params.runIds ?? []).filter((id) => own(hvac.runs, id) === undefined);
    if (unknown.length > 0) return fail('HVC_RUN_UNKNOWN', `no duct run ${unknown.join(', ')}`, unknown, ['runIds']);
    const targets = [
      ...new Set([
        ...(params.runIds ?? []),
        ...(params.systemId === undefined ? [] : systemRuns(hvac, params.systemId).map((run) => run.id)),
      ]),
    ];
    if (targets.length === 0) return fail('HVC_RUN_UNKNOWN', 'give runIds or a systemId with runs', [], ['runIds']);
    const clear = params.clear ?? [];
    if (params.insulationId === undefined && params.liningId === undefined && clear.length === 0)
      return fail('HVC_COVERING_INVALID', 'give insulationId, liningId or clear', [], ['insulationId']);
    if ((params.insulationId !== undefined && clear.includes('insulation')) || (params.liningId !== undefined && clear.includes('lining')))
      return fail('HVC_COVERING_INVALID', 'a kind is both set and cleared', [], ['clear']);
    const changed: Record<string, DuctRun> = {};
    for (const id of targets) {
      const run = own(hvac.runs, id) as DuctRun;
      const spec = own(hvac.specs, run.specId);
      const next = recovered(run, params, clear);
      if (spec === undefined) return fail('HVC_SPEC_UNKNOWN', `run ${id} refers to spec ${run.specId}, which is not in the document`, [id]);
      const geometry = ductGeometry(next, spec);
      if (!geometry.ok) return fail(geometry.code, `run ${id}: ${geometry.reason}`, [id]);
      if (JSON.stringify(next) !== JSON.stringify(run)) changed[id] = next;
    }
    const ids = Object.keys(changed);
    if (ids.length === 0) return noop(doc, `set_duct_covering: the ${targets.length} target run(s) already have this covering.`);
    const next = withDuctsEntities(withHvac(doc, { ...hvac, runs: { ...hvac.runs, ...changed } }), ids);
    return {
      document: next,
      summary: `Set covering on ${ids.length} run(s) (${ids.join(', ')}): insulation ${params.insulationId ?? (clear.includes('insulation') ? 'cleared' : 'unchanged')}, lining ${params.liningId ?? (clear.includes('lining') ? 'cleared' : 'unchanged')}${params.liningId === undefined && !clear.includes('lining') ? '' : '; re-run size_ducts (a lining changes the free section)'}.`,
      affected: ids.flatMap((id) => [id, ...(own(getHvac(next).runs, id)?.entityIds ?? [])]),
      data: { runIds: ids, insulationId: params.insulationId ?? null, liningId: params.liningId ?? null, cleared: clear },
    };
  },
});
