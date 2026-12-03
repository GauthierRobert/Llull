// Viewport toolbar: exploded mode (09 EXP). The button dispatches auto_explode / set_active_exploded_view; the popover picks the direction,
// the view and the separation. Only the slider's drag preview is UI state (explodePreviewStore.previewScale).

import React, { useEffect, useId } from 'react';
import { AUTO_EXPLODED_VIEW_ID, type ExplodedView } from '@core/model/joints';
import { useStore } from '@ui/store';
import { useExplodePreviewStore } from '@ui/store/explodePreviewStore';
import { asTypedDispatch } from '@ui/store/typedDispatch';
import { Icon } from '@ui/components/Icon';

type Direction = 'radial' | 'x' | 'y' | 'z';

const DIRECTIONS: { value: Direction; label: string; title: string }[] = [
  { value: 'radial', label: 'Radial', title: 'Every part moves away from the centre of the model' },
  { value: 'x', label: 'Along X', title: 'Parts separate along X only' },
  { value: 'y', label: 'Along Y', title: 'Parts separate along Y only' },
  { value: 'z', label: 'Along Z', title: 'Parts separate along Z only' },
];

const MAX_SLIDER_SCALE = 3;

function directionOf(view: ExplodedView | undefined): Direction {
  const axis = view?.auto?.axis;
  if (axis === undefined) return 'radial';
  const dominant = ([0, 1, 2] as const).reduce((best, i) => (Math.abs(axis[i]) > Math.abs(axis[best]) ? i : best), 0 as 0 | 1 | 2);
  return (['x', 'y', 'z'] as const)[dominant];
}

/** `auto_explode` params for a direction, keeping the factor the view was computed with (an agent may have set one). */
function autoParams(direction: Direction, view: ExplodedView | undefined): { axis?: 'x' | 'y' | 'z'; factor?: number } {
  const factor = view?.auto?.factor;
  return { ...(direction === 'radial' ? {} : { axis: direction }), ...(factor === undefined || factor === 1 ? {} : { factor }) };
}

/** Toggle button: on = one-click automatic explosion, off = the assembled model. */
export function ExplodeControl(): React.ReactElement {
  const active = useStore((s) => s.document.activeExplodedView !== undefined);
  const dispatch = asTypedDispatch(useStore((s) => s.dispatch));
  const setPreview = useExplodePreviewStore((s) => s.setPreviewScale);
  const title = active
    ? 'Leave exploded mode (show the assembled model)'
    : 'Exploded mode: pull the parts apart to look inside (positions are not changed)';
  const toggle = (): void => {
    setPreview(null);
    if (active) dispatch('set_active_exploded_view', {});
    else dispatch('auto_explode', {});
  };
  return (
    <div className="vp-group" role="group" aria-label="Exploded mode">
      <button
        type="button"
        className={`vp-btn${active ? ' vp-btn--toggled' : ''}`}
        aria-pressed={active}
        aria-label="Explode"
        title={title}
        onClick={toggle}
      >
        <Icon name="explode" size={14} />
        <span className="vp-btn__text">Explode</span>
      </button>
    </div>
  );
}

/** Options of the shown exploded view: which view, the direction of the automatic one, and the separation. */
export function ExplodePopover(): React.ReactElement | null {
  const active = useStore((s) => s.document.activeExplodedView);
  const views = useStore((s) => s.document.explodedViews);
  const dispatch = asTypedDispatch(useStore((s) => s.dispatch));
  const preview = useExplodePreviewStore((s) => s.previewScale);
  const setPreview = useExplodePreviewStore((s) => s.setPreviewScale);
  const baseId = useId();
  const shown = active !== undefined;
  // A preview never outlives the popover: a view switched off elsewhere (CLI, undo) must not leave a stale scale on the next one.
  useEffect(() => (shown ? () => setPreview(null) : undefined), [shown, setPreview]);
  if (active === undefined) return null;

  const view = views?.[active.id];
  const isAuto = active.id === AUTO_EXPLODED_VIEW_ID;
  const authored = Object.values(views ?? {}).filter((candidate) => candidate.id !== AUTO_EXPLODED_VIEW_ID);
  const scale = preview ?? active.scale ?? 1;

  const chooseView = (id: string): void => {
    setPreview(null);
    if (id === AUTO_EXPLODED_VIEW_ID && views?.[AUTO_EXPLODED_VIEW_ID] === undefined) dispatch('auto_explode', {});
    else dispatch('set_active_exploded_view', { id });
  };
  const commitScale = (value: number): void => {
    if (value === (active.scale ?? 1)) {
      setPreview(null);
      return;
    }
    dispatch(
      'set_active_exploded_view',
      { id: active.id, ...(active.step === undefined ? {} : { step: active.step }), scale: value },
      { onResult: () => setPreview(null) },
    );
  };
  const commitPreview = (): void => {
    if (preview !== null) commitScale(preview);
  };

  return (
    <div className="vp-popover vp-section-options" role="group" aria-label="Exploded view options">
      {authored.length > 0 && (
        <>
          <label htmlFor={`${baseId}-view`} className="vp-field-label">
            View
          </label>
          <select
            id={`${baseId}-view`}
            className="vp-select"
            value={active.id}
            onChange={(e) => chooseView(e.target.value)}
            aria-label="Exploded view"
          >
            <option value={AUTO_EXPLODED_VIEW_ID}>Auto</option>
            {authored.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </select>
        </>
      )}
      {isAuto && (
        <>
          <label htmlFor={`${baseId}-direction`} className="vp-field-label">
            Direction
          </label>
          <select
            id={`${baseId}-direction`}
            className="vp-select"
            value={directionOf(view)}
            onChange={(e) => dispatch('auto_explode', autoParams(e.target.value as Direction, view))}
            aria-label="Explode direction"
            title="Radial pulls every part away from the centre; an axis separates stacked parts"
          >
            {DIRECTIONS.map(({ value, label, title }) => (
              <option key={value} value={value} title={title}>
                {label}
              </option>
            ))}
          </select>
        </>
      )}
      <label htmlFor={`${baseId}-distance`} className="vp-field-label">
        Distance
      </label>
      <div className="vp-slider-row">
        <input
          id={`${baseId}-distance`}
          type="range"
          className="vp-slider"
          min={0}
          max={MAX_SLIDER_SCALE}
          step={0.05}
          value={Math.min(scale, MAX_SLIDER_SCALE)}
          onChange={(e) => setPreview(parseFloat(e.target.value))}
          onPointerUp={commitPreview}
          onKeyUp={commitPreview}
          onBlur={commitPreview}
          aria-label="Explode distance"
          title="How far the parts separate: 0 = assembled, 1 = default"
        />
        <span className="vp-value" aria-hidden="true">
          {scale.toFixed(2)}×
        </span>
      </div>
    </div>
  );
}
