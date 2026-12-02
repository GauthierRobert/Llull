/** The artifact store refuses a `fe_topology_mesh` file that lacks the fields its readers use. */
import { describe, expect, it } from 'vitest';
import { isArtifact } from '../src/fea/artifactStore';

const good = { kind: 'fe_topology_mesh', meshHash: 'a', xPhys: 'AAAA', grid: { kind: 'mesh', elements: 1 } };

describe('isArtifact fe_topology_mesh', () => {
  it('accepts the shape and refuses a missing or mistyped field', () => {
    expect(isArtifact(good)).toBe(true);
    for (const bad of [
      { ...good, meshHash: 1 },
      { ...good, xPhys: undefined },
      { ...good, grid: undefined },
      { ...good, grid: { kind: 'voxel', elements: 1 } },
      { ...good, grid: { kind: 'mesh', elements: 1.5 } },
      { ...good, solver: 'multigrid' },
      { ...good, solver: { kind: 'cg' } },
      { ...good, solver: { warnings: 'TOP_SOLVER_FALLBACK' } },
      { ...good, solver: { warnings: [{ code: 1, message: 'x' }] } },
      { ...good, solver: { warnings: [null] } },
    ])
      expect(isArtifact(bad)).toBe(false);
    expect(isArtifact({ ...good, solver: { kind: 'jacobi', warnings: [{ code: 'A', message: 'b' }] } })).toBe(true);
    expect(isArtifact({ kind: 'fe_topology' })).toBe(true);
    expect(isArtifact(null)).toBe(false);
  });
});
