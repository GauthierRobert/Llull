// Linetype and lineweight pickers of one layer row → update_layer. Presentation only: the values live on the layer.

import React from 'react';
import { type Layer } from '@core/model/types';
import { LINETYPE_NAMES, LINEWEIGHTS_MM, isLineweightMm } from '@core/model/layerStyle';
import { useStore } from '@ui/store';
import { PairSelect } from '@ui/panels/OptionSelect';

const DEFAULT_WEIGHT = 'default';

const WEIGHT_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  [DEFAULT_WEIGHT, 'default'],
  ...LINEWEIGHTS_MM.map((mm): readonly [string, string] => [String(mm), `${mm.toFixed(2)} mm`]),
];

const TYPE_OPTIONS: ReadonlyArray<readonly [string, string]> = LINETYPE_NAMES.map((name): readonly [string, string] => [name, name]);

export function LayerStyleControls({ layer }: { layer: Layer }): React.ReactElement {
  const dispatch = useStore((s) => s.dispatch);
  return (
    <span className="layer-style">
      <PairSelect
        value={layer.linetype ?? 'continuous'}
        options={TYPE_OPTIONS}
        label={`Linetype of layer ${layer.name}`}
        onChange={(linetype) => dispatch('update_layer', { id: layer.id, linetype })}
      />
      <PairSelect
        value={layer.lineweight === undefined ? DEFAULT_WEIGHT : String(layer.lineweight)}
        options={WEIGHT_OPTIONS}
        label={`Lineweight of layer ${layer.name}`}
        onChange={(chosen) => {
          const mm = Number(chosen);
          dispatch('update_layer', { id: layer.id, lineweight: isLineweightMm(mm) ? mm : DEFAULT_WEIGHT });
        }}
      />
    </span>
  );
}
