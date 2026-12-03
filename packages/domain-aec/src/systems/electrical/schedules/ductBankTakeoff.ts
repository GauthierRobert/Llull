/** Duct bank quantities (S3P-ELE-02): conduit length (ways x run length, corner to corner) and net concrete volume per configuration. */

import type { ContainmentGraph } from '../graph/containmentGraph';
import type { ElectricalSlice } from '../model';
import { ductBankSection } from '../route/ductBank';

export interface DuctBankLine {
  readonly size: string;
  readonly runs: number;
  readonly ways: number;
  readonly lengthM: number;
  readonly conduitLengthM: number;
  readonly concreteM3: number;
}

/** One line per duct bank configuration in use, sorted by name. */
export function ductBankTakeoff(electrical: ElectricalSlice, graph: ContainmentGraph): DuctBankLine[] {
  const lines = new Map<string, { runs: number; ways: number; lengthMm: number; concreteMm3: number }>();
  for (const runId of electrical.runOrder) {
    const run = electrical.runs[runId];
    const spec = run === undefined ? undefined : electrical.specs[run.specId];
    const bank = run?.type === 'duct_bank' && spec !== undefined ? ductBankSection(spec, run.size) : null;
    if (run === undefined || bank === null) continue;
    const lengthMm = (graph.geometry.get(runId)?.segments ?? []).reduce((sum, segment) => sum + segment.lengthMm, 0);
    const known = lines.get(bank.config.name) ?? { runs: 0, ways: bank.ways, lengthMm: 0, concreteMm3: 0 };
    lines.set(bank.config.name, {
      ...known,
      runs: known.runs + 1,
      lengthMm: known.lengthMm + lengthMm,
      concreteMm3: known.concreteMm3 + bank.concreteAreaMm2 * lengthMm,
    });
  }
  return [...lines]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([size, line]) => ({
      size,
      runs: line.runs,
      ways: line.ways,
      lengthM: line.lengthMm / 1000,
      conduitLengthM: (line.ways * line.lengthMm) / 1000,
      concreteM3: line.concreteMm3 / 1e9,
    }));
}
