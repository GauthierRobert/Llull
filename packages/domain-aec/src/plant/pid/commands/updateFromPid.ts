import { getBuilding } from '@aec/building/model';
import { appendAll } from '@lib/appendAll';
import { getPiping } from '@aec/plant/piping/model';
import { execute } from '@core/commands/registry';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import { planUpdate, UPDATE_FIELDS, type Change, type Unapplied } from '../link3d/updatePlan';
import { getPid } from '../state';

interface Report {
  readonly kind: string;
  readonly tag: string;
  readonly changes: readonly Change[];
  readonly status: 'applied' | 'refused' | 'would_apply';
  readonly reason?: string;
}

/**
 * @affects the paired routed lines (through update_pipeline: spec, lineNumber, insulation, designPressureBarG, designTempC) and paired vessel equipment (through update_equipment_parameters: design pressure, temperature); nothing on the P&ID
 * @invariant pairing is the one of check_pid_3d (explicit links first, then normalised tag / line number); every change goes through the existing command, so its validation, re-derivation and refusals apply; a refused change leaves that object unchanged and is reported, the others still apply; values convert only when their unit says what they are (gauge pressure, temperature); a size (DN) difference is never applied (reported); after it, check_pid_3d shows the applied fields as consistent; dryRun reports without changing
 * @failure no P&ID or nothing paired -> unchanged document, empty report; a refused update, an unconvertible unit, a legacy pipe run, a non-vessel equipment, a DN difference -> data.unapplied with the reason
 */
export const updateFromPid = defineCommand({
  name: 'update_from_pid',
  description:
    'Update from P&ID: pull what the P&ID says into the paired 3D objects. Pairs are those of check_pid_3d (link_pid_item first, then tag / line number). For routed lines (create_pipeline) it sets, through update_pipeline, the piping class as spec, the line number, ' +
    'the insulation code (InsulationType attribute, thickness from the spec table) and the design pressure / temperature (DesignPressure, DesignTemperature attributes); for vessel equipment it sets design pressure and temperature through update_equipment_parameters. ' +
    'Pressure units must say gauge (barg, kPag, MPag, psig) unless assumeGauge is true; temperature degC, K or degF. A DN difference is reported, never applied (no command resizes a routed line); legacy pipe runs and non-vessel equipment are reported too. ' +
    'fields limits what is pulled (spec, lineNumber, insulation, designConditions, size = report only); dryRun true lists the changes without applying them. ' +
    'data = { changes: [{ kind, tag, changes: [{ field, from, to }], status }], unapplied: [{ kind, tag, field, reason }], counts { applied, refused, upToDate, unapplied } }. Next: check_pid_3d.',
  params: z.object({
    scope: z.enum(['all', 'lines', 'equipment']).describe('What to update (default all).').optional(),
    fields: z.array(z.enum(UPDATE_FIELDS)).min(1).max(UPDATE_FIELDS.length).describe('Which values to pull (default all).').optional(),
    normaliseTags: z.boolean().describe('Tags and line numbers match ignoring case, spaces, "-" and "_" (default true).').optional(),
    assumeGauge: z
      .boolean()
      .describe(
        'Read a pressure unit without a gauge marker (bar, kPa, MPa, psi) as gauge (default false: such values are reported, not applied).',
      )
      .optional(),
    dryRun: z.boolean().describe('Report the changes without applying them (default false).').optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const plan = planUpdate(getPid(doc), getBuilding(doc), getPiping(doc), {
      fields: new Set(params.fields ?? UPDATE_FIELDS),
      normaliseTags: params.normaliseTags !== false,
      assumeGauge: params.assumeGauge === true,
      scope: params.scope ?? 'all',
    });
    let current: CadDocument = doc;
    const changes: Report[] = [];
    const unapplied: Unapplied[] = [...plan.unapplied];
    const affected: string[] = [];
    for (const call of plan.calls) {
      if (params.dryRun === true) {
        changes.push({ kind: call.kind, tag: call.tag, changes: call.changes, status: 'would_apply' });
        continue;
      }
      const result = execute(current, call.command, call.params, ctx);
      if (result.rejected === true) {
        changes.push({ kind: call.kind, tag: call.tag, changes: call.changes, status: 'refused', reason: result.summary });
        for (const change of call.changes) unapplied.push({ kind: call.kind, tag: call.tag, field: change.field, reason: result.summary });
        continue;
      }
      current = result.document;
      appendAll(affected, result.affected);
      changes.push({ kind: call.kind, tag: call.tag, changes: call.changes, status: 'applied' });
    }
    const counts = {
      applied: changes.filter((entry) => entry.status === 'applied').length,
      refused: changes.filter((entry) => entry.status === 'refused').length,
      upToDate: plan.upToDate,
      unapplied: unapplied.length,
    };
    const verb = params.dryRun === true ? `${changes.length} object(s) would change` : `updated ${counts.applied} object(s)`;
    return {
      document: current,
      summary: `update_from_pid: ${verb}${counts.refused > 0 ? `, ${counts.refused} refused` : ''}, ${counts.upToDate} already consistent, ${unapplied.length} value(s) not applicable${unapplied[0] === undefined ? '' : ` (first: ${unapplied[0].tag} ${unapplied[0].field}: ${unapplied[0].reason})`}.`,
      affected: [...new Set(affected)],
      data: { changes, unapplied, counts },
    };
  },
});
