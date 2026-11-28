/** RV-M8 documentAtKeyframes: interpolation modes, holds, Euler spins, colours in linear RGB, groups, dangling tracks, purity. */
import { describe, expect, it } from 'vitest';
import { documentAtKeyframes, keyframeValueAt } from '@core/geometry/keyframePose';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { Keyframe, KeyframeTrack } from '@core/model/keyframes';
import { apply } from '../../helpers/commandAssertions';
import { expectPure } from '../../helpers/expectNoOp';

const key = (t: number, value: Keyframe['value'], interpolation: Keyframe['interpolation'] = 'linear'): Keyframe => ({
  t,
  value,
  interpolation,
});
const track = (property: KeyframeTrack['property'], keys: Keyframe[], targetId = 'x'): KeyframeTrack => ({
  id: 'trk-1.1',
  targetId,
  property,
  keys,
});

describe('keyframeValueAt', () => {
  it('holds the first value before and the last after', () => {
    const t = track('intensity', [key(1, 2), key(3, 6)]);
    expect(keyframeValueAt(t, 0)).toBe(2);
    expect(keyframeValueAt(t, 1)).toBe(2);
    expect(keyframeValueAt(t, 3)).toBe(6);
    expect(keyframeValueAt(t, 99)).toBe(6);
  });

  it('interpolates by the left key: linear, ease (smoothstep), step', () => {
    expect(keyframeValueAt(track('intensity', [key(0, 0), key(2, 10)]), 0.5)).toBeCloseTo(2.5, 12);
    expect(keyframeValueAt(track('intensity', [key(0, 0, 'ease'), key(2, 10)]), 0.5)).toBeCloseTo(10 * (0.25 * 0.25 * (3 - 0.5)), 12);
    expect(keyframeValueAt(track('intensity', [key(0, 0, 'ease'), key(2, 10)]), 1)).toBeCloseTo(5, 12);
    const stepped = track('intensity', [key(0, 1, 'step'), key(2, 9, 'linear'), key(4, 1)]);
    expect(keyframeValueAt(stepped, 1.99)).toBe(1);
    expect(keyframeValueAt(stepped, 2)).toBe(9);
    expect(keyframeValueAt(stepped, 3)).toBeCloseTo(5, 12);
  });

  it('turns Euler components independently, so 720 degrees stays a double spin', () => {
    const spin = track('rotation', [key(0, [0, 0, 0]), key(4, [0, 0, 4 * Math.PI])]);
    expect(keyframeValueAt(spin, 1)).toEqual([0, 0, Math.PI]);
    expect(keyframeValueAt(spin, 3)).toEqual([0, 0, 3 * Math.PI]);
  });

  it('blends colours in linear RGB (black to white at the half is #bcbcbc, not #808080)', () => {
    const colour = track('color', [key(0, '#000000'), key(2, '#ffffff')]);
    expect(keyframeValueAt(colour, 1)).toBe('#bcbcbc');
    expect(keyframeValueAt(colour, 0)).toBe('#000000');
    expect(keyframeValueAt(track('lightColor', [key(0, '#ff0000'), key(1, '#ff0000')]), 0.5)).toBe('#ff0000');
  });
});

function world(): { doc: CadDocument; a: string; b: string; camera: string; light: string; instance: string } {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [2, 2, 2], position: [0, 0, 0] });
  doc = apply(doc, 'add_box', { size: [2, 2, 2], position: [10, 0, 0] });
  const [a, b] = doc.order as [string, string];
  doc = apply(doc, 'add_box', { size: [1, 1, 1], position: [0, 9, 0] });
  const seed = doc.order[2] as string;
  doc = apply(doc, 'create_component', { name: 'C', entityIds: [seed], componentId: 'c' });
  doc = apply(doc, 'insert_instance', { componentId: 'c' });
  doc = apply(doc, 'add_camera', {});
  doc = apply(doc, 'add_light', { lightType: 'spot', coneAngle: 0.8 });
  const idOf = (kind: string): string => Object.values(doc.entities).find((e) => e.kind === kind)?.id as string;
  return { doc, a, b, camera: idOf('camera'), light: idOf('light'), instance: idOf('instance') };
}

describe('documentAtKeyframes', () => {
  it('returns the document itself without tracks and never mutates', () => {
    const w = world();
    expect(documentAtKeyframes(w.doc, 1)).toBe(w.doc);
    const keyed = apply(w.doc, 'add_keyframe', { targetId: w.a, property: 'position', t: 2, value: [4, 0, 0] });
    expectPure(keyed, () => documentAtKeyframes(keyed, 1));
  });

  it('moves entities, lights and cameras by their tracks and leaves the rest', () => {
    const w = world();
    let doc = apply(w.doc, 'add_keyframe', { targetId: w.a, property: 'position', t: 0, value: [0, 0, 0] });
    doc = apply(doc, 'add_keyframe', { targetId: w.a, property: 'position', t: 2, value: [4, 0, 0] });
    doc = apply(doc, 'add_keyframe', { targetId: w.light, property: 'intensity', t: 0, value: 0 });
    doc = apply(doc, 'add_keyframe', { targetId: w.light, property: 'intensity', t: 2, value: 8 });
    doc = apply(doc, 'add_keyframe', { targetId: w.light, property: 'coneAngle', t: 0, value: 0.2 });
    doc = apply(doc, 'add_keyframe', { targetId: w.camera, property: 'focalLength', t: 0, value: 20 });
    doc = apply(doc, 'add_keyframe', { targetId: w.camera, property: 'focalLength', t: 2, value: 80 });
    doc = apply(doc, 'add_keyframe', { targetId: w.instance, property: 'scale', t: 0, value: [1, 1, 1] });
    doc = apply(doc, 'add_keyframe', { targetId: w.instance, property: 'scale', t: 2, value: [3, 3, 3] });
    const at = documentAtKeyframes(doc, 1);
    expect(at.entities[w.a]?.position).toEqual([2, 0, 0]);
    expect(at.entities[w.b]).toBe(doc.entities[w.b]);
    const light = at.entities[w.light];
    const camera = at.entities[w.camera];
    const instance = at.entities[w.instance];
    expect(light?.kind === 'light' && [light.intensity, light.coneAngle]).toEqual([4, 0.2]);
    expect(camera?.kind === 'camera' && camera.focalLength).toBe(50);
    expect(instance?.kind === 'instance' && instance.scale).toEqual([2, 2, 2]);
    expect(at.keyframes).toBe(doc.keyframes);
  });

  it('moves group members by an offset and turns them about their centroid', () => {
    const w = world();
    let doc = apply(w.doc, 'group_entities', { ids: [w.a, w.b] });
    const group = Object.keys(doc.groups)[0] as string;
    doc = apply(doc, 'add_keyframe', { targetId: group, property: 'position', t: 0, value: [0, 0, 0] });
    doc = apply(doc, 'add_keyframe', { targetId: group, property: 'position', t: 2, value: [0, 6, 0] });
    doc = apply(doc, 'add_keyframe', { targetId: group, property: 'rotation', t: 0, value: [0, 0, 0] });
    doc = apply(doc, 'add_keyframe', { targetId: group, property: 'rotation', t: 2, value: [0, 0, Math.PI] });
    const at = documentAtKeyframes(doc, 2);
    const [pa, pb] = [at.entities[w.a]?.position as unknown as number[], at.entities[w.b]?.position as unknown as number[]];
    expect(pa[0]).toBeCloseTo(10, 9);
    expect(pa[1]).toBeCloseTo(6, 9);
    expect(pb[0]).toBeCloseTo(0, 9);
    expect(pb[1]).toBeCloseTo(6, 9);
    expect(at.entities[w.a]?.rotation[2]).toBeCloseTo(Math.PI, 9);
    const start = documentAtKeyframes(doc, 0);
    expect(start.entities[w.a]?.position).toEqual([0, 0, 0]);
    expect(start.entities[w.a]?.rotation).toEqual([0, 0, 0]);
    const half = documentAtKeyframes(doc, 1);
    expect(half.entities[w.a]?.position[0]).toBeCloseTo(5, 9);
    expect(half.entities[w.a]?.position[1]).toBeCloseTo(-5 + 3, 9);
  });

  it('applies the group offset on top of the members own tracks', () => {
    const w = world();
    let doc = apply(w.doc, 'group_entities', { ids: [w.a, w.b] });
    const group = Object.keys(doc.groups)[0] as string;
    doc = apply(doc, 'add_keyframe', { targetId: w.a, property: 'position', t: 0, value: [0, 0, 5] });
    doc = apply(doc, 'add_keyframe', { targetId: group, property: 'position', t: 0, value: [1, 0, 0] });
    expect(documentAtKeyframes(doc, 0).entities[w.a]?.position).toEqual([1, 0, 5]);
  });

  it('ignores dangling tracks: deleted target, changed kind, deleted group', () => {
    const w = world();
    let doc = apply(w.doc, 'add_keyframe', { targetId: w.a, property: 'position', t: 0, value: [7, 7, 7] });
    doc = apply(doc, 'add_keyframe', { targetId: w.light, property: 'coneAngle', t: 0, value: 0.3 });
    const grouped = apply(doc, 'group_entities', { ids: [w.a, w.b] });
    const group = Object.keys(grouped.groups)[0] as string;
    doc = apply(grouped, 'add_keyframe', { targetId: group, property: 'position', t: 0, value: [0, 1, 0] });
    const deleted = apply(doc, 'delete_entities', { ids: [w.a] });
    expect(() => documentAtKeyframes(deleted, 0)).not.toThrow();
    expect(documentAtKeyframes(deleted, 0).entities[w.a]).toBeUndefined();
    const ungrouped = apply(doc, 'ungroup_entities', { groupId: group });
    expect(documentAtKeyframes(ungrouped, 0).entities[w.b]).toBe(ungrouped.entities[w.b]);
    const lightKind = { ...doc, entities: { ...doc.entities, [w.light]: { ...doc.entities[w.light], lightType: 'point' } } } as CadDocument;
    expect(documentAtKeyframes(lightKind, 0).entities[w.light]).toBe(lightKind.entities[w.light]);
  });
});
