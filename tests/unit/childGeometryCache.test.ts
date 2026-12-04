import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type Entity } from '@core/model/types';
import { acquireChildGeometry, releaseChildGeometry } from '@ui/viewport/3d/instanceArray/childGeometryCache';

function child(command: string, params: Record<string, unknown>): Entity {
  const result = execute(createEmptyDocument(), command, params);
  return result.document.entities[result.affected[0] ?? ''] as Entity;
}

describe('childGeometryCache', () => {
  it('shares one bounded set of tier geometries per child, disposed with the last hold', () => {
    const tree = child('add_icosphere_mesh', { radius: 2, level: 4 });
    const first = acquireChildGeometry(tree);
    const second = acquireChildGeometry(tree);
    expect(second).toBe(first);
    expect(first.full.boundingSphere).not.toBeNull();
    expect(first.box.boundingBox).not.toBeNull();
    expect(first.coarse?.boundingSphere).not.toBeNull();
    let disposed = 0;
    first.full.addEventListener('dispose', () => (disposed += 1));
    releaseChildGeometry(tree);
    expect(disposed).toBe(0);
    releaseChildGeometry(tree);
    expect(disposed).toBe(1);
    expect(acquireChildGeometry(tree)).not.toBe(first);
    releaseChildGeometry(tree);
    releaseChildGeometry(tree);
  });

  it('builds no coarse tier for a primitive child', () => {
    const box = child('add_box', { size: [1, 1, 1] });
    expect(acquireChildGeometry(box).coarse).toBeUndefined();
    releaseChildGeometry(box);
  });
});
