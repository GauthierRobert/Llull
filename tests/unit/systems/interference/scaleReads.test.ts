/** The indexed reads of the plant-scale paths (S3P-PRJ-09): equipment-zone hits, slab crossings and the drawing catalog window return what the full scans did. */
import { describe, expect, it } from 'vitest';
import { getBuilding } from '@aec/building/model';
import type { EquipmentElement } from '@aec/building/types';
import { slabsCrossedBy } from '@aec/industrial/clash/clashSlabs';
import { buildCatalog } from '@aec/systems/drawings/read';
import { zoneHits } from '@aec/systems/interference/zones';
import { apply } from '../../../helpers/commandAssertions';
import { scalePlant } from '../../../../server/tests/perf/plantScaleFixture';

const touches = (a: { min: readonly number[]; max: readonly number[] }, b: { min: readonly number[]; max: readonly number[] }): boolean =>
  [0, 1, 2].every((axis) => (a.min[axis] as number) <= (b.max[axis] as number) && (b.min[axis] as number) <= (a.max[axis] as number));

describe('plant-scale indexed reads', () => {
  const doc = scalePlant(600);

  it('catalog.near returns the objects touching a window, in catalog order', () => {
    const catalog = buildCatalog(doc);
    expect(catalog.objects.length).toBeGreaterThan(64);
    for (const window of [
      { min: [0, -1000, 0], max: [5000, 3000, 6000] },
      { min: [100000, 0, 0], max: [140000, 9000, 6000] },
      { min: [-1e6, -1e6, -1e6], max: [1e6, 1e6, 1e6] },
      { min: [1e7, 1e7, 1e7], max: [1e7 + 1, 1e7 + 1, 1e7 + 1] },
    ] as const) {
      const expected = catalog.objects.filter((object) => touches(object, window)).map((object) => object.id);
      expect(catalog.near(window as never).map((object) => object.id)).toEqual(expected);
    }
  });

  it('zoneHits finds a tray in an equipment clearance zone among hundreds of objects', () => {
    const building = getBuilding(doc);
    const equipment = Object.values(building.elements).find((element): element is EquipmentElement => element.category === 'equipment');
    expect(equipment).toBeDefined();
    const [x, y] = (equipment as EquipmentElement).location;
    const withTray = apply(doc, 'add_cable_tray', {
      points: [
        [x - 200, y, 500],
        [x + 200, y, 500],
      ],
      width: 200,
      height: 100,
    });
    const hits = zoneHits(withTray, 5);
    expect(hits.some((hit) => hit.pair.includes((equipment as EquipmentElement).id) && hit.aspects.includes('maintenance'))).toBe(true);
    expect(zoneHits(doc, 5).filter((hit) => hit.pair.includes((equipment as EquipmentElement).id))).toEqual([]);
  });

  it('slabsCrossedBy takes an explicit slab list or reads the building', () => {
    const equipment = Object.values(getBuilding(doc).elements).find(
      (element): element is EquipmentElement => element.category === 'equipment',
    ) as EquipmentElement;
    expect(slabsCrossedBy(getBuilding(doc), equipment, 5)).toEqual([]);
    expect(slabsCrossedBy(getBuilding(doc), equipment, 5, [])).toEqual([]);
  });
});
