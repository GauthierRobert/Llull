// Layer filter picker (presentation: it narrows the Layers list, never a layer) + create / delete → create_layer_filter /
// delete_layer_filter, and the "show lineweight" viewport toggle.

import React, { useState } from 'react';
import { useStore, useViewportStore } from '@ui/store';
import type { LayerFilter } from '@core/model/layerStyle';
import { PairSelect } from '@ui/panels/OptionSelect';
import { useDispatchThen } from '@ui/hooks/useDispatchThen';

export const NO_FILTER = '';

interface LayerFilterBarProps {
  filters: Readonly<Record<string, LayerFilter>>;
  selectedId: string;
  onSelect: (filterId: string) => void;
}

export function LayerFilterBar({ filters, selectedId, onSelect }: LayerFilterBarProps): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  const dispatchThen = useDispatchThen();
  const showLineweight = useViewportStore((s) => s.showLineweight);
  const toggleLineweight = useViewportStore((s) => s.toggleLineweight);
  const [pattern, setPattern] = useState('');
  const trimmed = pattern.trim();
  const selected = Object.hasOwn(filters, selectedId) ? filters[selectedId] : undefined;

  return (
    <div className="layer-filter-bar">
      <PairSelect
        value={selected === undefined ? NO_FILTER : selectedId}
        options={Object.values(filters).map((filter): readonly [string, string] => [filter.id, filter.name])}
        blankLabel="All layers"
        label="Layer filter"
        onChange={onSelect}
      />
      {selected !== undefined && (
        <button
          type="button"
          className="btn"
          aria-label={`Delete layer filter ${selected.name}`}
          onClick={() => {
            onSelect(NO_FILTER);
            dispatch('delete_layer_filter', { id: selected.id });
          }}
        >
          Delete filter
        </button>
      )}
      <label className="layer-lineweight-toggle">
        <input type="checkbox" checked={showLineweight} onChange={toggleLineweight} aria-label="Show lineweight" /> Show lineweight
      </label>
      <details className="layer-filter-add">
        <summary>New filter by name</summary>
        <form
          className="panel__form"
          aria-label="Add layer filter"
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed === '') return;
            dispatchThen('create_layer_filter', { name: trimmed, kind: 'property', namePattern: trimmed }, () => setPattern(''));
          }}
        >
          <input
            type="text"
            value={pattern}
            onChange={(event) => setPattern(event.target.value)}
            placeholder="name filter, e.g. A-*"
            aria-label="New layer filter pattern"
            autoComplete="off"
          />
          <button type="submit" className="btn" disabled={trimmed === ''} aria-label="Add layer filter">
            Add filter
          </button>
        </form>
      </details>
    </div>
  );
}
