/** `convert_cable_tray` (ELC §4): legacy `add_cable_tray` elements become spec-driven runs; the legacy element is kept and the map element -> runs is stored. */

import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { elementsOf, getBuilding } from '../../../building/model';
import { refuse } from '../codes';
import { SEGREGATION_CLASSES, getElectrical, withElectrical, type ContainmentRun, type SegregationClass } from '../model';
import { buildGraph } from '../graph/containmentGraph';
import { newRunJunctionProblem } from '../graph/junctionFittings';
import { checkRunInput } from './routeContainment';
import { chainTrays, type PreparedTray } from './trayChains';
import { withRunEntities } from './derive';
import { runGeometry } from './runGeometry';

/**
 * @affects systems.electrical.runs[new ids], systems.electrical.converted[element id]; legacy elements are untouched
 * @invariant legacy trays whose ends meet two at a time (same width, height, class) become one run of type tray with the spec bend at the corner, collinear legs merged; other trays one run each, one leg per polyline segment (z = level elevation + point z); width must be a spec width; already converted elements are skipped; atomic
 * @failure unknown spec -> ELC_SPEC_UNKNOWN; width not in the spec -> ELC_CONVERT_NO_SIZE; no class for an element -> ELC_ROUTE_INVALID; bad geometry or no bend radius -> the run refusal; unknown element / none -> ELC_ROUTE_INVALID
 */
export const convertCableTray = defineCommand({
  name: 'convert_cable_tray',
  description:
    'Convert legacy cable tray elements (add_cable_tray) into spec-driven containment runs of type tray with bends from the spec. Pass elementIds or all: true. ' +
    'The tray width must be one of the spec widths (ELC_CONVERT_NO_SIZE otherwise). The segregation class comes from classBySystem[element.system] or segregation. The legacy element is kept; ' +
    'the map element -> runs is stored so a converted tray is not converted twice. Selected trays whose ends meet two at a time with the same width, height and class become ONE run (the spec bend is placed at the corner; collinear joins merge). Document in mm.',
  params: z.object({
    specId: z.string().describe('Containment spec id (import_containment_spec).'),
    elementIds: z.array(z.string()).describe('Ids of legacy cable tray elements (find in building_schedule kind tray).').optional(),
    all: z.boolean().describe('Convert every legacy cable tray not converted yet.').optional(),
    segregation: z.enum(SEGREGATION_CLASSES).describe('Class of every converted run without a classBySystem entry.').optional(),
    classBySystem: z
      .record(z.string(), z.enum(SEGREGATION_CLASSES))
      .describe('Class by the legacy free-text system, e.g. { "power": "lv_power", "data": "data" }.')
      .optional(),
  }),
  run: (doc, { specId, elementIds, all, segregation, classBySystem }): CommandResult => {
    const fail = (code: string, reason: string, ids: string[] = []): CommandResult => refuse(doc, 'convert_cable_tray', code, reason, ids);
    if (doc.units !== 'mm') return fail('ELC_UNITS_UNSUPPORTED', 'the document is not in mm');
    const electrical = getElectrical(doc);
    const spec = electrical.specs[specId];
    if (spec === undefined) return fail('ELC_SPEC_UNKNOWN', `no spec ${specId}`, [specId]);
    const building = getBuilding(doc);
    const trays = elementsOf(building, 'tray');
    const wanted = [...new Set(all === true ? trays.map((tray) => tray.id) : (elementIds ?? []))];
    if (wanted.length === 0) return fail('ELC_ROUTE_INVALID', 'give elementIds or all: true (and the document must have cable trays)');
    if (!spec.types.includes('tray'))
      return fail('ELC_ROUTE_INVALID', `spec ${specId} has no tray type (types: ${spec.types.join(', ')})`, [specId]);
    const prepared: PreparedTray[] = [];
    const skipped: string[] = [];
    for (const id of wanted) {
      const tray = trays.find((candidate) => candidate.id === id);
      if (tray === undefined) return fail('ELC_ROUTE_INVALID', `no cable tray element ${id}`, [id]);
      if (electrical.converted[id] !== undefined) {
        skipped.push(id);
        continue;
      }
      if (!spec.widthsMm.includes(tray.width))
        return fail('ELC_CONVERT_NO_SIZE', `tray ${id} is ${tray.width} mm wide; spec ${specId} has ${spec.widthsMm.join(', ')} mm`, [id]);
      const className: SegregationClass | undefined = classBySystem?.[tray.system] ?? segregation;
      if (className === undefined)
        return fail('ELC_ROUTE_INVALID', `tray ${id} (system "${tray.system}") has no class: pass segregation or classBySystem`, [id]);
      const checked = checkRunInput(spec, { specId, type: 'tray', widthMm: tray.width, segregation: className });
      if (!checked.ok) return fail(checked.code, `tray ${id}: ${checked.reason}`, [id]);
      const level = building.levels[tray.levelId];
      if (level === undefined) return fail('ELC_ROUTE_INVALID', `tray ${id} is on a level that is not in the model`, [id]);
      prepared.push({
        id,
        points: tray.points.map((point): Vec3 => [point[0], point[1], level.elevation + point[2]]),
        widthMm: tray.width,
        heightMm: tray.height,
        className,
      });
    }
    const created: ContainmentRun[] = [];
    const converted: Record<string, readonly string[]> = {};
    for (const chain of chainTrays(prepared)) {
      const run: ContainmentRun = {
        id: nextId('crun'),
        specId,
        type: 'tray',
        widthMm: chain.widthMm,
        start: chain.start,
        legs: chain.legs,
        barriers: [],
        classes: [chain.className],
        entityIds: [],
      };
      const geometry = runGeometry(run, spec);
      if (!geometry.ok) return fail(geometry.code, `tray ${chain.ids.join(' + ')}: ${geometry.reason}`, [...chain.ids]);
      created.push(run);
      for (const id of chain.ids) converted[id] = [run.id];
    }
    if (created.length === 0)
      return {
        document: doc,
        summary: `convert_cable_tray: nothing to convert (already converted: ${skipped.join(', ') || 'none'}).`,
        affected: [],
      };
    let next: CadDocument = withElectrical(doc, {
      ...electrical,
      runs: { ...electrical.runs, ...Object.fromEntries(created.map((run) => [run.id, run])) },
      runOrder: [...electrical.runOrder, ...created.map((run) => run.id)],
      converted: { ...electrical.converted, ...converted },
    });
    const problem = newRunJunctionProblem(getElectrical(next), buildGraph(getElectrical(next)), new Set(created.map((run) => run.id)));
    if (problem !== null)
      return fail(
        'ELC_NO_FITTING',
        `${problem.reason}; trays that meet at a corner convert in one call: pass all the meeting trays together (elementIds / all)`,
        [...problem.runIds],
      );
    for (const run of created) next = withRunEntities(next, run.id);
    return {
      document: next,
      summary: `Converted ${Object.keys(converted).length} cable tray(s) into ${created.length} run(s) ${created.map((run) => run.id).join(', ')} (${Object.entries(
        converted,
      )
        .map(([id, runs]) => `${id} -> ${runs.join('+')}`)
        .join('; ')})${skipped.length > 0 ? `; skipped already converted ${skipped.join(', ')}` : ''}.`,
      affected: created.map((run) => run.id),
      data: { converted, skipped },
    };
  },
});
