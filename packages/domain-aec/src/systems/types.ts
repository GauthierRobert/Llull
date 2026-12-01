/**
 * Generic building-services and model-coordination slice of the document (`CadDocument.systems`, decision SYS1 SYS-2: one additive slice with
 * one optional sub-record per area, nothing context-specific), owned by the plugins in `packages/domain-aec/src/systems/<area>/`.
 */
import type { CoordinationSlice } from './coordination/model';
import type { InterferenceSlice } from './interference/model';
import type { ElectricalSlice } from './electrical/model';

export interface SystemsModel {
  /** Object status, approval and locks (plugin `coordination`, gap 12 S3P-M1, FR-S3P-30 / FR-SVC-23). */
  readonly coordination?: CoordinationSlice;
  /** Interference aspects, settings and stored records (plugin `interference`, gap 12 S3P-M2, FR-S3P-32..34 / FR-SVC-21, 22). */
  readonly interference?: InterferenceSlice;
  /** Containment specs, runs, cables and cable paths (plugin `electrical`, systems 02 ELC, gap 12 S3P-M3). */
  readonly electrical?: ElectricalSlice;
}

declare module '@core/model/documentExtensions' {
  interface DocumentExtensions {
    /** Absent until the first systems command. */
    systems?: SystemsModel;
  }
}
