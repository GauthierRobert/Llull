// The linetype dash pattern and screen width an entity draws with: its own style, else its layer's (ByLayer).

import { useMemo } from 'react';
import type { CadDocument } from '@core/model/types';
import type { LineStyleFields } from '@core/model/layerStyle';
import { DEFAULT_LINEWEIGHT_MM, resolveLineStyle } from '@core/model/layerStyle';
import { MM_PER_UNIT } from '@core/model/units';
import { useStore, useViewportStore } from '@ui/store';

/** CSS px per millimetre at 96 dpi: a plotted width of 0.5 mm is about 1.9 px, like the LWT display of a drafting program. */
const PX_PER_MM = 96 / 25.4;

/** Widest line the viewport draws, px. */
const MAX_WIDTH_PX = 12;

/** Below this a line is the plain 1 px line (no fat-line material). */
const MIN_FAT_PX = 1.5;

export interface LineStyleSource extends LineStyleFields {
  readonly layerId: string;
}

export interface ShapeLineStyle {
  /** Dash pattern in document units; empty = continuous. */
  readonly pattern: ReadonlyArray<number>;
  /** Screen width in px; 1 = a plain GL line. */
  readonly widthPx: number;
}

/** @pure screen width of a lineweight in mm; 1 when the weight is unset or too thin to matter. */
export function lineweightPx(lineweightMm: number | null): number {
  const px = Math.min(MAX_WIDTH_PX, (lineweightMm ?? DEFAULT_LINEWEIGHT_MM) * PX_PER_MM);
  return px < MIN_FAT_PX ? 1 : px;
}

/** @pure the style a layer-resolved line draws with (`mmPerUnit` converts the millimetre linetype patterns to document units). */
export function lineStyleOf(
  source: LineStyleSource,
  layers: CadDocument['layers'],
  mmPerUnit: number,
  showLineweight: boolean,
): ShapeLineStyle {
  const resolved = resolveLineStyle(source, Object.hasOwn(layers, source.layerId) ? layers[source.layerId] : undefined, mmPerUnit);
  return { pattern: resolved.pattern, widthPx: showLineweight ? lineweightPx(resolved.lineweightMm) : 1 };
}

/** The style of `source`; subscribes to its layer and the "show lineweight" toggle only. */
export function useLineStyle(source: LineStyleSource | undefined): ShapeLineStyle {
  const layer = useStore((s) => (source === undefined ? undefined : s.document.layers[source.layerId]));
  const mmPerUnit = MM_PER_UNIT[useStore((s) => s.document.units)];
  const showLineweight = useViewportStore((s) => s.showLineweight);
  const linetype = source?.linetype;
  const lineweight = source?.lineweight;
  return useMemo(() => {
    const resolved = resolveLineStyle(
      { ...(linetype === undefined ? {} : { linetype }), ...(lineweight === undefined ? {} : { lineweight }) },
      layer,
      mmPerUnit,
    );
    return { pattern: resolved.pattern, widthPx: showLineweight ? lineweightPx(resolved.lineweightMm) : 1 };
  }, [layer, linetype, lineweight, showLineweight, mmPerUnit]);
}
