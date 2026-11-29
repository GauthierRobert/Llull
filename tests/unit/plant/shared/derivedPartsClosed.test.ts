/** Every derived plant part (piping run with valve and tee, tank, exchanger, vessel, pump) is a closed outward 2-manifold as the exporters tessellate it. */

import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { routedPumpToVesselWithTee, valveScene } from '../piping/rteFixtures';
import { bemDocument, drumDocument, pumpDocument, separatorDocument, tankDocument } from '../equipment/equipmentFixtures';
import { edgeStats, signedVolume, solidMesh } from './meshChecks';

function expectClosedOutward(doc: CadDocument, minimumParts: number): void {
  const solids = Object.values(doc.entities).filter((entity) => ['revolution', 'mesh', 'box'].includes(entity.kind));
  expect(solids.length).toBeGreaterThanOrEqual(minimumParts);
  for (const entity of solids) {
    const mesh = solidMesh(entity);
    if (mesh.indices.length === 0) continue;
    const stats = edgeStats(mesh);
    expect([...stats.uses], `${entity.id} ${entity.name ?? ''} edge uses`).toEqual([2]);
    expect(signedVolume(mesh), `${entity.id} ${entity.name ?? ''} signed volume`).toBeGreaterThan(0);
  }
}

describe('derived plant parts', () => {
  it('piping run with a gate valve (body, stem, wheel), flanges, gaskets and pipes', () => {
    expectClosedOutward(valveScene().doc, 10);
  });
  it('a routed run with a tee and branch', () => {
    expectClosedOutward(routedPumpToVesselWithTee().doc, 10);
  });
  it('API 650 tank (bottom, courses, roof, nozzles)', () => {
    expectClosedOutward(tankDocument(), 8);
  });
  it('TEMA BEM exchanger (shell, channels, bonnets, tubesheets, nozzles)', () => {
    expectClosedOutward(bemDocument(), 8);
  });
  it('vertical vessel, horizontal drum and pump', () => {
    expectClosedOutward(separatorDocument(), 3);
    expectClosedOutward(drumDocument(), 2);
    expectClosedOutward(pumpDocument(), 2);
  });
});
