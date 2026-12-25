/** The settings slices `CadDocument` inherits: dimension styles, layer styles, measurements and the site context. */

import type { DocumentUnit } from './documentUnit';
import type { DimensionStyleFields } from './dimensionStyle';
import type { LayerStyleFields } from './layerStyle';
import type { MeasurementFields } from './measurements';
import type { SiteContextFields } from './siteContext';

/**
 * Layout of the exact faces of a fitted sweep (`SweepDesign.faceLayout`). Present ('joined'): new fitted sweeps join the ring edges of a run into 2 faces
 * (`createEmptyDocument` sets it). Absent: one face per ring edge, which is what documents made before the joined layout hold; their stored persistent
 * names (`f<k>`, `e(f<a>|f<b>)`) refer to it, so every fitted sweep of such a document, new ones included, keeps it. Loading never adds the field.
 */
export interface SweepLayoutFields {
  sweepFaceLayout?: 'joined';
}

export interface DocumentSettingsFields
  extends DimensionStyleFields, LayerStyleFields, MeasurementFields, SiteContextFields, SweepLayoutFields {
  /**
   * Unit in force before the first `set_units` step that changed it: a replay starts there, so every earlier step reads its numbers (a density in g per
   * unit³, a file scaled on import) in the unit they were given in. Absent until the unit changes; `clear_document` drops it.
   */
  historyUnits?: DocumentUnit;
}

/** `fresh` (a new empty document) with the sweep face layout of `base`: a document that has none keeps having none. */
export function withSweepLayoutOf<T extends SweepLayoutFields>(fresh: T, base: SweepLayoutFields): T {
  const { sweepFaceLayout: _own, ...rest } = fresh;
  return (base.sweepFaceLayout === undefined ? rest : { ...rest, sweepFaceLayout: base.sweepFaceLayout }) as T;
}
