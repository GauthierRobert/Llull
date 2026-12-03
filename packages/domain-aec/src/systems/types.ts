/**
 * Generic building-services and model-coordination slice of the document (`CadDocument.systems`, decision SYS1 SYS-2: one additive slice with
 * one optional sub-record per area, nothing context-specific), owned by the plugins in `packages/domain-aec/src/systems/<area>/`.
 */
import type { CoordinationSlice } from './coordination/model';
import type { InterferenceSlice } from './interference/model';
import type { ElectricalSlice } from './electrical/model';
import type { SpacesSlice } from './spaces/model';
import type { CoordinatesSlice } from './coordinates/model';
import type { HvacSlice } from './hvac/model';
import type { ServicePortsSlice } from './ports/model';
import type { SupportsSlice } from './supports/model';
import type { PenetrationsSlice } from './penetrations/model';
import type { FoundationsSlice } from './foundations/model';
import type { PlacementSlice } from './placement/model';
import type { NamingSlice } from './naming/model';
import type { CopySlice } from './copy/model';
import type { DrawingsSlice } from './drawings/model';
import type { ConstructionSlice } from './construction/model';
import type { MaterialHandlingSlice } from '../plant/materialHandling/model';

export interface SystemsModel {
  /** Object status, approval and locks (plugin `coordination`, gap 12 S3P-M1, FR-S3P-30 / FR-SVC-23). */
  readonly coordination?: CoordinationSlice;
  /** Interference aspects, settings and stored records (plugin `interference`, gap 12 S3P-M2, FR-S3P-32..34 / FR-SVC-21, 22). */
  readonly interference?: InterferenceSlice;
  /** Containment specs, runs, cables and cable paths (plugin `electrical`, systems 02 ELC, gap 12 S3P-M3). */
  readonly electrical?: ElectricalSlice;
  /** Named volumes, attached spaces and Ex ratings (plugin `spaces`, gap 12 S3P-M6, FR-S3P-22..24). */
  readonly spaces?: SpacesSlice;
  /** Local coordinate systems, elevation planes and radial grids (plugin `coordinates`, gap 12 S3P-M6, FR-S3P-25, 26). */
  readonly coordinates?: CoordinatesSlice;
  /** HVAC specs, systems, duct runs, components and terminals (plugin `hvac`, systems 01 HVC, gap 12 S3P-M4). */
  readonly hvac?: HvacSlice;
  /** Non-piping service ports on equipment: HVAC, cableway, conduit, foundation (plugin `servicePorts`, gap 12 FR-S3P-16). */
  readonly ports?: ServicePortsSlice;
  /** Support catalogues, assembly templates and placed supports (plugin `supports`, systems 03 SVC, gap 12 S3P-M5). */
  readonly supports?: SupportsSlice;
  /** Provisions (openings, sleeves, firestops) for crossings of services with hosts (plugin `penetrations`, systems 03 SVC-M4, gap 12 S3P-M9, FR-S3P-18). */
  readonly penetrations?: PenetrationsSlice;
  /** Equipment foundations keyed on the equipment id (plugin `equipmentFoundations`, gap 12 S3P-M8, FR-S3P-15). */
  readonly foundations?: FoundationsSlice;
  /** Placement constraints of equipment keyed on the equipment id (plugin `equipmentPlacement`, gap 12 S3P-EQP-10). */
  readonly placement?: PlacementSlice;
  /** Tag grammars and the naming rule of each object class (plugin `naming`, gap 12 S3P-M10, FR-S3P-43 / FR-SVC-19). */
  readonly naming?: NamingSlice;
  /** Linked copies: replicas that follow their source equipment (plugin `copy`, gap 12 S3P-CPY-03). */
  readonly copy?: CopySlice;
  /** View styles, label rules and drawings by volume / query (plugin `drawings`, systems 03 SVC FR-SVC-26, gap 12 S3P-M7). */
  readonly drawings?: DrawingsSlice;
  /** Work areas and packages (CWA / CWP / EWP / IWP) with quantities (plugin `construction`, gap 12 S3P-M11, FR-S3P-42 / FR-SVC-28). */
  readonly construction?: ConstructionSlice;
  /** Belt conveyors and transfer chutes (plugin `materialHandling`, gap 12 S3P-CIV-03). */
  readonly materialHandling?: MaterialHandlingSlice;
}

declare module '@core/model/documentExtensions' {
  interface DocumentExtensions {
    /** Absent until the first systems command. */
    systems?: SystemsModel;
  }
}
