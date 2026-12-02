/** `hvac_takeoff` (HVC §4, FR-S3P-05): sheet-metal area by gauge, length by size, fitting, component and terminal counts. */

import { own } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { coveringRows } from '../flow/covering';
import { largestDimension, sectionLabel, sectionPerimeter } from '../flow/section';
import { getHvac, type DuctSection, type HvacSpec } from '../model';
import { buildNetwork, type RunNode } from '../network/network';

/** Gauge row label of `section` in `spec` (first row whose maxSizeMm covers the largest dimension), or `unspecified`. */
export function gaugeOf(spec: HvacSpec, section: DuctSection): { label: string; thicknessMm: number | null } {
  const row = spec.gauges.find((gauge) => gauge.maxSizeMm >= largestDimension(section) - 1e-9);
  return row === undefined
    ? { label: 'unspecified', thicknessMm: null }
    : { label: row.label ?? `${row.thicknessMm} mm`, thicknessMm: row.thicknessMm };
}

/** Sheet area of a straight duct: perimeter x length, m2. */
export const sheetAreaM2 = (section: DuctSection, lengthMm: number): number => (sectionPerimeter(section) * lengthMm) / 1e6;

interface CoveringTotal {
  readonly kind: string;
  readonly specId: string;
  readonly id: string;
  readonly material: string;
  readonly thicknessMm: number;
  areaM2: number;
  runs: number;
}

/** Adds the insulation and lining of `node` (areas on the sheet surface covered, `areaM2` = the run sheet area) to `totals`. */
function addCoverings(totals: Map<string, CoveringTotal>, node: RunNode, areaM2: number): void {
  const rows = coveringRows(node.run, node.spec);
  if (typeof rows === 'string') return;
  for (const row of [rows.insulation, rows.lining]) {
    if (row === undefined) continue;
    const key = `${row.kind}|${node.spec.id}|${row.id}`;
    const entry = totals.get(key) ?? {
      kind: row.kind,
      specId: node.spec.id,
      id: row.id,
      material: row.material,
      thicknessMm: row.thicknessMm,
      areaM2: 0,
      runs: 0,
    };
    totals.set(key, { ...entry, areaM2: entry.areaM2 + areaM2, runs: entry.runs + 1 });
  }
}

const DAMPERS: ReadonlySet<string> = new Set(['volume_damper', 'fire_damper', 'smoke_damper', 'fire_smoke_damper']);

/**
 * @invariant read-only; lengths corner to corner (elbows included in the straight length); unsized runs are listed, not measured
 * @failure unknown system -> no-op summary naming it
 */
export const hvacTakeoff = defineCommand({
  name: 'hvac_takeoff',
  description:
    'HVAC material takeoff of one system or all: per run length (m, corner to corner) and sheet area (perimeter x length, m2) with its gauge (spec gauges by largest dimension), totals by gauge and by size, ' +
    'counts { elbows, tees, takeoffs, transitions, dampers, components, terminals } and components by type. Insulation and lining (set_duct_covering) are reported by type in coverings[] = { kind, specId, id, material, thicknessMm, areaM2, runs } with totalInsulationM2 / totalLiningM2 (area on the sheet surface covered: sheet perimeter x corner-to-corner length). Unsized runs are listed in unsized.',
  annotations: { readOnly: true },
  params: z.object({ systemId: z.string().describe('System id (default every system).').optional() }),
  run: (doc, { systemId }): CommandResult => {
    const hvac = getHvac(doc);
    if (systemId !== undefined && own(hvac.systems, systemId) === undefined)
      return report(doc, `hvac_takeoff: no HVAC system ${systemId}; no-op.`);
    const runs: Record<string, unknown>[] = [];
    const byGauge = new Map<string, { thicknessMm: number | null; areaM2: number }>();
    const bySize = new Map<string, number>();
    const counts = { elbows: 0, tees: 0, takeoffs: 0, transitions: 0, dampers: 0, components: 0, terminals: 0 };
    const componentsByType: Record<string, number> = {};
    const unsized: string[] = [];
    const coverings = new Map<string, CoveringTotal>();
    for (const id of systemId === undefined ? hvac.systemOrder : [systemId]) {
      const network = buildNetwork(hvac, id);
      for (const node of network.nodes.values()) {
        const { run, geometry } = node;
        counts.elbows += geometry.elbows.length;
        counts.terminals += node.terminals.length;
        counts.takeoffs += node.terminals.filter((terminal) => terminal.atMm < geometry.lengthMm - 1e-6).length;
        for (const child of node.children) {
          const childRun = network.nodes.get(child.runId)?.run;
          if (child.kind === 'branch') counts.tees += 1;
          else if (childRun !== undefined && JSON.stringify(childRun.section) !== JSON.stringify(run.section)) counts.transitions += 1;
        }
        for (const component of node.components) {
          counts.components += 1;
          if (DAMPERS.has(component.type)) counts.dampers += 1;
          componentsByType[component.type] = (componentsByType[component.type] ?? 0) + 1;
        }
        if (run.section === 'auto') {
          unsized.push(run.id);
          continue;
        }
        const area = sheetAreaM2(run.section, geometry.lengthMm);
        const gauge = gaugeOf(node.spec, run.section);
        const label = sectionLabel(run.section);
        addCoverings(coverings, node, area);
        runs.push({
          id: run.id,
          systemId: id,
          size: label,
          lengthM: geometry.lengthMm / 1000,
          sheetM2: area,
          gauge: gauge.label,
          ...(run.insulationId === undefined ? {} : { insulationId: run.insulationId }),
          ...(run.liningId === undefined ? {} : { liningId: run.liningId }),
        });
        const entry = byGauge.get(gauge.label) ?? { thicknessMm: gauge.thicknessMm, areaM2: 0 };
        byGauge.set(gauge.label, { ...entry, areaM2: entry.areaM2 + area });
        bySize.set(label, (bySize.get(label) ?? 0) + geometry.lengthMm / 1000);
      }
    }
    const totalArea = [...byGauge.values()].reduce((sum, entry) => sum + entry.areaM2, 0);
    const coveringRowsOut = [...coverings.values()];
    const coveredArea = (kind: string): number =>
      coveringRowsOut.filter((entry) => entry.kind === kind).reduce((sum, entry) => sum + entry.areaM2, 0);
    return report(
      doc,
      `HVAC takeoff${systemId === undefined ? '' : ` of ${systemId}`}: ${runs.length} run(s), ${+totalArea.toFixed(4)} m2 of sheet, ${counts.elbows} elbow(s), ${counts.tees} tee(s), ${counts.takeoffs} take-off(s), ${counts.dampers} damper(s), ${counts.terminals} terminal(s)${coveringRowsOut.length === 0 ? '' : `, insulation ${+coveredArea('insulation').toFixed(4)} m2, lining ${+coveredArea('lining').toFixed(4)} m2`}${unsized.length === 0 ? '' : `; unsized: ${unsized.join(', ')}`}.`,
      {
        runs,
        sheetByGauge: [...byGauge].map(([gauge, entry]) => ({ gauge, ...entry })),
        lengthBySize: [...bySize].map(([size, lengthM]) => ({ size, lengthM })),
        counts,
        componentsByType,
        unsized,
        totalSheetM2: totalArea,
        coverings: coveringRowsOut,
        totalInsulationM2: coveredArea('insulation'),
        totalLiningM2: coveredArea('lining'),
      },
    );
  },
});
