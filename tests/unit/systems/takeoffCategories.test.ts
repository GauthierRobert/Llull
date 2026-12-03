/** Review fixes of S3P-M12: plugin takeoff lines have their own categories (a building rate never prices them), a converted legacy tray is measured once, sources run once per quantity_takeoff. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { apply, data } from '../../helpers/commandAssertions';
import { buildUnitFixture } from '../../helpers/s3pUnitFixture';
import { equipmentDoc, withSpec } from './electrical/fixtures';

interface Line {
  key: string;
  category: string;
  quantity: number;
}
const lines = (doc: Parameters<typeof data>[0]): Line[] => data<{ lines: Line[] }>(doc, 'quantity_takeoff', {}).lines;
const metres = (all: Line[]): number =>
  all.filter((line) => /^(tray|racewayCarrier)\./.test(line.key) && line.key.endsWith('.m')).reduce((sum, line) => sum + line.quantity, 0);

describe('converted legacy trays', () => {
  it('converting a tray leaves the raceway metres unchanged (no double count)', () => {
    let doc = withSpec(equipmentDoc());
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [0, 0, 4000],
        [5000, 0, 4000],
        [5000, 4000, 4000],
      ],
      width: 300,
      height: 60,
      system: 'power',
    });
    const before = metres(lines(doc));
    expect(before).toBeGreaterThan(8);
    const converted = apply(doc, 'convert_cable_tray', {
      specId: 'LADDER-300',
      elementIds: ['tray-1'],
      classBySystem: { power: 'lv_power' },
    });
    expect(metres(lines(converted))).toBeCloseTo(before, 0);
  });
});

describe('categories and rates', () => {
  const { doc } = buildUnitFixture();
  const all = lines(doc);

  it('every plugin line has its own category, none of the building ones', () => {
    const own: Record<string, string> = {
      duct: 'duct',
      racewayCarrier: 'raceway',
      cable: 'cable',
      trench: 'excavation',
      provision: 'provision',
      cableMarker: 'cableMarker',
      instrument: 'instrument',
    };
    for (const line of all) {
      const group = line.key.split('.')[0] as string;
      if (own[group] !== undefined) expect(line.category, line.key).toBe(own[group]);
    }
    expect(all.some((line) => line.key.startsWith('duct.'))).toBe(true);
  });

  it('the tray rate prices no cable, duct or raceway line; a cable rate prices only cables', () => {
    const trayRate = data<{ lines: Array<{ key: string; rate: number | null }> }>(doc, 'estimate_cost', {
      rates: { 'tray.*.m': 10, 'pipe.*.m': 10, 'footing.*.m3': 10, 'connection.*.ea': 10 },
    });
    const priced = trayRate.lines.filter((line) => line.rate !== null).map((line) => line.key);
    for (const prefix of ['cable.', 'racewayCarrier.', 'duct.', 'trench.', 'provision.'])
      expect(
        priced.some((key) => key.startsWith(prefix)),
        prefix,
      ).toBe(false);
    const cableRate = data<{ lines: Array<{ key: string; rate: number | null }> }>(doc, 'estimate_cost', { rates: { 'cable.*.m': 5 } });
    expect(cableRate.lines.filter((line) => line.rate !== null).map((line) => line.key)).toEqual(['cable.lv_power.m']);
  });

  it('supports of different kinds do not share a key: an assembly named trapeze or byRule stays apart from trapezes and rule supports', () => {
    const keys = all.map((line) => line.key);
    expect(keys).toContain('supportDesigned.goal_post.ea');
    expect(keys.filter((key) => key.startsWith('supportTrapeze')).length).toBeLessThanOrEqual(1);
  });

  it('is pure and a second call answers the same lines', () => {
    const before = JSON.stringify(doc);
    const again = execute(doc, 'quantity_takeoff', {});
    expect(JSON.stringify(doc)).toBe(before);
    expect(again.data).toEqual(execute(doc, 'quantity_takeoff', {}).data);
  });
});
