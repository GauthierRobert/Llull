import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useStore, useViewportStore } from '@ui/store';
import { createEmptyDocument, DEFAULT_LAYER_ID } from '@core/model/types';
import { LayersPanel } from '@ui/panels/LayersPanel';
import { isStyledLine, lineweightPx } from '@ui/viewport/2d/entities/useLineStyle';
import { localDispatch } from '../helpers/storeTestHelpers';

function reset(): void {
  useStore.getState().setDocument(createEmptyDocument());
  useStore.setState({ lastSummary: null, liveStatus: 'disconnected' });
  useViewportStore.setState({ hiddenLayerIds: new Set<string>(), showLineweight: true });
}

describe('LayersPanel line style and filters', () => {
  beforeEach(reset);
  const layers = (): ReturnType<typeof useStore.getState>['document']['layers'] => useStore.getState().document.layers;

  it('picks a layer linetype and lineweight through update_layer; default clears the weight', () => {
    render(<LayersPanel />);
    const name = layers()[DEFAULT_LAYER_ID]!.name;
    fireEvent.change(screen.getByLabelText(`Linetype of layer ${name}`), { target: { value: 'dashed' } });
    fireEvent.change(screen.getByLabelText(`Lineweight of layer ${name}`), { target: { value: '0.5' } });
    expect(layers()[DEFAULT_LAYER_ID]).toMatchObject({ linetype: 'dashed', lineweight: 0.5 });
    fireEvent.change(screen.getByLabelText(`Lineweight of layer ${name}`), { target: { value: 'default' } });
    expect(layers()[DEFAULT_LAYER_ID]?.lineweight).toBeUndefined();
  });

  it('creates a name filter, narrows the list with it, and deletes it', () => {
    localDispatch('add_layer', { name: 'A-Walls' });
    localDispatch('add_layer', { name: 'B-Roof' });
    render(<LayersPanel />);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    const field = screen.getByLabelText('New layer filter pattern');
    expect(screen.getByRole('button', { name: 'Add layer filter' })).toHaveProperty('disabled', true);
    fireEvent.change(field, { target: { value: 'A-*' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add layer filter' }));
    const filters = Object.values(useStore.getState().document.layerFilters ?? {});
    expect(filters).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Layer filter'), { target: { value: filters[0]!.id } });
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('A-Walls')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Delete layer filter A-*' }));
    expect(useStore.getState().document.layerFilters).toBeUndefined();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('the lineweight checkbox flips the viewport flag only (no document change)', () => {
    render(<LayersPanel />);
    const before = useStore.getState().document;
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show lineweight' }));
    expect(useViewportStore.getState().showLineweight).toBe(false);
    expect(useStore.getState().document).toBe(before);
  });
});

describe('2D line style helpers', () => {
  it('lineweightPx maps mm to screen px, 1 for unset or hairlines, capped', () => {
    expect(lineweightPx(null)).toBe(1);
    expect(lineweightPx(0.13)).toBe(1);
    expect(lineweightPx(0.5)).toBeCloseTo(1.89, 2);
    expect(lineweightPx(2)).toBeCloseTo(7.56, 2);
    expect(lineweightPx(100)).toBe(12);
  });

  it('isStyledLine: dashed or heavy lines leave the batch; the lineweight toggle turns the weight off', () => {
    const layers = { [DEFAULT_LAYER_ID]: { id: DEFAULT_LAYER_ID, name: 'L', visible: true, locked: false, lineweight: 1 as const } };
    const source = { layerId: DEFAULT_LAYER_ID };
    expect(isStyledLine(source, layers, true)).toBe(true);
    expect(isStyledLine(source, layers, false)).toBe(false);
    expect(isStyledLine({ ...source, linetype: 'dot' }, layers, false)).toBe(true);
    expect(isStyledLine({ layerId: 'ghost' }, layers, true)).toBe(false);
  });
});
