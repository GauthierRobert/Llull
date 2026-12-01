// "Save image…" (VIZ1): gathers the parameters of the read-only `render_view` (look, named view, size, background) and downloads its picture
// as a PNG (the one embedded in the SVG) or, for a vector picture, the SVG. Nothing is drawn or edited here; a refusal is shown as the command's own summary.

import React, { useId, useRef, useState } from 'react';
import { runQuery } from '@ui/services/localQuery';
import { downloadBytes, downloadText } from '@ui/download';
import { stringFields } from '@ui/resultData';
import { embeddedPng } from '@ui/svgPicture';
import { Icon } from './Icon';
import { ModalDialog } from './ModalDialog';

type ImageLook = 'presentation' | 'engineering';
type ImageView = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

const LOOKS: ReadonlyArray<readonly [ImageLook, string]> = [
  ['presentation', 'Presentation (figure look: studio light, ambient occlusion, outlines)'],
  ['engineering', 'Engineering (flat technical colours)'],
];
const VIEWS: readonly ImageView[] = ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'];
const SIZE_PRESETS: ReadonlyArray<readonly [string, number, number]> = [
  ['800 × 600', 800, 600],
  ['1280 × 720', 1280, 720],
  ['1600 × 1200', 1600, 1200],
  ['2000 × 2000', 2000, 2000],
];

function SaveImageForm({ onClose }: { onClose: () => void }): React.ReactElement {
  const [look, setLook] = useState<ImageLook>('presentation');
  const [view, setView] = useState<ImageView>('iso');
  const [width, setWidth] = useState(1280);
  const [height, setHeight] = useState(720);
  const [background, setBackground] = useState('');
  const [status, setStatus] = useState('');
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const save = (): void => {
    const params: Record<string, unknown> = {
      look,
      view,
      width,
      height,
      ...(background.trim() === '' ? {} : { background: background.trim() }),
    };
    const result = runQuery('render_view', params);
    const svg = stringFields(result.data)?.['svg'];
    const base = `llull-${view}-${look}-${width}x${height}`;
    if (svg === undefined) {
      setStatus(result.summary);
      return;
    }
    const png = embeddedPng(svg);
    if (png !== null) downloadBytes(png, `${base}.png`, 'image/png');
    else downloadText(svg, `${base}.svg`, 'image/svg+xml');
    setStatus(`${result.summary} Saved ${base}.${png !== null ? 'png' : 'svg (vector picture, no embedded PNG)'}.`);
  };

  return (
    <ModalDialog
      backdropClassName="shortcuts-backdrop"
      className="shortcuts-dialog save-image"
      onClose={onClose}
      labelledBy={titleId}
      initialFocus={closeRef}
    >
      <div className="shortcuts-dialog__header">
        <h2 id={titleId} className="shortcuts-dialog__title">
          Save image
        </h2>
        <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} aria-label="Close save image" title="Close">
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="save-image__body">
        <label className="save-image__field">
          Look
          <select value={look} onChange={(e) => setLook(e.target.value as ImageLook)} aria-label="Look">
            {LOOKS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="save-image__field">
          View
          <select value={view} onChange={(e) => setView(e.target.value as ImageView)} aria-label="View">
            {VIEWS.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <p className="save-image__hint">Named views frame the whole model; the orbit camera of the viewport is not carried over.</p>
        <label className="save-image__field">
          Size preset
          <select
            aria-label="Size preset"
            value=""
            onChange={(e) => {
              const preset = SIZE_PRESETS.find(([label]) => label === e.target.value);
              if (preset !== undefined) {
                setWidth(preset[1]);
                setHeight(preset[2]);
              }
            }}
          >
            <option value="">Custom</option>
            {SIZE_PRESETS.map(([label]) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="save-image__size">
          <label className="save-image__field">
            Width (px)
            <input
              type="number"
              min={64}
              max={2000}
              value={width}
              aria-label="Width (px)"
              onChange={(e) => setWidth(Number(e.target.value))}
            />
          </label>
          <label className="save-image__field">
            Height (px)
            <input
              type="number"
              min={64}
              max={2000}
              value={height}
              aria-label="Height (px)"
              onChange={(e) => setHeight(Number(e.target.value))}
            />
          </label>
        </div>
        <label className="save-image__field">
          Background (CSS colour, optional)
          <input
            type="text"
            value={background}
            placeholder="default"
            aria-label="Background"
            onChange={(e) => setBackground(e.target.value)}
          />
        </label>
        <div className="save-image__actions">
          <button type="button" className="btn btn--primary btn--sm" onClick={save}>
            Save
          </button>
          <span className="save-image__status" role="status" aria-live="polite">
            {status}
          </span>
        </div>
      </div>
    </ModalDialog>
  );
}

/** The "Save image…" entry of the Export section; owns the open state of its dialog. */
export function SaveImageDialog(): React.ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="project-io__btn"
        onClick={() => setOpen(true)}
        title="Render the model to an image (presentation or engineering look)"
      >
        Save image…
      </button>
      {open && <SaveImageForm onClose={() => setOpen(false)} />}
    </>
  );
}
