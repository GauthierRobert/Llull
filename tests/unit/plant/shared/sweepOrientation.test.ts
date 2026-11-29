/** Swept parts of any direction have outward normals (signed volume > 0 and equal to area x length), so no export reads them inside-out. */

import { describe, expect, it } from 'vitest';
import type { MeshData, Vec3 } from '@core/model/types';
import { STEEL_PROFILES, profileOutline, sectionProperties } from '@aec/steel/profiles';
import { sweepMesh } from '@aec/shared/mesh';
import { signedVolume } from './meshChecks';

const DIRECTIONS: Vec3[] = [];
for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 0.3, 1, -0.3]) if (x || y || z) DIRECTIONS.push([x, y, z]);
DIRECTIONS.push([0.01, 0, 1], [0, 0.02, -1], [1, 0, 0.0449], [-3, 4, -0.5]);

describe('sweepMesh orientation', () => {
  it('has positive signed volume equal to section area x length in every direction, for solid and hollow profiles', () => {
    const shapes = ['CHS', 'FL', 'RHS', 'I', 'L', 'U'];
    const profiles = shapes.map((shape) => STEEL_PROFILES.find((candidate) => candidate.shape === shape));
    for (const profile of profiles) {
      expect(profile).toBeDefined();
      if (profile === undefined) continue;
      const { outer, holes } = profileOutline(profile);
      for (const direction of DIRECTIONS) {
        const length = 1000;
        const norm = Math.hypot(...direction);
        const end: Vec3 = [(direction[0] / norm) * length, (direction[1] / norm) * length, (direction[2] / norm) * length];
        for (const roll of [0, 0.7]) {
          const mesh = sweepMesh(outer, holes, [10, 20, 30], [10 + end[0], 20 + end[1], 30 + end[2]], roll, 1) as MeshData;
          const volume = signedVolume(mesh);
          expect(volume, `${profile.name} ${direction.join(',')} roll ${roll}`).toBeGreaterThan(0);
          expect(volume / (sectionProperties(profile).area * length)).toBeCloseTo(1, 2);
        }
      }
    }
  });
});
