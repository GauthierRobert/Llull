/** Coordination M1: the slice survives save / load, a hostile slice is refused with its path, and the lock guard compares changed records by value. */
import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { objectLockGuard } from '@aec/systems/coordination/lockGuard';
import { withCoordination } from '@aec/systems/coordination/model';
import { coordinationErrors } from '@aec/systems/coordination/validate';
import { apply } from '../../../helpers/commandAssertions';
import { add } from '../../../helpers/addEntity';

const LOCKED = { state: 'approved', reason: 'GA issued', byRole: 'reviewer', step: 3 };

function lockedBox(): { doc: CadDocument; id: string } {
  const { doc, id } = add(createEmptyDocument(), 'add_box', { size: [10, 10, 10] });
  return { doc: apply(doc, 'set_object_status', { objectIds: [id], state: 'approved', role: 'reviewer', reason: 'GA issued' }), id };
}

describe('doc.systems.coordination persistence', () => {
  it('round-trips through save and load', () => {
    const { doc, id } = lockedBox();
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(loaded.systems?.coordination?.status[id]).toMatchObject({ state: 'approved', reason: 'GA issued', byRole: 'reviewer' });
  });

  it('refuses a malformed slice with its path', () => {
    expect(coordinationErrors(undefined)).toEqual([]);
    expect(coordinationErrors({ version: 1, status: { a: LOCKED } })).toEqual([]);
    expect(coordinationErrors({ version: 2, status: {} })[0]).toContain('systems.coordination');
    expect(coordinationErrors({ version: 1, status: { a: { ...LOCKED, state: 'done' } } })[0]).toContain(
      'systems.coordination.status.a.state',
    );
    expect(coordinationErrors({ version: 1, status: { a: { ...LOCKED, reason: '  ' } } })[0]).toContain('reason');
    expect(coordinationErrors({ version: 1, status: { a: { ...LOCKED, byRole: 'boss' } } })[0]).toContain('byRole');
    expect(coordinationErrors({ version: 1, status: { a: { ...LOCKED, step: 0 } } })[0]).toContain('step');
    expect(coordinationErrors({ version: 1, status: { a: { ...LOCKED, extra: 1 } } })).not.toEqual([]);
    expect(coordinationErrors({ version: 1, status: { constructor: LOCKED } })[0]).toContain('status.constructor');
    const { doc } = lockedBox();
    const raw = JSON.parse(serializeDocument(doc)) as { document: { systems: { coordination: { status: Record<string, unknown> } } } };
    raw.document.systems.coordination.status['x'] = { state: 'nope' };
    expect(() => deserializeDocument(JSON.stringify(raw))).toThrow(/systems\.coordination\.status\.x/);
  });
});

describe('object lock guard on rebuilt records', () => {
  it('lets a command that re-creates an identical record through (a replay), refuses one that changes a value', () => {
    const { doc, id } = lockedBox();
    const entity = doc.entities[id] as unknown as Record<string, unknown>;
    const rebuilt = (edit: Record<string, unknown>): CadDocument => ({
      ...doc,
      entities: { ...doc.entities, [id]: { ...structuredClone(entity), ...edit } as never },
    });
    expect(objectLockGuard.check(doc, rebuilt({}), 'some_command', { replaying: false })).toBeNull();
    expect(objectLockGuard.check(doc, rebuilt({ position: [1, 2, 3] }), 'some_command', { replaying: false })).toMatchObject({
      error: { code: 'S3P_OBJECT_LOCKED' },
    });
    expect(objectLockGuard.check(doc, rebuilt({ position: [1, 2, 3] }), 'some_command', { replaying: true })).toBeNull();
    expect(objectLockGuard.check(doc, rebuilt({ position: [1, 2, 3] }), 'load_document', { replaying: false })).toBeNull();
    expect(objectLockGuard.check(doc, rebuilt({ extraKey: 1 }), 'some_command')).not.toBeNull();
    expect(objectLockGuard.check(doc, rebuilt({ position: { x: 1 } }), 'some_command')).not.toBeNull();
    expect(objectLockGuard.check(doc, rebuilt({ size: 'x' }), 'some_command')).not.toBeNull();
  });

  it('judges nothing when no object is locked, and a status of a missing object locks nothing', () => {
    const { doc, id } = add(createEmptyDocument(), 'add_box', { size: [10, 10, 10] });
    const moved = apply(doc, 'move_entities', { ids: [id], delta: [1, 0, 0] });
    expect(objectLockGuard.check(doc, moved, 'move_entities')).toBeNull();
    const ghost = withCoordination(doc, {
      version: 1,
      status: { nothing: { state: 'approved', reason: 'r', byRole: 'reviewer', step: 1 } },
    });
    expect(objectLockGuard.check(ghost, apply(ghost, 'move_entities', { ids: [id], delta: [1, 0, 0] }), 'move_entities')).toBeNull();
  });
});
