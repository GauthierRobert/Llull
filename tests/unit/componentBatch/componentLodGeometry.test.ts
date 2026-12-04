import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type Entity } from '@core/model/types';
import {
  DECIMATE_MAX_TRIANGLES,
  buildBoxGeometry,
  buildCoarseGeometry,
  hasCoarseTier,
} from '@ui/viewport/3d/componentBatch/componentLodGeometry';

function solid(command: string, params: Record<string, unknown>): Entity {
  const result = execute(createEmptyDocument(), command, params);
  const entity = result.document.entities[result.affected[0] ?? ''];
  if (entity === undefined) throw new Error(`no entity from ${command}`);
  return entity;
}

const triangles = (g: { getAttribute: (n: string) => { count: number } | undefined }): number =>
  (g.getAttribute('position')?.count ?? 0) / 3;

describe('buildCoarseGeometry', () => {
  it('decimates a large mesh child to well under its triangle count', () => {
    const sphere = solid('add_icosphere_mesh', { radius: 2, level: 4 }); // 5,120 triangles
    const coarse = buildCoarseGeometry(sphere);
    expect(coarse).toBeDefined();
    expect(triangles(coarse as never)).toBeGreaterThan(0);
    expect(triangles(coarse as never)).toBeLessThan(5120 / 2);
  });

  it('clusters a mesh above the decimation cap (500k-triangle foliage) to a few thousand triangles, quickly, once per mesh', () => {
    const sphere = solid('add_icosphere_mesh', { radius: 2, level: 6 }); // 81,920 triangles
    expect(sphere.kind === 'mesh' && sphere.mesh.indices.length / 3).toBeGreaterThan(DECIMATE_MAX_TRIANGLES);
    const started = performance.now();
    const coarse = buildCoarseGeometry(sphere);
    expect(performance.now() - started).toBeLessThan(5000);
    expect(triangles(coarse as never)).toBeGreaterThan(1000);
    expect(triangles(coarse as never)).toBeLessThan(10_000);
    const box = new THREE.Box3().setFromBufferAttribute((coarse as THREE.BufferGeometry).getAttribute('position') as THREE.BufferAttribute);
    expect(box.max.x).toBeGreaterThan(1.8);
    expect(box.max.x).toBeLessThanOrEqual(2 + 1e-6);
    const again = buildCoarseGeometry({ ...sphere, id: 'copy' });
    expect(triangles(again as never)).toBe(triangles(coarse as never));
  });

  it('has no coarse mesh for a small mesh or a primitive', () => {
    expect(hasCoarseTier(solid('add_icosphere_mesh', { radius: 2, level: 1 }))).toBe(false);
    expect(buildCoarseGeometry(solid('add_icosphere_mesh', { radius: 2, level: 1 }))).toBeUndefined();
    expect(buildCoarseGeometry(solid('add_box', { size: [1, 1, 1] }))).toBeUndefined();
  });
});

describe('buildBoxGeometry', () => {
  it('is the 12-triangle bounding box of the full geometry, same frame', () => {
    const full = new THREE.SphereGeometry(2, 16, 12).translate(10, 0, 0);
    const box = buildBoxGeometry(full);
    box.computeBoundingBox();
    expect((box.index?.count ?? 0) / 3).toBe(12);
    expect(box.boundingBox?.min.x).toBeCloseTo(8, 6);
    expect(box.boundingBox?.max.x).toBeCloseTo(12, 6);
  });

  it('is empty for an empty geometry', () => {
    expect(buildBoxGeometry(new THREE.BufferGeometry()).getAttribute('position')).toBeUndefined();
  });
});
