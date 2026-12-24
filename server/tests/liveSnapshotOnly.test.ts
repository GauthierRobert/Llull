/** The live `command` event says `snapshotOnly` when the renderer cannot reproduce the backend's result (review P2-7). */

import { describe, it, expect, beforeEach } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { kernelProvenance } from '@core/commands/provenance';
import { MESH_INLINE_TRIANGLE_CAP } from '@core/geometry/mesh/assets';
import { setLiveDoc, subscribeLive, _resetLiveDoc } from '../src/live/liveDocument';
import { applyCommand } from '../src/live/commandBus';
import { makeFakeRes, parseSseFrame } from './sseTestHelpers';

/** Broadcast one command on top of `prior` and return the `command` event a subscriber receives. */
function broadcastOn(prior: CadDocument, name: string, params: unknown): Record<string, unknown> {
  _resetLiveDoc(prior);
  const res = makeFakeRes();
  const unsubscribe = subscribeLive(res as never);
  res.written.length = 0;
  setLiveDoc(execute(prior, 'add_box', { size: [1, 1, 1] }).document, { name, params });
  unsubscribe();
  const frame = parseSseFrame(res.written[0] ?? '');
  expect(frame.event).toBe('command');
  return frame.data;
}

describe('live command event: snapshotOnly', () => {
  beforeEach(() => _resetLiveDoc());

  it('is absent for a command every client re-runs (old clients and events unchanged)', () => {
    const res = makeFakeRes();
    const unsubscribe = subscribeLive(res as never);
    res.written.length = 0;
    applyCommand('add_box', { size: [1, 1, 1] });
    unsubscribe();
    expect(parseSseFrame(res.written[0] ?? '').data).not.toHaveProperty('snapshotOnly');
  });

  it('follows the kernel annotations of the command and of the steps of a plan, against the backend kernel', () => {
    const native = kernelProvenance(defaultContext()).kernel !== 'manifold';
    const expected = native ? true : undefined;
    expect(broadcastOn(createEmptyDocument(), 'fillet_edge', {})['snapshotOnly']).toBe(expected);
    const plan = { actions: [{ repeat: { count: 2 }, actions: [{ command: 'boolean', params: {} }] }] };
    expect(broadcastOn(createEmptyDocument(), 'build_project', plan)['snapshotOnly']).toBe(expected);
  });

  it('is set for a mesh-triangle reader whose params reach a mesh held in the backend asset store', () => {
    const key = 'c'.repeat(64);
    const stored = { key, triangles: MESH_INLINE_TRIANGLE_CAP + 1, vertices: 3, bounds: { min: [0, 0, 0], max: [1, 1, 0] } } as const;
    const meshAssets = {
      manifest: () => stored,
      readMesh: () => ({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }),
      writeMesh: () => stored,
      readFile: () => null,
    };
    const attached = execute(createEmptyDocument(), 'attach_mesh_asset', { assetKey: key }, { ...defaultContext(), meshAssets } as never);
    const meshId = attached.affected[0];
    expect(meshId).toBeDefined();
    expect(broadcastOn(attached.document, 'scale_entity', { id: meshId, factor: 2 })['snapshotOnly']).toBe(true);
    expect(broadcastOn(createEmptyDocument(), 'scale_entity', { id: 'box-1.1', factor: 2 })).not.toHaveProperty('snapshotOnly');
  });
});
