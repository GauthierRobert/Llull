/**
 * Face outlines of solids that are not boxes, read by the native kernel (`faceQuery.tessellateFace`, audit C-12): the plane-stress domain and the paired
 * midsurface of a 40 x 20 x 2 plate with a radius-5 hole. Skipped without llull-kernel.
 */

import { afterAll, beforeAll, expect, it } from 'vitest';
import type { GeometryKernel } from '@core/geometry/kernel';
import { setGeometryKernel } from '@core/geometry/kernel';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type Vec3 } from '@core/model/types';
import { recipeOf } from '@core/geometry/shapeRecipe';
import { is3D } from '@core/model/types';
import { planeStressDomain } from '@cae/shell/planeStressFace';
import { pairedMidsurface } from '@cae/shell/facePairing';
import { isMidsurfaceRefusal, type MidFace, type Midsurface, type MidsurfaceRefusal } from '@cae/shell/types';
import type { IsolatedKernel } from '../src/kernel/isolatedKernel';
import { createNativeTestKernel, describeNative } from './kernelTestSupport';

const area = (loop: readonly Vec3[]): number =>
  Math.abs(
    loop.reduce((sum, [x, y], k) => sum + x * (loop[(k + 1) % loop.length]?.[1] ?? 0) - (loop[(k + 1) % loop.length]?.[0] ?? 0) * y, 0),
  ) / 2;
const netArea = (face: MidFace): number => area(face.outer) - face.holes.reduce((sum, hole) => sum + area(hole), 0);

const faceOf = (found: Midsurface | MidsurfaceRefusal): MidFace => {
  if (isMidsurfaceRefusal(found)) throw new Error(`${found.code}: ${found.message}`);
  expect(found.faces).toHaveLength(1);
  return found.faces[0]!;
};

describeNative('outlines of a drilled plate from the native kernel', () => {
  let kernel: IsolatedKernel & GeometryKernel;
  let doc: CadDocument = createEmptyDocument();
  let plate = '';
  const exact = 40 * 20 - Math.PI * 25;

  beforeAll(() => {
    kernel = createNativeTestKernel();
    setGeometryKernel(kernel);
    const step = (name: string, params: Record<string, unknown>): string[] => {
      const done = execute(doc, name, params);
      expect(done.rejected, done.summary).not.toBe(true);
      doc = done.document;
      return done.affected;
    };
    const [box = ''] = step('add_box', { size: [40, 20, 2], position: [-20, -10, 0], anchor: 'min' });
    const [hole = ''] = step('add_cylinder', { radius: 5, height: 10, position: [0, 0, 0] });
    step('boolean', { op: 'subtract', a: box, b: hole });
    plate = Object.values(doc.entities).find((entity) => entity.kind !== 'cylinder')?.id ?? '';
  }, 120_000);

  afterAll(() => {
    setGeometryKernel(null);
    kernel.dispose();
  });

  it('plane stress takes the z = 0 face with its hole', () => {
    const face = faceOf(planeStressDomain(doc, plate, [[15, 0, 0]], 2, kernel));
    expect(face.holes).toHaveLength(1);
    expect(face.normal).toEqual([0, 0, 1]);
    expect(Math.abs(netArea(face) / exact - 1)).toBeLessThan(0.005);
  });

  it('a curved face is refused as not planar', () => {
    expect(planeStressDomain(doc, plate, [[5, 0, 1]], 2, kernel)).toMatchObject({ code: 'FEA_PLANE_STRESS_NOT_XY' });
  });

  it('the two skins pair into one mid face at z = 1 with the hole', () => {
    const entity = doc.entities[plate];
    if (entity === undefined || !is3D(entity)) throw new Error('no plate');
    const shape = kernel.evaluate(recipeOf(entity));
    if (shape === null) throw new Error('no shape');
    const face = faceOf(pairedMidsurface(kernel, shape, plate, { maxThickness: 3, angularTolDeg: 1 }));
    expect(face.thickness).toBeCloseTo(2, 9);
    expect(face.holes).toHaveLength(1);
    for (const point of [...face.outer, ...face.holes.flat()]) expect(point[2]).toBeCloseTo(1, 9);
    expect(Math.abs(netArea(face) / exact - 1)).toBeLessThan(0.03);
  });
});
