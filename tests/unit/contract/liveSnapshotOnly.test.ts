import { describe, it, expect } from 'vitest';
import { createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { kernelProvenance } from '@core/commands/provenance';
import { type LiveCommandEvent, applyLiveCommand, documentHash } from '@protocol/liveSync';
import { isSnapshotOnlyCommand } from '@protocol/liveSnapshotOnly';
import { MESH_INLINE_TRIANGLE_CAP } from '@core/geometry/mesh/assets';

const empty = createEmptyDocument();

/** A document holding one mesh entity backed by the host's mesh asset store (above the inline cap, so only its display LOD is in the document). */
function assetBackedDocument(): { readonly document: ReturnType<typeof createEmptyDocument>; readonly meshId: string } {
  const key = 'b'.repeat(64);
  const bounds = { min: [0, 0, 0] as [number, number, number], max: [1, 1, 0] as [number, number, number] };
  const mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] };
  const stored = { key, triangles: MESH_INLINE_TRIANGLE_CAP + 1, vertices: 3, bounds };
  const hostContext = {
    ...defaultContext(),
    meshAssets: { manifest: () => stored, readMesh: () => mesh, writeMesh: () => stored, readFile: () => null },
  };
  const attached = execute(empty, 'attach_mesh_asset', { assetKey: key }, hostContext);
  const meshId = attached.affected[0];
  if (meshId === undefined) throw new Error('attach_mesh_asset made no entity');
  return { document: attached.document, meshId };
}

describe('applyLiveCommand with a snapshotOnly event', () => {
  const after = execute(empty, 'add_box', { size: [1, 1, 1] }).document;
  const event: LiveCommandEvent = { epoch: 'e', seq: 1, name: 'add_box', params: { size: [1, 1, 1] }, stateHash: documentHash(after) };

  it('does not re-run the command, even when the re-run would match: the client fetches the snapshot', () => {
    expect(applyLiveCommand(empty, 0, event).ok).toBe(true);
    expect(applyLiveCommand(empty, 0, { ...event, snapshotOnly: true })).toEqual({ ok: false, reason: 'snapshot-only' });
  });
  it('still reports a gap first', () => {
    expect(applyLiveCommand(empty, 0, { ...event, seq: 3, snapshotOnly: true })).toEqual({ ok: false, reason: 'gap' });
  });
});

describe('isSnapshotOnlyCommand (set by the server on the live command event)', () => {
  it('re-runs a plain command everywhere', () => {
    expect(isSnapshotOnlyCommand(empty, 'add_box', { size: [1, 1, 1] }, 'occt-native')).toBe(false);
    expect(isSnapshotOnlyCommand(empty, 'no_such_command', {}, 'occt-native')).toBe(false);
  });
  it('flags requiresKernel and kernelOptional commands unless the host kernel is the renderer Manifold', () => {
    expect(isSnapshotOnlyCommand(empty, 'fillet_edge', {}, 'occt-native')).toBe(true);
    expect(isSnapshotOnlyCommand(empty, 'extrude_profile', {}, 'occt-native')).toBe(true);
    expect(isSnapshotOnlyCommand(empty, 'extrude_profile', {}, 'none')).toBe(true);
    expect(isSnapshotOnlyCommand(empty, 'fillet_edge', {}, 'manifold')).toBe(false);
    expect(isSnapshotOnlyCommand(empty, 'extrude_profile', {}, 'manifold')).toBe(false);
  });
  it('defaults to the kernel installed in this process', () => {
    const native = kernelProvenance(defaultContext()).kernel !== 'manifold';
    expect(isSnapshotOnlyCommand(empty, 'fillet_edge', {})).toBe(native);
  });
  it('flags a plan when one of its steps, at any loop depth, needs a host port', () => {
    const plain = { actions: [{ command: 'add_box', params: { size: [1, 1, 1] } }] };
    expect(isSnapshotOnlyCommand(empty, 'build_project', plain, 'occt-native')).toBe(false);
    const nested = { actions: [...plain.actions, { repeat: { count: 2 }, actions: [{ command: 'boolean', params: { op: 'union' } }] }] };
    expect(isSnapshotOnlyCommand(empty, 'build_project', nested, 'occt-native')).toBe(true);
    expect(isSnapshotOnlyCommand(empty, 'build_project', nested, 'manifold')).toBe(false);
  });
  it('flags a plan too large to read rather than read it all', () => {
    const huge = { actions: Array.from({ length: 200_001 }, () => ({ command: 'add_box', params: {} })) };
    expect(isSnapshotOnlyCommand(empty, 'build_project', huge, 'manifold')).toBe(true);
  });
  it('flags a mesh-triangle reader only when its params reach an asset-backed mesh', () => {
    const { document, meshId } = assetBackedDocument();
    const boxed = execute(document, 'add_box', { size: [1, 1, 1] });
    const boxId = boxed.affected[0] ?? '';
    expect(isSnapshotOnlyCommand(empty, 'scale_entity', { id: 'x', factor: 2 }, 'manifold')).toBe(false);
    expect(isSnapshotOnlyCommand(boxed.document, 'scale_entity', { id: boxId, factor: 2 }, 'manifold')).toBe(false);
    expect(isSnapshotOnlyCommand(boxed.document, 'scale_entity', { id: meshId, factor: 2 }, 'manifold')).toBe(true);
  });
  it('a broadcast from a native-kernel host is skipped by the client without running the command', () => {
    const flagged = isSnapshotOnlyCommand(empty, 'fillet_edge', {}, 'occt-native');
    const event: LiveCommandEvent = {
      epoch: 'e',
      seq: 1,
      name: 'fillet_edge',
      params: {},
      stateHash: 'h',
      ...(flagged ? { snapshotOnly: true } : {}),
    };
    expect(applyLiveCommand(empty, 0, event)).toEqual({ ok: false, reason: 'snapshot-only' });
  });
});
