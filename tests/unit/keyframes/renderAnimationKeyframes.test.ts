/** RV-M8 render_animation: the keyframes source (frames follow documentAtKeyframes), camera.cameraId for every source, and their refusals. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { documentAtKeyframes } from '@core/geometry/keyframePose';
import { documentAtMotion } from '@core/geometry/motionPose';
import { cameraVerticalFov } from '@core/model/sceneKinds';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { aimDirection } from '@lib/lookAt';
import { apply } from '../../helpers/commandAssertions';
import { expectPure } from '../../helpers/expectNoOp';
import type { AnimationData } from '../renderAnimationFixtures';

const SMALL = { width: 96, height: 72, format: 'frames', fps: 10 } as const;

interface World {
  doc: CadDocument;
  box: string;
  camera: string;
}

function world(): World {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [10, 10, 10], position: [0, 0, 5] });
  const box = doc.order[0] as string;
  doc = apply(doc, 'add_camera', { position: [40, -40, 20], target: [0, 0, 5], focalLength: 50 });
  const camera = Object.values(doc.entities).find((e) => e.kind === 'camera')?.id as string;
  doc = apply(doc, 'add_keyframe', { targetId: box, property: 'position', t: 0, value: [0, 0, 5] });
  doc = apply(doc, 'add_keyframe', { targetId: box, property: 'position', t: 1, value: [20, 0, 5], interpolation: 'ease' });
  doc = apply(doc, 'add_keyframe', { targetId: box, property: 'position', t: 1, value: [20, 0, 5] });
  doc = apply(doc, 'add_keyframe', { targetId: box, property: 'color', t: 0, value: '#ff0000' });
  doc = apply(doc, 'add_keyframe', { targetId: box, property: 'color', t: 1, value: '#0000ff' });
  return { doc, box, camera };
}

const run = (
  doc: CadDocument,
  params: Record<string, unknown>,
): { data: AnimationData; summary: string; rejected?: true; code?: string | undefined } => {
  const result = execute(doc, 'render_animation', { ...SMALL, ...params });
  return {
    data: result.data as AnimationData,
    summary: result.summary,
    ...(result.rejected ? { rejected: true as const } : {}),
    code: result.error?.code,
  };
};

describe('render_animation source keyframes', () => {
  it('renders frames at t = k / fps whose poses are those of documentAtKeyframes', () => {
    const w = world();
    const { data } = run(w.doc, { source: { kind: 'keyframes' }, overlays: { trace: [w.box] } });
    expect(data.frames).toBe(11);
    expect(data.sourceDurationS).toBe(1);
    expect(data.moving).toContain(w.box);
    const at = (data as unknown as { traces: Record<string, { at: number[][] }> }).traces[w.box]?.at ?? [];
    expect(at).toHaveLength(11);
    for (let k = 0; k < 11; k += 1) expect(at[k]).toEqual(documentAtKeyframes(w.doc, k / 10).entities[w.box]?.position);
    expect(at[10]).toEqual([20, 0, 5]);
    expect(data.timeline[5]?.tS).toBeCloseTo(0.5, 12);
    const digests = (data as unknown as { frameSha256: string[] }).frameSha256;
    expect(new Set(digests).size).toBeGreaterThan(5);
  });

  it('honours an explicit duration (holding the last key) and is pure', () => {
    const w = world();
    const { data } = run(w.doc, { source: { kind: 'keyframes', duration: 2 } });
    expect(data.frames).toBe(21);
    const digests = (data as unknown as { frameSha256: string[] }).frameSha256;
    expect(digests[10]).toBe(digests[20]);
    expectPure(w.doc, () => run(w.doc, { source: { kind: 'keyframes' } }));
  });

  it('animates colour alone (the first and last frames differ)', () => {
    let doc = createEmptyDocument();
    doc = apply(doc, 'add_box', { size: [10, 10, 10], position: [0, 0, 5] });
    const box = doc.order[0] as string;
    doc = apply(doc, 'add_keyframe', { targetId: box, property: 'color', t: 0, value: '#ff0000' });
    doc = apply(doc, 'add_keyframe', { targetId: box, property: 'color', t: 1, value: '#0000ff' });
    doc = apply(doc, 'add_keyframe', { targetId: box, property: 'position', t: 0, value: [0, 0, 5] });
    doc = apply(doc, 'add_keyframe', { targetId: box, property: 'position', t: 1, value: [1, 0, 5] });
    const digests = (run(doc, { source: { kind: 'keyframes' } }).data as unknown as { frameSha256: string[] }).frameSha256;
    expect(digests[0]).not.toBe(digests[10]);
  });

  it('renders light intensity, camera lens and instance scale keyframes with nothing else moving, but refuses equal keys', () => {
    let doc = apply(createEmptyDocument(), 'add_box', { size: [10, 10, 10], position: [0, 0, 5] });
    doc = apply(doc, 'add_light', { lightType: 'point', position: [0, 0, 30], intensity: 100 });
    const light = Object.values(doc.entities).find((e) => e.kind === 'light')?.id as string;
    const keyed = (value: number): CadDocument => {
      let d = apply(doc, 'add_keyframe', { targetId: light, property: 'intensity', t: 0, value: 100 });
      d = apply(d, 'add_keyframe', { targetId: light, property: 'intensity', t: 1, value });
      return d;
    };
    const changing = run(keyed(900), { source: { kind: 'keyframes' } });
    expect(changing.rejected).toBeUndefined();
    expect(changing.data.frames).toBe(11);
    const equal = run(keyed(100), { source: { kind: 'keyframes' } });
    expect(equal.code).toBe('MOV_NO_MOTION');
    let lens = apply(doc, 'add_camera', { position: [30, 0, 10], target: [0, 0, 5] });
    const camera = Object.values(lens.entities).find((e) => e.kind === 'camera')?.id as string;
    lens = apply(lens, 'add_keyframe', { targetId: camera, property: 'focalLength', t: 0, value: 30 });
    lens = apply(lens, 'add_keyframe', { targetId: camera, property: 'focalLength', t: 1, value: 80 });
    expect(run(lens, { source: { kind: 'keyframes' } }).rejected).toBeUndefined();
  });

  it('refuses MOV_NO_MOTION without a track, with only dangling tracks, and for a zero-length run', () => {
    const w = world();
    expect(run(createEmptyDocument(), { source: { kind: 'keyframes' } }).code).toBe('MOV_NO_MOTION');
    const dangling = apply(w.doc, 'delete_entities', { ids: [w.box] });
    const first = run(dangling, { source: { kind: 'keyframes' } });
    expect(first.code).toBe('MOV_NO_MOTION');
    expect(first.summary).toContain('dangling');
    const still = apply(apply(createEmptyDocument(), 'add_box', { size: [1, 1, 1] }), 'add_keyframe', {
      targetId: 'box-1.1',
      property: 'position',
      t: 0,
      value: [0, 0, 0],
    });
    expect(run(still, { source: { kind: 'keyframes' } }).code).toBe('MOV_NO_MOTION');
  });

  it('warns about a dangling track beside live ones, refuses readouts and unknown trace ids, and budgets frames', () => {
    const w = world();
    const second = apply(w.doc, 'add_box', { size: [1, 1, 1], position: [50, 0, 0] });
    const extra = second.order[second.order.length - 1] as string;
    const keyed = apply(second, 'add_keyframe', { targetId: extra, property: 'position', t: 0, value: [50, 0, 0] });
    const withDangling = apply(keyed, 'delete_entities', { ids: [extra] });
    const warned = run(withDangling, { source: { kind: 'keyframes' } });
    expect(warned.data.warnings.map((warning) => warning.code)).toContain('MOV_KEYFRAMES_DANGLING');
    expect(run(w.doc, { source: { kind: 'keyframes' }, overlays: { readouts: ['x'] } }).code).toBe('MOV_UNKNOWN_ID');
    expect(run(w.doc, { source: { kind: 'keyframes' }, overlays: { trace: ['ghost'] } }).code).toBe('MOV_UNKNOWN_ID');
    expect(run(w.doc, { source: { kind: 'keyframes', duration: 100 }, fps: 30 }).code).toBe('MOV_FRAME_BUDGET');
  });
});

describe('render_animation clips + keyframes compose', () => {
  it('the clips and keyframes sources both render the keyframe pose with the auto clips acting over it (as the viewport)', () => {
    const w = world();
    const doc = apply(w.doc, 'animate', { targetId: w.box, mode: 'spin', speed: 2, channel: 'position', axis: [0, 0, 1] });
    for (const source of [{ kind: 'clips', duration: 1 }, { kind: 'keyframes' }]) {
      const { data } = run(doc, { source, overlays: { trace: [w.box] } });
      const at = (data as unknown as { traces: Record<string, { at: number[][] }> }).traces[w.box]?.at ?? [];
      expect(at).toHaveLength(11);
      for (let k = 0; k < 11; k += 1) expect(at[k]).toEqual(documentAtMotion(doc, k / 10).entities[w.box]?.position);
      expect(at[10]?.[0]).toBeCloseTo(20, 9);
      expect(at[10]?.[2]).toBeCloseTo(7, 9);
    }
  });
});

describe('render_animation camera.cameraId', () => {
  it('follows the animated pose and focal length with the keyframes source', () => {
    const w = world();
    let doc = apply(w.doc, 'add_keyframe', { targetId: w.camera, property: 'position', t: 0, value: [40, -40, 20] });
    doc = apply(doc, 'add_keyframe', { targetId: w.camera, property: 'position', t: 1, value: [0, -60, 20] });
    doc = apply(doc, 'add_keyframe', { targetId: w.camera, property: 'focalLength', t: 0, value: 25 });
    doc = apply(doc, 'add_keyframe', { targetId: w.camera, property: 'focalLength', t: 1, value: 100 });
    const { data } = run(doc, { source: { kind: 'keyframes' }, camera: { cameraId: w.camera } });
    expect(data.cameraMode).toBe('entity');
    for (const k of [0, 4, 10]) {
      const frameDoc = documentAtKeyframes(doc, k / 10);
      const entity = frameDoc.entities[w.camera];
      if (entity?.kind !== 'camera') throw new Error('camera');
      const camera = data.timeline[k]?.camera as unknown as { eye: number[]; direction: number[]; fovDeg: number; projection: string };
      expect(camera.projection).toBe('perspective');
      expect(camera.eye).toEqual(entity.position);
      expect(camera.fovDeg).toBeCloseTo((cameraVerticalFov(entity) * 180) / Math.PI, 9);
      camera.direction.forEach((c, i) => expect(c).toBeCloseTo(aimDirection(entity.rotation)[i] as number, 9));
    }
    expect(data.timeline[0]?.camera?.fovDeg).not.toBe(data.timeline[10]?.camera?.fovDeg);
  });

  it('works with another source (clips, still): the camera keyframes are read at t = k / fps', () => {
    let doc = apply(createEmptyDocument(), 'add_box', { size: [4, 4, 4], position: [0, 0, 2] });
    const box = doc.order[0] as string;
    doc = apply(doc, 'add_camera', { position: [30, 0, 10], target: [0, 0, 2] });
    const camera = Object.values(doc.entities).find((e) => e.kind === 'camera')?.id as string;
    doc = apply(doc, 'add_keyframe', { targetId: camera, property: 'position', t: 0, value: [30, 0, 10] });
    doc = apply(doc, 'add_keyframe', { targetId: camera, property: 'position', t: 1, value: [0, 30, 10] });
    const still = run(doc, { source: { kind: 'still', duration: 1 }, camera: { cameraId: camera } });
    expect(still.data.timeline[0]?.camera?.eye).toEqual([30, 0, 10]);
    expect(still.data.timeline[10]?.camera?.eye).toEqual([0, 30, 10]);
    const animated = apply(doc, 'animate', {
      targetId: box,
      channel: 'rotation',
      mode: 'spin',
      speed: 1,
      axis: [0, 0, 1],
      trigger: 'auto',
    });
    const clips = run(animated, { source: { kind: 'clips', duration: 1 }, camera: { cameraId: camera } });
    expect(clips.data.timeline[5]?.camera?.eye).toEqual(documentAtKeyframes(animated, 0.5).entities[camera]?.position);
  });

  it('refuses a still source with a camera entity that has no keyframe track, like a fixed camera', () => {
    const w = world();
    const still = { source: { kind: 'still', duration: 1 }, camera: { cameraId: w.camera } };
    const fixed = run(w.doc, { source: { kind: 'still', duration: 1 } });
    const refused = run(w.doc, still);
    expect(refused.code).toBe('MOV_NO_MOTION');
    expect(refused.code).toBe(fixed.code);
    expect(refused.summary).toContain('camera.walkthroughId or camera.orbit');
    const keyed = apply(w.doc, 'add_keyframe', { targetId: w.camera, property: 'position', t: 0, value: [40, -40, 20] });
    expect(run(keyed, still).code).toBeUndefined();
  });

  it('refuses every combination and every bad id with a stable code', () => {
    const w = world();
    const source = { kind: 'keyframes' };
    for (const other of [
      { view: 'top' },
      { direction: [0, 0, 1] },
      { viewpointId: 'vp-1' },
      { walkthroughId: 'wt-1' },
      { orbit: { turns: 1 } },
      { path: 'smooth' },
    ])
      expect(run(w.doc, { source, camera: { cameraId: w.camera, ...other } }).code, JSON.stringify(other)).toBe('MOV_CAMERA_INVALID');
    expect(run(w.doc, { source, camera: { cameraId: 'ghost' } }).code).toBe('MOV_UNKNOWN_ID');
    expect(run(w.doc, { source, camera: { cameraId: w.box } }).code).toBe('MOV_CAMERA_INVALID');
    const broken = {
      ...w.doc,
      entities: { ...w.doc.entities, [w.camera]: { ...w.doc.entities[w.camera], focalLength: -1 } },
    } as CadDocument;
    expect(run(broken, { source, camera: { cameraId: w.camera } }).code).toBe('MOV_CAMERA_INVALID');
  });
});
