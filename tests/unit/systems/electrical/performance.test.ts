/** TECHNICAL_SPEC §7 budgets: route_cables for 2000 cables over 5100 containment edges within 5 s, check_electrical on that model within 2 s (the lattice has 4 angled corners, border tees and interior crosses: the junction classification is part of the measured work). */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { withElectrical, type Cable, type ContainmentRun, type ElectricalSlice } from '@aec/systems/electrical/model';
import { LADDER_SPEC } from './fixtures';

const GRID = 50;
const BUDGET_MS = 5000;
const CHECK_BUDGET_MS = 2000;

function lattice(): ElectricalSlice {
  const runs: Record<string, ContainmentRun> = {};
  const runOrder: string[] = [];
  const add = (id: string, start: [number, number, number], direction: '+X' | '+Y'): void => {
    runs[id] = {
      id,
      specId: 'LADDER-300',
      type: 'ladder',
      widthMm: 300,
      start,
      legs: [{ direction, length: 1000 }],
      barriers: [],
      classes: ['lv_power'],
      entityIds: [],
    };
    runOrder.push(id);
  };
  for (let i = 0; i <= GRID; i++)
    for (let j = 0; j < GRID; j++) {
      add(`h${i}-${j}`, [j * 1000, i * 1000, 4000], '+X');
      add(`v${j}-${i}`, [i * 1000, j * 1000, 4000], '+Y');
    }
  const cables: Record<string, Cable> = {};
  const cableOrder: string[] = [];
  for (let k = 0; k < 2000; k++) {
    const id = `cable-${k}`;
    const [a, b] = [(k * 7) % 8, (k * 13) % GRID];
    cables[id] = {
      id,
      tag: `C-${k}`,
      odMm: 20,
      bendFactor: 8,
      segregation: 'lv_power',
      from: { point: [a * 1000 + 500, ((k * 3) % 8) * 1000 + 500, 500] },
      to: { point: [b * 1000 + 300, ((k * 11) % GRID) * 1000 + 300, 500] },
    };
    cableOrder.push(id);
  }
  return {
    version: 1,
    specs: {
      'LADDER-300': {
        ...(LADDER_SPEC as object),
        conduitSizes: [],
        fittings: ['bend', 'tee', 'cross', 'reducer'],
        reducerLengthMm: 300,
      } as never,
    },
    specOrder: ['LADDER-300'],
    runs,
    runOrder,
    cables,
    cableOrder,
    paths: {},
    converted: {},
  };
}

describe('route_cables budget (spec 7)', () => {
  it('routes 2000 cables over a lattice of 5100 edges, every cable, within the budget', () => {
    const doc = withElectrical(createEmptyDocument(), lattice());
    const started = performance.now();
    const result = execute(doc, 'route_cables', { all: true });
    const elapsed = performance.now() - started;
    expect(result.rejected).toBeUndefined();
    expect(result.affected).toHaveLength(2000);
    expect((result.data as { failures: unknown[] }).failures).toEqual([]);
    expect(elapsed).toBeLessThan(BUDGET_MS);
    const started2 = performance.now();
    const checked = execute(result.document, 'check_electrical', {});
    expect(performance.now() - started2).toBeLessThan(CHECK_BUDGET_MS);
    expect((checked.data as { counts: { byCode: Record<string, number> } }).counts.byCode['ELC_NO_FITTING']).toBe(4);
  });
});
