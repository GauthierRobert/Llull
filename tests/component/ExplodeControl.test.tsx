/** 09 EXP VC-EXP-17: the Explode button and its popover gather parameters and dispatch; only the slider drag is UI state. */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { ViewportControls } from '@ui/viewport/3d/ViewportControls';
import { useStore } from '@ui/store';
import { useExplodePreviewStore } from '@ui/store/explodePreviewStore';
import { dispatchEntity, resetViewportStores } from '../helpers/componentEntities';
import { localDispatch } from '../helpers/storeTestHelpers';

const VIEW = 'explode-auto';
const doc = (): ReturnType<typeof useStore.getState>['document'] => useStore.getState().document;
const explodeButton = (): HTMLElement => screen.getByLabelText('Explode');

function threeBoxes(): string[] {
  return [
    dispatchEntity('add_box', { size: [2, 2, 2], position: [0, 0, 0] }).id,
    dispatchEntity('add_box', { size: [2, 2, 2], position: [10, 0, 0] }).id,
    dispatchEntity('add_box', { size: [2, 2, 2], position: [0, 20, 4] }).id,
  ];
}

describe('ViewportControls - exploded mode', () => {
  const realDispatch = useStore.getState().dispatch;
  let calls: { name: string; params: unknown }[] = [];

  // The store dispatch is a network call: run it in-process so the control is observed end to end (button -> command -> document).
  beforeEach(() => {
    resetViewportStores();
    calls = [];
    useStore.setState({
      dispatch: (name, params, options) => {
        calls.push({ name, params });
        const result = localDispatch(name, params);
        useStore.setState({ lastSummary: result.summary });
        options?.onResult?.({
          summary: result.summary,
          changed: result.affected.length > 0,
          outcome: result.rejected === true ? 'refused' : 'ok',
        });
      },
    });
  });

  afterEach(() => {
    useStore.setState({ dispatch: realDispatch });
  });

  it('the button switches the automatic exploded view on and off; placements never change', () => {
    const ids = threeBoxes();
    const entities = doc().entities;
    render(<ViewportControls />);
    expect(explodeButton().getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByLabelText('Explode distance')).toBeNull();

    fireEvent.click(explodeButton());
    expect(doc().activeExplodedView).toEqual({ id: VIEW });
    expect(doc().explodedViews?.[VIEW]?.offsets.map((offset) => offset.target)).toEqual(ids);
    expect(doc().entities).toBe(entities);
    expect(explodeButton().getAttribute('aria-pressed')).toBe('true');
    expect((screen.getByLabelText('Explode direction') as HTMLSelectElement).value).toBe('radial');
    expect(screen.queryByLabelText('Exploded view')).toBeNull();

    fireEvent.click(explodeButton());
    expect(doc().activeExplodedView).toBeUndefined();
    expect(explodeButton().getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByLabelText('Explode direction')).toBeNull();
  });

  it('a refusal (one body) leaves the button unpressed and reports why', () => {
    dispatchEntity('add_box', { size: [2, 2, 2] });
    render(<ViewportControls />);
    fireEvent.click(explodeButton());
    expect(doc().activeExplodedView).toBeUndefined();
    expect(explodeButton().getAttribute('aria-pressed')).toBe('false');
    expect(useStore.getState().lastSummary).toContain('EXP_TOO_FEW_BODIES');
  });

  it('choosing a direction recomputes the automatic view along that axis', () => {
    threeBoxes();
    render(<ViewportControls />);
    fireEvent.click(explodeButton());
    fireEvent.change(screen.getByLabelText('Explode direction'), { target: { value: 'z' } });
    expect(doc().explodedViews?.[VIEW]?.auto).toEqual({ factor: 1, axis: [0, 0, 1] });
    expect(doc().explodedViews?.[VIEW]?.offsets[0]?.vector).toEqual([0, 0, -2]);
    expect((screen.getByLabelText('Explode direction') as HTMLSelectElement).value).toBe('z');
    fireEvent.change(screen.getByLabelText('Explode direction'), { target: { value: 'radial' } });
    expect(doc().explodedViews?.[VIEW]?.auto).toEqual({ factor: 1 });
  });

  it('a direction change keeps the factor the view was computed with', () => {
    threeBoxes();
    localDispatch('auto_explode', { factor: 2 });
    render(<ViewportControls />);
    fireEvent.change(screen.getByLabelText('Explode direction'), { target: { value: 'x' } });
    expect(calls.at(-1)).toEqual({ name: 'auto_explode', params: { axis: 'x', factor: 2 } });
    expect(doc().explodedViews?.[VIEW]?.offsets[0]?.vector).toEqual([-10, 0, 0]);
  });

  it('the slider preview is dropped when the view is switched off elsewhere', () => {
    threeBoxes();
    render(<ViewportControls />);
    fireEvent.click(explodeButton());
    fireEvent.change(screen.getByLabelText('Explode distance'), { target: { value: '2' } });
    expect(useExplodePreviewStore.getState().previewScale).toBe(2);
    act(() => {
      localDispatch('set_active_exploded_view', {});
    });
    expect(useExplodePreviewStore.getState().previewScale).toBeNull();
  });

  it('dragging the distance slider previews without touching the document and commits once on release', () => {
    threeBoxes();
    render(<ViewportControls />);
    fireEvent.click(explodeButton());
    const before = doc();
    const slider = screen.getByLabelText('Explode distance') as HTMLInputElement;
    expect(slider.value).toBe('1');

    fireEvent.change(slider, { target: { value: '2' } });
    fireEvent.change(slider, { target: { value: '2.5' } });
    expect(useExplodePreviewStore.getState().previewScale).toBe(2.5);
    expect(doc()).toBe(before);
    expect(screen.getByText('2.50×')).toBeTruthy();

    fireEvent.pointerUp(slider);
    expect(doc().activeExplodedView).toEqual({ id: VIEW, scale: 2.5 });
    expect(useExplodePreviewStore.getState().previewScale).toBeNull();
    expect(calls.at(-1)).toEqual({ name: 'set_active_exploded_view', params: { id: VIEW, scale: 2.5 } });
    expect(calls).toHaveLength(2);

    fireEvent.change(slider, { target: { value: '2.5' } });
    fireEvent.blur(slider);
    expect(useExplodePreviewStore.getState().previewScale).toBeNull();
    expect(calls).toHaveLength(2);

    fireEvent.pointerUp(slider);
    expect(calls).toHaveLength(2);
  });

  it('authored views are offered next to Auto; the direction is only shown for the automatic one', () => {
    const ids = threeBoxes();
    localDispatch('create_exploded_view', { name: 'service', offsets: [{ target: ids[0], vector: [0, 0, 9] }], id: 'explode-service' });
    render(<ViewportControls />);
    fireEvent.click(explodeButton());
    const select = screen.getByLabelText('Exploded view') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['Auto', 'service']);

    fireEvent.change(select, { target: { value: 'explode-service' } });
    expect(doc().activeExplodedView).toEqual({ id: 'explode-service' });
    expect(screen.queryByLabelText('Explode direction')).toBeNull();
    expect(screen.getByLabelText('Explode distance')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Exploded view'), { target: { value: VIEW } });
    expect(doc().activeExplodedView).toEqual({ id: VIEW });
    expect(calls.at(-1)).toEqual({ name: 'set_active_exploded_view', params: { id: VIEW } });
    expect(screen.getByLabelText('Explode direction')).toBeTruthy();
  });
});
