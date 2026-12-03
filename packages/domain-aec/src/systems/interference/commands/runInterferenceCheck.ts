import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { briefList } from '../../../shared/briefList';
import { runCheck } from '../check';
import { DEFAULT_TOLERANCE_MM } from '../clashHits';
import { recordLabel } from '../labels';
import { getInterference, withInterference } from '../store';
import { refuseInterference } from '../codes';

const NAME = 'run_interference_check';

/**
 * @affects doc.systems.interference.records (new / kept / resolved), lastRunStep; no entity changes
 * @invariant one record per object pair at its highest severity, keyed `<lowId>|<highId>|<aspectA>/<aspectB>` (the record id); a hit present before and now is kept (action and reason preserved), present only now is new, present only before is resolved (kept with its last step); a hit found again after resolved is new with action undefined; with `scope` only records with an object in it can resolve
 * @failure `scope` given but empty strings only -> ICK_SCOPE_EMPTY; document unchanged
 */
export const runInterferenceCheck = defineCommand({
  name: NAME,
  description:
    'Run the interference check of the whole model (or of the objects in scope) under the settings of set_interference_aspects (defaults: physical and insulation required, maintenance optional, operational off) ' +
    'and reconcile it with the stored records. Bodies come from the clash machinery: building elements, steel members, trays, pipes, equipment, spec-driven pipe runs with their insulation envelopes, equipment clearance zones, bundle-pull zones and valve operator envelopes, plus the maintenance / operational envelopes of piping parts (valve stem withdrawal and operator access, flange bolt-removal discs, removable spools; the class rules and the catalogue row dims stemWithdrawalMm, operatingClearanceMm, maintenanceClearanceMm, boltRemovalClearanceMm are in set_interference_aspects), which only this run sees, never check_clashes; ' +
    'a hit is reported per owning object (equipment, member, tray, pipe run), one record per pair at the highest severity: severe (required x required aspects overlap), clearance (two physical bodies closer than the clearanceMm of their class pair), optional (any optional aspect). ' +
    'A record id is "<lowId>|<highId>|<aspectA>/<aspectB>". Reconciliation: found before and now = kept (required action and reason preserved), only now = new, only before = resolved (kept in the slice, last step retained), found again after resolved = new. ' +
    'Returns data = { counts { new, kept, resolved }, bySeverity { severe, clearance, optional } (open records of this run), records (new, kept and newly resolved, severe first), step }; `affected` lists the open record ids, severe first. ' +
    'Next: set_interference_status to decide a record.',
  params: z.object({
    scope: z
      .array(z.string())
      .optional()
      .describe(
        'Only pairs with an object in this list (building element ids or pipe run ids); records of other objects stay as they are. Omit for the whole model.',
      ),
    toleranceMm: z.number().min(0).optional().describe('Overlap ignored up to this depth in mm. Default 5.'),
  }),
  run: (doc, { scope, toleranceMm }, ctx): CommandResult => {
    const ids = (scope ?? []).filter((id) => id.length > 0);
    if (scope !== undefined && scope.length > 0 && ids.length === 0)
      return refuseInterference(doc, NAME, 'ICK_SCOPE_EMPTY', 'scope holds no object id', [], ['scope']);
    const outcome = runCheck(
      doc,
      getInterference(doc),
      toleranceMm ?? DEFAULT_TOLERANCE_MM,
      ids.length > 0 ? new Set(ids) : undefined,
      ctx?.spatialIndex,
    );
    const { counts } = outcome.reconciled;
    const open = outcome.touched.filter((record) => record.state !== 'resolved');
    const next = withInterference(doc, outcome.slice);
    return {
      document: next,
      summary:
        `Interference run ${outcome.step}: ${counts.new} new, ${counts.kept} kept, ${counts.resolved} resolved; open ${outcome.bySeverity.severe} severe, ${outcome.bySeverity.clearance} clearance, ${outcome.bySeverity.optional} optional` +
        `${open.length === 0 ? '.' : `: ${briefList(open, (record) => recordLabel(next, record), 6, '; ')}.`}`,
      affected: open.map((record) => record.id),
      data: { counts, bySeverity: outcome.bySeverity, records: outcome.touched, step: outcome.step },
    };
  },
});
