/** A document that places derived bodies serializes the same live and after a reload (record key order included). */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { apply } from '../../helpers/commandAssertions';
import { cs150Document } from '../plant/piping/rteFixtures';
import { cableParams, trayDoc } from './electrical/fixtures';
import { STRUT_CATALOG, straightLine } from './supports/trapezeFixtures';

function expectReloads(doc: CadDocument): void {
  const json = serializeDocument(doc, { includeDerived: false });
  expect(serializeDocument(deserializeDocument(json), { includeDerived: false })).toBe(json);
  const full = serializeDocument(doc, { includeDerived: true });
  expect(serializeDocument(deserializeDocument(full), { includeDerived: true })).toBe(full);
}

const HEA = {
  type: 'HEA200',
  heightMm: 190,
  ratedLoadN: 1e6,
  source: 'maker',
  sectionModulusMm3: 389000,
  inertiaMm4: 3.69e7,
  elasticModulusMpa: 210000,
  allowableStressMpa: 160,
  weightKgPerM: 42.3,
};

describe('derived entities reload in the order the live document holds them', () => {
  it('place_cable_markers', () => {
    const routed = apply(apply(trayDoc(), 'import_cable_list', { rows: [cableParams('C-1')] }), 'route_cables', { all: true });
    expectReloads(apply(routed, 'place_cable_markers', { all: true, intervalMm: 10000, atTrayEntries: true }));
  });

  it('place_designed_support, then a second one', () => {
    const line = straightLine(cs150Document(), '1001', 0);
    const doc = apply(line.doc, 'import_support_catalog', {
      catalog: { ...STRUT_CATALOG, components: [...STRUT_CATALOG.components, HEA] },
    });
    const goal = (alongMm: number): Record<string, unknown> => ({
      runId: line.runId,
      alongMm,
      frame: 'goal_post',
      section: 'HEA200',
      widthMm: 2000,
      base: { kind: 'elevation', elevationMm: 0 },
    });
    expectReloads(apply(apply(doc, 'place_designed_support', goal(5000)), 'place_designed_support', goal(2000)));
  });

  it('define_space_along_path', () => {
    const polyline = [
      [0, 0],
      [10000, 0],
      [10000, 10000],
    ];
    const first = apply(createEmptyDocument(), 'define_space_along_path', {
      name: 'ESC',
      kind: 'escape',
      polyline,
      width: 1000,
      zMin: 0,
      zMax: 2200,
    });
    expectReloads(apply(first, 'define_space_along_path', { name: 'ESC2', kind: 'escape', polyline, width: 800, zMin: 0, zMax: 2200 }));
  });
});
