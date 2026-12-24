// Live colour map (RV-M7): preset + value range, applied with colour_by_live_value; the legend shows the active map. The colours
// themselves are painted by the viewport (render-only tints), never written to the entities.

import React, { useState } from 'react';
import { COLOUR_PRESETS, type ColourPreset } from '@core/model/twin';
import { LabeledInput } from '@ui/kit/LabeledInput';
import { OptionSelect } from '@ui/kit/OptionSelect';
import { PanelSection } from '@ui/kit/PanelParts';
import { useStore } from '@ui/store';
import { bindingValueRange } from './dataRange';
import { legendGradient, legendOf } from '@ui/viewModel/liveTints';

const formatValue = (value: number): string => (Number.isInteger(value) ? String(value) : value.toPrecision(4));

function ColourLegend(): React.ReactElement | null {
  const twin = useStore((s) => s.document.twin);
  const map = twin?.activeColourMapId === undefined ? undefined : twin.colourMaps[twin.activeColourMapId];
  const legend = map === undefined ? null : legendOf(map);
  if (map === undefined || legend === null) return null;
  return (
    <figure className="twin-legend" aria-label={`Legend of ${map.name}`}>
      <div className="twin-legend__bar" data-testid="twin-legend-bar" style={{ background: legendGradient(legend) }} />
      <figcaption className="twin-legend__scale">
        <span>{formatValue(legend.min)}</span>
        <span className="twin-legend__name">{map.name}</span>
        <span>{formatValue(legend.max)}</span>
      </figcaption>
      <span className="twin-legend__keys">
        <i className="twin-legend__chip" style={{ background: map.staleColour }} />
        stale{map.staleAfterS === undefined ? '' : ` > ${map.staleAfterS} s`}
        <i className="twin-legend__chip" style={{ background: map.noDataColour }} />
        no data
      </span>
    </figure>
  );
}

export function ColourMapSection(): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const twin = useStore((s) => s.document.twin);
  const hasBindings = Object.keys(twin?.bindings ?? {}).length > 0;
  const suggested = twin === undefined ? null : bindingValueRange(twin);
  const [preset, setPreset] = useState<ColourPreset>('viridis');
  const [min, setMin] = useState('');
  const [max, setMax] = useState('');
  const [staleAfter, setStaleAfter] = useState('');
  const minValue = min.trim() === '' ? suggested?.min : Number(min);
  const maxValue = max.trim() === '' ? suggested?.max : Number(max);
  const staleValue = staleAfter.trim() === '' ? undefined : Number(staleAfter);
  const valid =
    hasBindings &&
    minValue !== undefined &&
    maxValue !== undefined &&
    Number.isFinite(minValue) &&
    Number.isFinite(maxValue) &&
    maxValue > minValue &&
    (staleValue === undefined || (Number.isFinite(staleValue) && staleValue > 0));
  return (
    <PanelSection title="Colour map" testId="twin-colours" hint="Paints the bound entities by their value; display only.">
      <form
        className="twin-form"
        aria-label="Live colour map"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          dispatch('colour_by_live_value', {
            preset,
            min: minValue,
            max: maxValue,
            ...(staleValue === undefined ? {} : { staleAfterS: staleValue }),
          });
        }}
      >
        <label className="field">
          <span className="field__label">Preset</span>
          <OptionSelect value={preset} options={COLOUR_PRESETS} label="Colour preset" onChange={setPreset} />
        </label>
        <LabeledInput
          label="Min"
          type="text"
          value={min}
          onChange={setMin}
          placeholder={suggested === null ? '' : formatValue(suggested.min)}
          inputProps={{ inputMode: 'decimal' }}
        />
        <LabeledInput
          label="Max"
          type="text"
          value={max}
          onChange={setMax}
          placeholder={suggested === null ? '' : formatValue(suggested.max)}
          inputProps={{ inputMode: 'decimal' }}
        />
        <LabeledInput
          label="Stale after (s)"
          type="text"
          value={staleAfter}
          onChange={setStaleAfter}
          placeholder="never"
          inputProps={{ inputMode: 'decimal' }}
        />
        <span className="twin-form__buttons">
          <button type="submit" className="btn btn--sm btn--primary" disabled={!valid}>
            Apply colours
          </button>
          <button type="button" className="btn btn--sm btn--ghost" onClick={() => dispatch('clear_live_colours', {})}>
            Clear colours
          </button>
        </span>
      </form>
      <ColourLegend />
    </PanelSection>
  );
}
