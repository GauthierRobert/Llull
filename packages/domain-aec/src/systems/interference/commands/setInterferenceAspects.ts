import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { noop, report } from '@core/commands/noop';
import { refuseInterference } from '../codes';
import { ASPECTS, ASPECT_SETTINGS, type Aspect, classPairKey } from '../model';
import { getInterference, withInterference } from '../store';

const NAME = 'set_interference_aspects';
const CLASS_KEY = /^([A-Za-z]+)\/([A-Za-z]+)$/;

const setting = z.enum(ASPECT_SETTINGS);

/**
 * @affects doc.systems.interference.{aspects, clearanceMm, localCheck}; stored records untouched
 * @invariant fields merge onto the current settings (defaults: physical required, insulation required, maintenance optional, operational off, no clearance rule, localCheck off); clearance keys are stored with the two classes sorted; a distance of 0 removes the rule
 * @failure a clearance key that is not `<classA>/<classB>` or a negative / non-finite distance -> ICK_CLEARANCE_INVALID; document unchanged
 */
export const setInterferenceAspects = defineCommand({
  name: NAME,
  description:
    'Set the interference test: how each aspect is treated and the clearance distances. Aspects: physical (solid bodies of building elements, pipe parts, trays, steel), ' +
    'insulation (pipe insulation envelopes), maintenance (equipment clearance zones, heat-exchanger bundle-pull zones, valve operator envelopes, maintenance spaces, and the envelopes of piping parts: the stem withdrawal of a rising-stem valve, the bolt-removal disc of a flanged joint, the lift-out space of a removable spool between two flanged joints, any part row with maintenanceClearanceMm), operational (the operator access of a valve with a stem height: operatingClearanceMm of the row, default 300 mm; operation spaces). ' +
    'Each is required, optional or off: a hit between two required aspects is severe, a hit with any optional aspect is optional, a hit with an off aspect is not reported. ' +
    'Defaults: physical required, insulation required, maintenance optional, operational off. clearanceMm maps a class pair "<classA>/<classB>" (building categories such as equipment, member, pipe, tray, beam, column, wall; pipe-run parts count as pipe) ' +
    'to a minimum gap in mm: two physical bodies of that pair that do not overlap but are closer than the gap are a clearance interference (distance along the best separating axis of their boxes); 0 removes the rule. ' +
    'localCheck true makes every later mutating command check the objects it changed against their neighbours and store the new hits as new records (note "local interference check: ..." in the command summary). It covers building elements (steel, trays, equipment, pipes, walls...) and spec-driven pipe runs the command changed, with their insulation, equipment zones and the clearance rules; slab / stair / opening penetrations, instance arrays and electrical bodies are only seen by run_interference_check, and it never resolves a record. ' +
    'Send only the fields to change; they merge onto the current settings. Next: run_interference_check.',
  params: z.object({
    aspects: z
      .object({
        physical: setting.optional().describe('Solid bodies: required | optional | off.'),
        insulation: setting.optional().describe('Pipe insulation envelopes: required | optional | off.'),
        maintenance: setting
          .optional()
          .describe(
            'Maintenance envelopes (clearance zones, bundle-pull, valve stem withdrawal, flange bolt removal, removable spools): required | optional | off.',
          ),
        operational: setting
          .optional()
          .describe('Operating envelopes (valve operator access, operation spaces): required | optional | off.'),
      })
      .optional()
      .describe('Aspect settings to change; omitted aspects keep their value.'),
    clearanceMm: z
      .record(z.string(), z.number())
      .optional()
      .describe(
        'Minimum gap in mm per class pair, keys "<classA>/<classB>" in either order (e.g. {"equipment/member": 100}); 0 removes the rule. Merged onto the current rules.',
      ),
    localCheck: z
      .boolean()
      .optional()
      .describe(
        'true: after every mutating command check the building elements and pipe runs it changed and store new hits as records (no resolving, no slab / stair / opening / instance-array / electrical hits); false: only run_interference_check detects.',
      ),
  }),
  run: (doc, { aspects, clearanceMm, localCheck }): CommandResult => {
    const current = getInterference(doc);
    const rules: Record<string, number> = { ...current.clearanceMm };
    for (const [key, distance] of Object.entries(clearanceMm ?? {})) {
      const match = CLASS_KEY.exec(key);
      if (match === null || !Number.isFinite(distance) || distance < 0)
        return refuseInterference(
          doc,
          NAME,
          'ICK_CLEARANCE_INVALID',
          `clearance "${key}": ${distance} is not a valid rule`,
          [],
          [`clearanceMm.${key}`],
        );
      const normalized = classPairKey(match[1] as string, match[2] as string);
      if (distance === 0) delete rules[normalized];
      else rules[normalized] = distance;
    }
    const settings = { ...current.aspects };
    for (const aspect of ASPECTS) {
      const wanted = aspects?.[aspect as Aspect];
      if (wanted !== undefined) settings[aspect] = wanted;
    }
    const next = { ...current, aspects: settings, clearanceMm: rules, localCheck: localCheck ?? current.localCheck };
    if (JSON.stringify(next) === JSON.stringify(current) && doc.systems?.interference !== undefined)
      return noop(doc, `${NAME}: settings already as requested; no-op.`);
    const ruleText = Object.entries(rules).map(([key, distance]) => `${key} ${distance} mm`);
    return report(
      withInterference(doc, next),
      `Interference settings: ${ASPECTS.map((aspect) => `${aspect} ${settings[aspect]}`).join(', ')}; clearance ${ruleText.length === 0 ? 'none' : ruleText.join(', ')}; local check ${next.localCheck ? 'on' : 'off'}.`,
      { aspects: settings, clearanceMm: rules, localCheck: next.localCheck },
    );
  },
});
