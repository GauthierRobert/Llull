// What a side panel asks the views to highlight (kept by `store/focusStore`).

import type { EntityId, Vec3 } from '@core/model/types';

export interface FocusMarker {
  /** World position, document units. */
  readonly position: Vec3;
  /** Value pill next to the beacon (e.g. "500 N", "T max 132 °C"). */
  readonly label?: string;
}

export interface PanelFocus {
  /** Unique across panels: `<panel>:<kind>:<id>` (e.g. `analysis:load:L1`). */
  readonly key: string;
  /** What the banner says is highlighted. */
  readonly label: string;
  /** Beacon / banner colour; matches the row swatch and the overlay glyph of the item. */
  readonly color: string;
  readonly entityIds: readonly EntityId[];
  readonly markers: readonly FocusMarker[];
}
