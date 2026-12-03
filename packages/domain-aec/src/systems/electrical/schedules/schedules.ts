/** `cable_schedule` and `electrical_takeoff` (ELC §4): read-only reports of the cable list with routed / schedule lengths and the quantities of containment and cable. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { buildGraph } from '../graph/containmentGraph';
import { pathProblem } from '../checks/checkElectrical';
import { legSections, sectionLabel } from '../route/legSections';
import { ductBankTakeoff } from './ductBankTakeoff';
import { endLabel } from '../cables/endLabel';
import { getElectrical, type Cable, type ContainmentRun } from '../model';

/**
 * @invariant scheduleLengthM = (routedLengthMm + 2 x allowanceMm) / 1000: the allowance is a parameter (termination length at each end), never a default; an unrouted cable has routedLengthMm null
 */
export const cableSchedule = defineCommand({
  name: 'cable_schedule',
  description:
    'Cable schedule: one row per cable with tag, from, to, class, od, routedLengthMm (route_cables), scheduleLengthM = (routed + 2 x allowanceMm) / 1000, the runs it passes and whether its stored route is broken. ' +
    'allowanceMm is the termination allowance at each end (required: it is project practice, not defaulted). data.rows, data.totalScheduleLengthM.',
  annotations: { readOnly: true },
  params: z.object({ allowanceMm: z.number().describe('Termination allowance at each cable end, mm (>= 0).') }),
  run: (doc, { allowanceMm }): CommandResult => {
    if (!(allowanceMm >= 0)) return { document: doc, summary: 'cable_schedule: allowanceMm must be >= 0; no-op.', affected: [] };
    const electrical = getElectrical(doc);
    const graph = buildGraph(electrical);
    const rows = electrical.cableOrder.map((id) => {
      const cable = electrical.cables[id] as Cable;
      const path = electrical.paths[id];
      return {
        id,
        tag: cable.tag,
        from: endLabel(cable.from),
        to: endLabel(cable.to),
        class: cable.segregation,
        odMm: cable.odMm,
        routedLengthMm: path?.routedLengthMm ?? null,
        scheduleLengthM: path === undefined ? null : (path.routedLengthMm + 2 * allowanceMm) / 1000,
        runs: path?.runIds ?? [],
        broken: path !== undefined && pathProblem(electrical, graph, cable) !== undefined,
      };
    });
    const total = rows.reduce((sum, row) => sum + (row.scheduleLengthM === null ? 0 : row.scheduleLengthM), 0);
    return {
      document: doc,
      summary: `Cable schedule: ${rows.length} cable(s), ${rows.filter((row) => row.routedLengthMm === null).length} unrouted, ${+total.toFixed(3)} m scheduled (allowance ${allowanceMm} mm each end).`,
      affected: [],
      data: { rows, totalScheduleLengthM: total, allowanceMm },
    };
  },
});

/**
 * @invariant containment length is corner to corner per leg; fittings are the bends of the derived runs (by angle); cable length is the stored routed length (no allowance)
 */
export const electricalTakeoff = defineCommand({
  name: 'electrical_takeoff',
  description:
    'Quantities of the electrical model: containment length by type and size (m, corner to corner), bends by type and angle, reducers by size pair, tees and crosses by host size, partitions (barriers), and cable length by cable type / OD (routed length, no termination allowance). ' +
    'Duct banks add data.ductBanks = [{ size, runs, ways, lengthM, conduitLengthM (ways x length), concreteM3 (envelope net of the conduit voids x length) }]. ' +
    'data = { containment: [{ type, size, lengthM, runs }], fittings: [{ kind: "bend" | "reducer" | "tee" | "cross", type, angleDeg? (bend), size? (reducer: "300 mm / 150 mm"; tee / cross: host size), count }], cables: [{ type, odMm, count, lengthM, unrouted }] }.',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc): CommandResult => {
    const electrical = getElectrical(doc);
    const graph = buildGraph(electrical);
    const containment = new Map<string, { type: string; size: string; lengthMm: number; runIds: Set<string>; barriers: number }>();
    const fittings = new Map<string, { kind: string; type: string; angleDeg?: number; size?: string; count: number }>();
    const addFitting = (key: string, fitting: { kind: string; type: string; angleDeg?: number; size?: string }): void => {
      const known = fittings.get(key);
      fittings.set(key, { ...fitting, count: known === undefined ? 1 : known.count + 1 });
    };
    for (const runId of electrical.runOrder) {
      const run = electrical.runs[runId] as ContainmentRun;
      const geometry = graph.geometry.get(runId);
      const sections = legSections(run);
      for (const segment of geometry?.segments ?? []) {
        const size = sectionLabel(sections[segment.leg]);
        const key = `${run.type}|${size}`;
        const known = containment.get(key) ?? { type: run.type, size, lengthMm: 0, runIds: new Set<string>(), barriers: 0 };
        if (!known.runIds.has(runId)) known.barriers += run.barriers.length;
        known.runIds.add(runId);
        containment.set(key, { ...known, lengthMm: known.lengthMm + segment.lengthMm });
      }
      for (const bend of geometry?.bends ?? []) {
        const angleDeg = Math.round(bend.angleDeg * 1000) / 1000;
        addFitting(`bend|${run.type}|${angleDeg}`, { kind: 'bend', type: run.type, angleDeg });
      }
      for (const reducer of geometry?.reducers ?? []) {
        const size = `${sectionLabel(reducer.before)} / ${sectionLabel(reducer.after)}`;
        addFitting(`reducer|${run.type}|${size}`, { kind: 'reducer', type: run.type, size });
      }
    }
    for (const junction of graph.junctions.filter((candidate) => candidate.kind !== 'angle')) {
      const host = electrical.runs[junction.hostRunId] as ContainmentRun;
      const size = junction.kind === 'reducer' ? junction.sections.join(' / ') : sectionLabel(legSections(host)[junction.hostLeg]);
      addFitting(`${junction.kind}|${host.type}|${size}`, { kind: junction.kind, type: host.type, size });
    }
    const cables = new Map<string, { type: string; odMm: number; count: number; lengthMm: number; unrouted: number }>();
    for (const id of electrical.cableOrder) {
      const cable = electrical.cables[id] as Cable;
      const key = `${cable.type ?? ''}|${cable.odMm}`;
      const known = cables.get(key) ?? { type: cable.type ?? '', odMm: cable.odMm, count: 0, lengthMm: 0, unrouted: 0 };
      const path = electrical.paths[id];
      cables.set(key, {
        ...known,
        count: known.count + 1,
        lengthMm: known.lengthMm + (path === undefined ? 0 : path.routedLengthMm),
        unrouted: known.unrouted + (path === undefined ? 1 : 0),
      });
    }
    const ductBanks = ductBankTakeoff(electrical, graph);
    const data = {
      ductBanks,
      containment: [...containment.values()].map(({ lengthMm, runIds, ...rest }) => ({
        ...rest,
        runs: runIds.size,
        lengthM: lengthMm / 1000,
      })),
      fittings: [...fittings.values()],
      cables: [...cables.values()].map(({ lengthMm, ...rest }) => ({ ...rest, lengthM: lengthMm / 1000 })),
    };
    return {
      document: doc,
      summary: `Electrical takeoff: ${electrical.runOrder.length} run(s) in ${data.containment.length} type/size group(s), ${data.fittings.reduce((sum, fit) => sum + fit.count, 0)} fitting(s), ${electrical.cableOrder.length} cable(s).`,
      affected: [],
      data,
    };
  },
});
