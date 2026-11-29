/** RV-M8 keyframes: add / remove / clear / list commands, every refusal code, purity, persistence round trip and load refusals. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { MAX_KEYFRAME_TRACKS, MAX_KEYS_PER_TRACK, type KeyframeTrack } from '@core/model/keyframes';
import { apply, data, expectRefusal, ok } from '../../helpers/commandAssertions';
import { expectPure } from '../../helpers/expectNoOp';

interface Scene {
  doc: CadDocument;
  box: string;
  light: string;
  spot: string;
  camera: string;
  instance: string;
}

function scene(): Scene {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [10, 10, 10], position: [0, 0, 0] });
  doc = apply(doc, 'add_box', { size: [5, 5, 5], position: [20, 0, 0] });
  const [box, seed] = doc.order as [string, string];
  const sun = ok(doc, 'add_light', { lightType: 'sun', position: [0, 0, 20], target: [0, 0, 0] });
  doc = sun.document;
  const spot = ok(doc, 'add_light', { lightType: 'spot', position: [5, 0, 20], target: [0, 0, 0], coneAngle: 0.8 });
  doc = spot.document;
  const camera = ok(doc, 'add_camera', { position: [30, 0, 10], target: [0, 0, 0] });
  doc = camera.document;
  doc = apply(doc, 'create_component', { name: 'C', entityIds: [seed], componentId: 'comp' });
  const instance = ok(doc, 'insert_instance', { componentId: 'comp', position: [50, 0, 0] });
  return {
    doc: instance.document,
    box,
    light: sun.affected[0] as string,
    spot: spot.affected[0] as string,
    camera: camera.affected[0] as string,
    instance: instance.affected[0] as string,
  };
}

const tracksOf = (doc: CadDocument): KeyframeTrack[] => Object.values(doc.keyframes ?? {});

describe('add_keyframe', () => {
  it('creates a track with a step-scoped id and keeps keys ascending', () => {
    const s = scene();
    let doc = apply(s.doc, 'add_keyframe', { targetId: s.box, property: 'position', t: 2, value: [10, 0, 0] });
    const first = ok(s.doc, 'add_keyframe', { targetId: s.box, property: 'position', t: 2, value: [10, 0, 0] });
    expect(first.affected).toEqual([s.box]);
    expect((first.data as { trackId: string }).trackId).toMatch(/^trk-/);
    doc = apply(doc, 'add_keyframe', { targetId: s.box, property: 'position', t: 0, value: [0, 0, 0], interpolation: 'ease' });
    const [track] = tracksOf(doc);
    expect(tracksOf(doc)).toHaveLength(1);
    expect(track?.keys.map((key) => key.t)).toEqual([0, 2]);
    expect(track?.keys[0]).toMatchObject({ interpolation: 'ease', value: [0, 0, 0] });
    expect(track?.keys[1]?.interpolation).toBe('linear');
  });

  it('replaces the key at the same time and keys the current value when value is omitted', () => {
    const s = scene();
    let doc = apply(s.doc, 'add_keyframe', { targetId: s.light, property: 'intensity', t: 1 });
    expect(tracksOf(doc)[0]?.keys[0]?.value).toBe(3);
    const replaced = ok(doc, 'add_keyframe', { targetId: s.light, property: 'intensity', t: 1, value: 9 });
    doc = replaced.document;
    expect((replaced.data as { replaced: boolean }).replaced).toBe(true);
    expect(tracksOf(doc)[0]?.keys).toHaveLength(1);
    expect(tracksOf(doc)[0]?.keys[0]?.value).toBe(9);
    doc = apply(doc, 'add_keyframe', { targetId: s.instance, property: 'scale', t: 0 });
    expect(tracksOf(doc).find((track) => track.property === 'scale')?.keys[0]?.value).toEqual([1, 1, 1]);
  });

  it('keys the current value of every property when value is omitted', () => {
    const s = scene();
    const fStopCamera = apply(s.doc, 'edit_camera', { id: s.camera, fStop: 4 });
    let doc = fStopCamera;
    const current: [string, string][] = [
      [s.box, 'position'],
      [s.box, 'rotation'],
      [s.box, 'color'],
      [s.light, 'lightColor'],
      [s.spot, 'coneAngle'],
      [s.camera, 'focalLength'],
      [s.camera, 'focusDistance'],
      [s.camera, 'fStop'],
    ];
    for (const [targetId, property] of current) doc = apply(doc, 'add_keyframe', { targetId, property, t: 0 });
    const value = (property: string): unknown => tracksOf(doc).find((track) => track.property === property)?.keys[0]?.value;
    expect(value('coneAngle')).toBe(0.8);
    expect(value('fStop')).toBe(4);
    expect(value('focalLength')).toBe(50);
    expect(value('position')).toEqual([0, 0, 0]);
    expect(value('lightColor')).toBe('#ffffff');
  });

  it('takes every property on its own target kind', () => {
    const s = scene();
    let doc = s.doc;
    const keyed: [string, string, unknown][] = [
      [s.box, 'rotation', [0, 0, 12.566]],
      [s.box, 'color', '#FF0000'],
      [s.instance, 'scale', [2, 2, 2]],
      [s.light, 'lightColor', '#00ff00'],
      [s.spot, 'coneAngle', 0.4],
      [s.camera, 'focalLength', 85],
      [s.camera, 'focusDistance', 12],
      [s.camera, 'fStop', 2.8],
    ];
    for (const [targetId, property, value] of keyed) doc = apply(doc, 'add_keyframe', { targetId, property, t: 1, value });
    expect(tracksOf(doc)).toHaveLength(keyed.length);
    expect(tracksOf(doc).find((track) => track.property === 'color')?.keys[0]?.value).toBe('#ff0000');
  });

  it('keys a group offset (zero by default) and affects no entity', () => {
    const s = scene();
    const grouped = apply(s.doc, 'group_entities', { ids: [s.box, s.instance] });
    const groupId = Object.keys(grouped.groups)[0] as string;
    const result = ok(grouped, 'add_keyframe', { targetId: groupId, property: 'position', t: 0 });
    expect(result.affected).toEqual([]);
    expect(tracksOf(result.document)[0]?.keys[0]?.value).toEqual([0, 0, 0]);
  });

  it('is pure', () => {
    const s = scene();
    expectPure(s.doc, () => execute(s.doc, 'add_keyframe', { targetId: s.box, property: 'position', t: 1, value: [1, 2, 3] }));
  });

  it('refuses with a stable code and leaves the document unchanged', () => {
    const s = scene();
    const grouped = apply(s.doc, 'group_entities', { ids: [s.box, s.instance] });
    const groupId = Object.keys(grouped.groups)[0] as string;
    const base = { t: 1, value: [1, 2, 3] };
    expectRefusal(s.doc, 'add_keyframe', { ...base, targetId: 'nope', property: 'position' }, 'KEY_TARGET_UNKNOWN', 'targetId');
    expectRefusal(s.doc, 'add_keyframe', { ...base, targetId: s.box, property: 'intensity', value: 1 }, 'KEY_PROPERTY_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { ...base, targetId: s.box, property: 'scale' }, 'KEY_PROPERTY_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { targetId: s.light, property: 'coneAngle', t: 0, value: 0.5 }, 'KEY_PROPERTY_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { targetId: s.box, property: 'focalLength', t: 0, value: 50 }, 'KEY_PROPERTY_INVALID');
    expectRefusal(grouped, 'add_keyframe', { targetId: groupId, property: 'color', t: 0, value: '#ffffff' }, 'KEY_PROPERTY_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { ...base, targetId: s.box, property: 'position', t: -1 }, 'KEY_VALUE_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { ...base, targetId: s.box, property: 'position', value: [1, 2] }, 'KEY_VALUE_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { ...base, targetId: s.box, property: 'position', value: 5 }, 'KEY_VALUE_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { targetId: s.box, property: 'color', t: 0, value: 'red' }, 'KEY_VALUE_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { targetId: s.light, property: 'intensity', t: 0, value: -1 }, 'KEY_VALUE_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { targetId: s.spot, property: 'coneAngle', t: 0, value: 3 }, 'KEY_VALUE_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { targetId: s.instance, property: 'scale', t: 0, value: [0, 1, 1] }, 'KEY_VALUE_INVALID');
    expectRefusal(s.doc, 'add_keyframe', { targetId: s.camera, property: 'fStop', t: 0 }, 'KEY_VALUE_INVALID');
  });

  it('refuses beyond the key and track limits', () => {
    const s = scene();
    const keys = Array.from({ length: MAX_KEYS_PER_TRACK }, (_, i) => ({
      t: i,
      value: [i, 0, 0] as const,
      interpolation: 'linear' as const,
    }));
    const full = { ...s.doc, keyframes: { 'trk-1.1': { id: 'trk-1.1', targetId: s.box, property: 'position' as const, keys } } };
    expectRefusal(full, 'add_keyframe', { targetId: s.box, property: 'position', t: 5000, value: [0, 0, 0] }, 'KEY_LIMIT');
    expect(
      apply(full, 'add_keyframe', { targetId: s.box, property: 'position', t: 3, value: [9, 9, 9] }).keyframes?.['trk-1.1']?.keys[3]?.value,
    ).toEqual([9, 9, 9]);
    const many = Object.fromEntries(
      Array.from({ length: MAX_KEYFRAME_TRACKS }, (_, i) => [
        `t${i}`,
        { id: `t${i}`, targetId: `x${i}`, property: 'position', keys: [keys[0]] },
      ]),
    );
    expectRefusal(
      { ...s.doc, keyframes: many as unknown as Record<string, KeyframeTrack> },
      'add_keyframe',
      { targetId: s.box, property: 'position', t: 0, value: [0, 0, 0] },
      'KEY_LIMIT',
    );
  });
});

describe('remove_keyframe / clear_keyframes / list_keyframes', () => {
  const keyed = (): Scene & { keyed: CadDocument } => {
    const s = scene();
    let doc = apply(s.doc, 'add_keyframe', { targetId: s.box, property: 'position', t: 0, value: [0, 0, 0] });
    doc = apply(doc, 'add_keyframe', { targetId: s.box, property: 'position', t: 3, value: [9, 0, 0] });
    doc = apply(doc, 'add_keyframe', { targetId: s.light, property: 'intensity', t: 1, value: 5 });
    return { ...s, keyed: doc };
  };

  it('removes one key, then the track when its last key goes, and drops the field when empty', () => {
    const s = keyed();
    const one = apply(s.keyed, 'remove_keyframe', { targetId: s.box, property: 'position', t: 3 });
    expect(tracksOf(one).find((track) => track.property === 'position')?.keys).toHaveLength(1);
    const two = apply(one, 'remove_keyframe', { targetId: s.box, property: 'position', t: 0 });
    expect(tracksOf(two).map((track) => track.property)).toEqual(['intensity']);
    const none = apply(two, 'remove_keyframe', { targetId: s.light, property: 'intensity', t: 1 });
    expect('keyframes' in none).toBe(false);
    expectPure(s.keyed, () => execute(s.keyed, 'remove_keyframe', { targetId: s.box, property: 'position', t: 3 }));
  });

  it('refuses a missing track or key', () => {
    const s = keyed();
    expectRefusal(s.keyed, 'remove_keyframe', { targetId: s.box, property: 'rotation', t: 0 }, 'KEY_TARGET_UNKNOWN');
    expectRefusal(s.keyed, 'remove_keyframe', { targetId: s.box, property: 'position', t: 1 }, 'KEY_VALUE_INVALID');
  });

  it('clears by target, by property or everything; refuses when nothing matches', () => {
    const s = keyed();
    expect(tracksOf(apply(s.keyed, 'clear_keyframes', { targetId: s.box })).map((track) => track.property)).toEqual(['intensity']);
    expect(tracksOf(apply(s.keyed, 'clear_keyframes', { property: 'intensity' })).map((track) => track.property)).toEqual(['position']);
    const all = ok(s.keyed, 'clear_keyframes', {});
    expect('keyframes' in all.document).toBe(false);
    expect((all.data as { removed: string[] }).removed).toHaveLength(2);
    expectRefusal(s.doc, 'clear_keyframes', {}, 'KEY_TARGET_UNKNOWN');
    expectRefusal(s.keyed, 'clear_keyframes', { targetId: s.box, property: 'color' }, 'KEY_TARGET_UNKNOWN');
    expectPure(s.keyed, () => execute(s.keyed, 'clear_keyframes', {}));
  });

  it('lists tracks, the duration and dangling tracks after a delete', () => {
    const s = keyed();
    const listed = data<{ tracks: { targetId: string; dangling: boolean; targetKind: string }[]; durationS: number }>(
      s.keyed,
      'list_keyframes',
      {},
    );
    expect(listed.durationS).toBe(3);
    expect(listed.tracks.map((track) => track.dangling)).toEqual([false, false]);
    expect(listed.tracks[0]?.targetKind).toBe('box');
    const deleted = apply(s.keyed, 'delete_entities', { ids: [s.box] });
    const after = ok(deleted, 'list_keyframes', {});
    expect(after.summary).toContain('1 dangling');
    expect((after.data as { tracks: { dangling: boolean }[] }).tracks.map((track) => track.dangling)).toEqual([true, false]);
    expect((ok(s.keyed, 'list_keyframes', { targetId: s.light }).data as { tracks: unknown[] }).tracks).toHaveLength(1);
    expect(ok(s.doc, 'list_keyframes', {}).summary).toContain('0 track(s)');
    expect(ok(s.keyed, 'list_keyframes', {}).document).toBe(s.keyed);
  });
});

describe('persistence', () => {
  it('round-trips keyframes and re-serializes equal', () => {
    const s = scene();
    let doc = apply(s.doc, 'add_keyframe', { targetId: s.box, property: 'rotation', t: 0, value: [0, 0, 0], interpolation: 'ease' });
    doc = apply(doc, 'add_keyframe', { targetId: s.box, property: 'rotation', t: 4, value: [0, 0, 12.566] });
    doc = apply(doc, 'add_keyframe', { targetId: s.box, property: 'color', t: 1, value: '#aa5500' });
    const text = serializeDocument(doc);
    const loaded = deserializeDocument(text);
    expect(loaded.keyframes).toEqual(doc.keyframes);
    expect(serializeDocument(loaded)).toBe(text);
  });

  it('refuses malformed tracks on load', () => {
    const s = scene();
    const doc = apply(s.doc, 'add_keyframe', { targetId: s.box, property: 'position', t: 0, value: [0, 0, 0] });
    const envelope = JSON.parse(serializeDocument(doc)) as { document: { keyframes: Record<string, Record<string, unknown>> } };
    const raw = envelope.document;
    const id = Object.keys(raw.keyframes)[0] as string;
    const track = raw.keyframes[id] as { keys: Record<string, unknown>[] };
    const key = (over: Record<string, unknown>): Record<string, unknown> => ({ t: 1, value: [1, 1, 1], interpolation: 'linear', ...over });
    const mutate = (change: (copy: typeof raw) => void): string => {
      const copy = JSON.parse(JSON.stringify(envelope)) as typeof envelope;
      change(copy.document);
      return JSON.stringify(copy);
    };
    const bad: [string, string][] = [
      ['keyframes must be an object', mutate((c) => ((c as Record<string, unknown>)['keyframes'] = [1]))],
      ['id must match', mutate((c) => ((c.keyframes['bad id'] = { ...track, id: 'bad id' }), undefined))],
      ['whose id is', mutate((c) => ((c.keyframes[id] as Record<string, unknown>)['id'] = 'other'))],
      ['targetId', mutate((c) => ((c.keyframes[id] as Record<string, unknown>)['targetId'] = ''))],
      ['property must be one of', mutate((c) => ((c.keyframes[id] as Record<string, unknown>)['property'] = 'opacity'))],
      ['keys must be a list', mutate((c) => ((c.keyframes[id] as Record<string, unknown>)['keys'] = []))],
      ['must be an object', mutate((c) => ((c.keyframes[id] as { keys: unknown[] }).keys = [5]))],
      ['seconds >= 0', mutate((c) => ((c.keyframes[id] as { keys: unknown[] }).keys = [key({ t: -1 })]))],
      ['strictly ascending', mutate((c) => ((c.keyframes[id] as { keys: unknown[] }).keys = [key({ t: 2 }), key({ t: 2 })]))],
      ['interpolation must be one of', mutate((c) => ((c.keyframes[id] as { keys: unknown[] }).keys = [key({ interpolation: 'cubic' })]))],
      ['value:', mutate((c) => ((c.keyframes[id] as { keys: unknown[] }).keys = [key({ value: [1, 'x', 3] })]))],
      ['duplicates the track', mutate((c) => ((c.keyframes['trk-9.9'] = { ...track, id: 'trk-9.9' }), undefined))],
    ];
    for (const [message, text] of bad) expect(() => deserializeDocument(text), message).toThrow(message);
    expect(MAX_KEYS_PER_TRACK).toBeGreaterThan(1);
  });

  it('accepts a track whose target was deleted (dangling)', () => {
    const s = scene();
    let doc = apply(s.doc, 'add_keyframe', { targetId: s.box, property: 'position', t: 0, value: [0, 0, 0] });
    doc = apply(doc, 'delete_entities', { ids: [s.box] });
    expect(deserializeDocument(serializeDocument(doc)).keyframes).toEqual(doc.keyframes);
  });
});
