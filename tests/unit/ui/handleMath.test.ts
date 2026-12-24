// Pure maths of the 3D handles: constant screen size, gizmo layout and picking, drags, the view cube.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { worldPerPixel } from '@ui/viewport/3d/arrows/screenScale';
import { arcPoint, facingOf, handleShapes, LAYOUT, sameHandle } from '@ui/viewport/3d/arrows/gizmoLayout';
import {
  distanceToSegment,
  insidePolygon,
  NO_DELTA,
  pickHandle,
  type ProjectedHandle,
  readoutText,
  ROTATE_STEP,
  scaleFactor,
  signedAngle,
  unwrapAngle,
} from '@ui/viewport/3d/arrows/gizmoMath';
import { startDrag, type DragContext } from '@ui/viewport/3d/arrows/dragSession';
import { toScreen } from '@ui/viewport/3d/arrows/projection';
import { CUBE_FACES, cubeMatrix, orbitOf, turnAt, zoneDirection } from '@ui/viewport/3d/viewCube/viewCubeMath';

describe('worldPerPixel', () => {
  it('grows with depth under perspective, so a handle keeps its screen size', () => {
    const camera = { fov: 90, orthoHeight: 0, zoom: 1 };
    expect(worldPerPixel(camera, 10, 1000)).toBeCloseTo(0.02);
    expect(worldPerPixel(camera, 20, 1000)).toBeCloseTo(0.04);
    expect(worldPerPixel(camera, -10, 1000)).toBeCloseTo(0.02);
  });
  it('depends on the zoom only under an orthographic camera; an empty viewport gives 0', () => {
    expect(worldPerPixel({ fov: null, orthoHeight: 100, zoom: 2 }, 5, 500)).toBeCloseTo(0.1);
    expect(worldPerPixel({ fov: 45, orthoHeight: 0, zoom: 1 }, 5, 0)).toBe(0);
  });
});

describe('gizmo layout', () => {
  const facing = facingOf([-0.6, 0.6, -0.5]);
  it('puts the rotate arcs in the quadrant facing the camera', () => {
    expect(facing.signs).toEqual([1, -1, 1]);
    const point = arcPoint(2, Math.PI / 4, facing, 10);
    expect(point[0]).toBeGreaterThan(0);
    expect(point[1]).toBeLessThan(0);
    expect(point[2]).toBe(0);
  });
  it('drops the arrow seen end-on and the planes seen edge-on', () => {
    const top = handleShapes('translate', facingOf([0, 0, -1]));
    expect(top.filter((s) => s.id.kind === 'axis').map((s) => s.id.axis)).toEqual([0, 1]);
    expect(top.filter((s) => s.id.kind === 'plane').map((s) => s.id.axis)).toEqual([2]);
  });
  it('offers three arcs to rotate, centre and three stalks to scale', () => {
    expect(handleShapes('rotate', facing)).toHaveLength(3);
    expect(handleShapes('scale', facing).map((s) => s.id.kind)).toEqual(['center', 'scale', 'scale', 'scale']);
    expect(sameHandle({ kind: 'axis', axis: 1 }, { kind: 'axis', axis: 1 })).toBe(true);
    expect(sameHandle({ kind: 'axis', axis: 1 }, null)).toBe(false);
  });
});

describe('handle picking', () => {
  const handles: ProjectedHandle[] = [
    { id: { kind: 'center', axis: 0 }, type: 'disc', points: [[0, 0]] },
    {
      id: { kind: 'plane', axis: 2 },
      type: 'area',
      points: [
        [20, 20],
        [40, 20],
        [40, 40],
        [20, 40],
      ],
    },
    {
      id: { kind: 'axis', axis: 0 },
      type: 'line',
      points: [
        [18, 0],
        [94, 0],
      ],
    },
    {
      id: { kind: 'axis', axis: 1 },
      type: 'line',
      points: [
        [0, 18],
        [0, 94],
      ],
    },
  ];
  it('takes the centre first, then the nearest line within reach, then a plane', () => {
    expect(pickHandle(handles, [3, 3])).toEqual({ kind: 'center', axis: 0 });
    expect(pickHandle(handles, [60, 8])).toEqual({ kind: 'axis', axis: 0 });
    expect(pickHandle(handles, [30, 30])).toEqual({ kind: 'plane', axis: 2 });
    expect(pickHandle(handles, [70, 70])).toBeNull();
  });
  it('measures to the segment ends and inside polygons', () => {
    expect(distanceToSegment([13, 4], [0, 0], [10, 0])).toBeCloseTo(5);
    expect(distanceToSegment([3, 4], [0, 0], [0, 0])).toBeCloseTo(5);
    expect(
      insidePolygon(
        [2, 5],
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
      ),
    ).toBe(false);
    expect(
      insidePolygon(
        [8, 2],
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
      ),
    ).toBe(true);
  });
});

describe('angle sweep and scale', () => {
  it('measures a signed angle about the axis and keeps counting past half a turn', () => {
    expect(signedAngle([1, 0, 0], [0, 1, 0], [0, 0, 1])).toBeCloseTo(Math.PI / 2);
    expect(signedAngle([1, 0, 0], [0, 1, 0], [0, 0, -1])).toBeCloseTo(-Math.PI / 2);
    expect(unwrapAngle(3, -3)).toBeCloseTo(2 * Math.PI - 3);
    expect(unwrapAngle(-3, 3)).toBeCloseTo(3 - 2 * Math.PI);
  });
  it('turns pointer travel into a factor, stepped with Shift and never zero', () => {
    expect(scaleFactor(50, 100, false)).toBeCloseTo(1.5);
    expect(scaleFactor(53, 100, true)).toBeCloseTo(1.5);
    expect(scaleFactor(-500, 100, false)).toBeGreaterThan(0);
  });
  it('reads out distances, degrees and factors', () => {
    expect(readoutText({ kind: 'axis', axis: 0 }, { ...NO_DELTA, translate: [2.5, 0, 0] }, 'mm')).toBe('X +2.5 mm');
    expect(readoutText({ kind: 'plane', axis: 2 }, { ...NO_DELTA, translate: [1, -2, 0] }, 'm')).toBe('X +1  Y -2 m');
    expect(readoutText({ kind: 'arc', axis: 1 }, { ...NO_DELTA, angle: -ROTATE_STEP }, 'mm')).toBe('-15°');
    expect(readoutText({ kind: 'center', axis: 0 }, { ...NO_DELTA, scale: [1.25, 1.25, 1.25] }, 'mm')).toBe('×1.25');
  });
});

describe('gizmo drags through a camera', () => {
  // Looking straight down -Z from 10 units up: screen right = +X, screen up = +Y.
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
  camera.position.set(0, 0, 10);
  camera.updateMatrixWorld();
  const size = { width: 1000, height: 1000 };
  const context: DragContext = { camera, size, center: [0, 0, 0], pixel: 0.02 };
  const at = (x: number, y: number): [number, number] => {
    const [px, py] = toScreen(new THREE.Vector3(x, y, 0), camera, size);
    return [px, py];
  };

  it('moves along the grabbed axis only, and a tenth as far with Shift', () => {
    const drag = startDrag({ kind: 'axis', axis: 0 }, ...at(1, 0), 'translate', context)!;
    expect(drag.move(...at(4, 0), false).translate).toEqual([expect.closeTo(3), 0, 0]);
    expect(drag.move(...at(4, 0), true).translate[0]).toBeCloseTo(0.3);
  });
  it('moves freely in a plane', () => {
    const drag = startDrag({ kind: 'center', axis: 0 }, ...at(0, 0), 'translate', context)!;
    const { translate } = drag.move(...at(2, -3), false);
    expect(translate).toEqual([expect.closeTo(2), expect.closeTo(-3), expect.closeTo(0)]);
  });
  it('sweeps the angle about the ring axis, snapping to 15 degrees with Shift', () => {
    const drag = startDrag({ kind: 'arc', axis: 2 }, ...at(2, 0), 'rotate', context)!;
    expect(drag.move(...at(0, 2), false).angle).toBeCloseTo(Math.PI / 2);
    expect(drag.move(...at(2, 0.55), true).angle).toBeCloseTo(ROTATE_STEP);
  });
  it('follows the screen tangent of a ring seen edge-on', () => {
    const drag = startDrag({ kind: 'arc', axis: 0 }, ...at(0, 1), 'rotate', context)!;
    expect(Math.abs(drag.move(...at(0, 1.5), false).angle)).toBeGreaterThan(0);
  });
  it('scales the dragged axis, or all three from the centre', () => {
    const end = LAYOUT.scaleTo * context.pixel;
    const stalk = startDrag({ kind: 'scale', axis: 0 }, ...at(end, 0), 'scale', context)!;
    const { scale } = stalk.move(...at(end * 2, 0), false);
    expect(scale[0]).toBeCloseTo(2);
    expect(scale.slice(1)).toEqual([1, 1]);
    const all = startDrag({ kind: 'center', axis: 0 }, 500, 500, 'scale', context)!;
    expect(all.move(560, 440, false).scale).toEqual([2, 2, 2]);
  });
});

describe('view cube', () => {
  const face = (name: string): (typeof CUBE_FACES)[number] => CUBE_FACES.find((f) => f.name === name)!;

  it('looks from a face, an edge or a corner', () => {
    expect(zoneDirection(face('Front'), 0, 0)).toEqual([0, -1, 0]);
    const corner = zoneDirection(face('Front'), 1, -1);
    expect(corner.map((c) => Math.sign(c))).toEqual([1, -1, 1]);
  });
  it('maps views to spherical angles, with +Y at the top of the plan view', () => {
    expect(orbitOf([0, -1, 0]).azimuth).toBeCloseTo(Math.PI);
    expect(orbitOf([1, 0, 0]).polar).toBeCloseTo(Math.PI / 2);
    expect(orbitOf([0, 0, 1])).toEqual({ azimuth: Math.PI, polar: 0.001 });
    expect(orbitOf([0, 0, -1]).polar).toBeGreaterThan(3);
  });
  it('turns the short way round', () => {
    const half = turnAt({ azimuth: 3, polar: 1 }, { azimuth: -3, polar: 2 }, 0.5);
    expect(half.azimuth).toBeCloseTo(Math.PI);
    expect(half.polar).toBeCloseTo(1.5);
  });
  it('draws the cube as the camera sees it (CSS y points down)', () => {
    expect(cubeMatrix([1, 0, 0], [0, 0, 1], [0, -1, 0])).toBe('matrix3d(1,0,0,0,0,0,-1,0,0,-1,0,0,0,0,0,1)');
  });
});
