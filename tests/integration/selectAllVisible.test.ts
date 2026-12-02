import { describe, it, expect, beforeEach } from 'vitest';
import { useStore, useViewportStore } from '@ui/store';
import { selectAllVisible } from '@ui/actions/selectionActions';
import { localDispatch, resetOfflineStore } from '../helpers/storeTestHelpers';

/** Adds a box on a new layer and returns `{ boxId, layerId }`. */
function boxOnNewLayer(name: string, x: number): { boxId: string; layerId: string } {
  const boxId = localDispatch('add_box', { size: [1, 1, 1], position: [x, 0, 0] }).affected[0]!;
  const layerId = localDispatch('add_layer', { name }).affected[0]!;
  localDispatch('set_entity_layer', { entityId: boxId, layerId });
  return { boxId, layerId };
}

describe('selectAllVisible (Ctrl A)', () => {
  beforeEach(() => {
    resetOfflineStore();
  });

  it('skips entities on hidden and locked document layers', () => {
    const visibleId = localDispatch('add_box', { size: [1, 1, 1] }).affected[0]!;
    const hidden = boxOnNewLayer('Hidden', 5);
    localDispatch('update_layer', { id: hidden.layerId, visible: false });
    const locked = boxOnNewLayer('Locked', 10);
    localDispatch('update_layer', { id: locked.layerId, locked: true });
    selectAllVisible();
    expect(useStore.getState().document.selection).toEqual([visibleId]);
  });

  it('skips entities hidden by the viewport filters (layer and entity)', () => {
    const visibleId = localDispatch('add_box', { size: [1, 1, 1] }).affected[0]!;
    const hiddenEntity = localDispatch('add_box', { size: [1, 1, 1], position: [3, 0, 0] }).affected[0]!;
    const viewportHidden = boxOnNewLayer('Viewport hidden', 6);
    useViewportStore.getState().hideEntities([hiddenEntity]);
    useViewportStore.getState().toggleLayerVisibility(viewportHidden.layerId);
    selectAllVisible();
    expect(useStore.getState().document.selection).toEqual([visibleId]);
  });
});
