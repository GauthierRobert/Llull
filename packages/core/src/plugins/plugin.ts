/**
 * Plugin contract: a domain (building, industrial, …) extends the CAD core by contributing commands, a toolset, derivation guards and
 * a deriver — without the core importing it.
 * @invariant core/** never imports a plugin; the app composition root installs plugins
 */

import type { CadDocument } from '../model/types';
import type { DrawingSheet } from '../model/sheet';
import type { GeometryKernel } from '../geometry/kernel';
import type { FastenerRef } from '../model/features';
import type { CommandDefinition, RetiredCommandRewrite } from '../commands/types';
import type { DerivationGuard } from '../commands/derivation';
import type { EntityPropertyProvider } from '../model/entityProperties';
import type { BeamLatticeAnswer } from '../model/beamLattice';
import type { LevelSetAnswer } from '../geometry/field/levelSetExport';
import type { ExecutionContext } from '../commands/types';
import type { RenderOverlay } from '../model/renderOverlay';

/** Clearance-hole size resolved from a standard-part reference (see `DocumentProjections.fastenerHole`). */
export interface FastenerHoleSize {
  /** Document length units. */
  readonly diameter: number;
  readonly source: string;
}

/** IFC file schemas `export_ifc` writes; they differ in how a pipe is split into products. */
export type IfcSchemaName = 'IFC4' | 'IFC4X3_ADD2';

/**
 * Read-only views of a plugin's slice that core renderers and checks consume without knowing the slice (architecture L10). Each member is
 * offered by at most one plugin; core uses the first installed extension that defines it.
 * @invariant pure queries: never modify the document
 */
export interface DocumentProjections {
  /** The sheet as printed (title block follows the managed item) and the export-control notice for the frame. */
  printedSheet?(doc: CadDocument, sheet: DrawingSheet): { readonly sheet: DrawingSheet; readonly notice: string | undefined };
  /** Active inspection-characteristic number of PMI item `pmiId`, or undefined (drawn as a balloon). */
  characteristicNumber?(doc: CadDocument, pmiId: string): number | undefined;
  /** Clearance-hole diameter of a catalogued fastener, or the reason it cannot be resolved. */
  fastenerHole?(doc: CadDocument, ref: FastenerRef): FastenerHoleSize | string;
  /** Number of placed fastener stacks, or undefined when the document has none. */
  fastenerStackCount?(doc: CadDocument): number | undefined;
  /** IFC GlobalIds of the products `export_ifc` (file schema `schema`) writes for entity `entityId`; empty when the export writes none. */
  ifcGuids?(doc: CadDocument, entityId: string, schema: IfcSchemaName): readonly string[];
  /** Entity ids whose products carry GlobalId `guid` in the IFC export of either schema; empty for a foreign GlobalId. */
  entitiesOfIfcGuid?(doc: CadDocument, guid: string): readonly string[];
}

/** A plugin's slice of the document: validation of its data and re-derivation of its geometry. */
export interface DocumentExtension {
  /** Value errors in the plugin's raw document data (persistence rejects the file when non-empty). */
  validate(raw: Record<string, unknown>): string[];
  /** Entity ids this domain regenerates from the definition. */
  derivedEntityIds(doc: CadDocument): ReadonlySet<string>;
  /**
   * Derived entity ids that `restore` could not realise on this machine (a body whose mesh asset is not held): they stay listed in `order` with
   * no entity, so saving the document loses nothing and a load that can realise them does so in place. Persistence accepts a dangling `order`
   * entry only when an extension reports it here.
   * @invariant pure; only ids the extension itself reports as derived; absent = the domain never leaves a derived entity unrealised
   */
  staleEntityIds?(doc: CadDocument): ReadonlySet<string>;
  /**
   * Restore omitted geometry on a migrated, not-yet-validated raw document.
   * @invariant returns `raw` unchanged when the domain data is absent or invalid
   */
  restore(raw: Record<string, unknown>): Record<string, unknown>;
  /**
   * Slices `replayHistory` must neither lose nor regenerate (document input state the plugin's metaHistory commands own): called AFTER the
   * steps with the pre-replay document and the replayed document, returns the replayed document plus those slices (so a plugin guard never sees the
   * regenerated steps as edits of its slice). `liveStepKeys` = the keys of the replayed history's live steps (as for `replaySeed`): a carried signed
   * record stamped with the key of a step that is not live is dropped (SIG-REPLAY).
   * @invariant pure; returns `next` unchanged when the plugin has no data in `prev`
   */
  carry?(prev: CadDocument, next: CadDocument, liveStepKeys?: ReadonlySet<string>): CadDocument;
  /**
   * Re-derives what the domain derived from slices a command just changed (e.g. plant pipe runs after a nozzle edit), so derived entities always
   * equal what a load would re-derive (architecture L8). Applied (`applyReconcile`) to every mutating command result: by `execute` (top level and nested) and by history replay, after the command and before the guards.
   * `affected` = ids it re-derived or removed (merged into the command's `affected`).
   * `kernel` = the kernel of the running command (`ctx.kernel`), null or absent without one.
   * @invariant pure; returns `next` unchanged with no notes when nothing the domain derives from has changed (it must be cheap in that case)
   */
  reconcile?(
    previous: CadDocument,
    next: CadDocument,
    kernel?: GeometryKernel | null,
  ): { readonly document: CadDocument; readonly notes: readonly string[]; readonly affected: readonly string[] };
  /**
   * Warnings about a loaded, validated document (e.g. a PLM integrity mismatch); `load_document` appends each to its summary.
   * @invariant a pure query: cannot modify the document
   */
  afterLoad?(doc: CadDocument): readonly string[];
  /**
   * Slices a replay seeds from the pre-replay document: identity that must survive while the slice's content is regenerated by the steps
   * (e.g. a verified-issue ledger). `liveStepKeys` = the keys (`stepKeyOf`) of the replayed history's non-suppressed steps: a signed record
   * stamped with the step that wrote it is seeded only while that step is live (`@lib/replaySurvivors`, SIG-REPLAY).
   * @invariant pure; returns {} when the plugin has no such state in `base`
   */
  replaySeed?(base: CadDocument, liveStepKeys?: ReadonlySet<string>): Partial<CadDocument>;
  /** Top-level document keys that are not part of the release-scope content hash (e.g. the PLM record itself). */
  readonly outsideReleaseScope?: readonly string[];
  readonly projections?: DocumentProjections;
}

export interface CadPlugin {
  /** Unique plugin id, e.g. `building`. */
  readonly name: string;
  /** Toolset its commands belong to in CLI listings and the UI palette (see @protocol/toolsets). */
  readonly toolset: string;
  readonly commands: ReadonlyArray<CommandDefinition<unknown>>;
  readonly guards?: ReadonlyArray<DerivationGuard>;
  readonly document?: DocumentExtension;
  /** Domain properties of an entity for colour rules and reports (`ExecutionContext.properties`); pure, {} for entities it does not own. */
  readonly entityProperties?: EntityPropertyProvider;
  /**
   * Why `entityId`, an entity this plugin derives, cannot be written as an exact STEP solid (export_step_ap242 lists it as skipped with this text), or null.
   * @invariant pure query
   */
  readonly stepSkip?: (doc: CadDocument, entityId: string) => string | null;
  /**
   * The field of an entity this plugin derives as a 3MF level set (export_3mf implicit), a reason there is none, or null when the entity is not one of its bodies.
   * @invariant pure query
   */
  readonly levelSet?: (doc: CadDocument, entityId: string, ctx: ExecutionContext | undefined) => LevelSetAnswer;
  /**
   * Beam lattice of an entity this plugin derives (export_3mf beamLattice): the lattice in world coordinates, a reason there is none, or null when the entity is not
   * one of its lattice bodies.
   * @invariant pure query
   */
  readonly beamLattice?: (doc: CadDocument, entityId: string, ctx: ExecutionContext | undefined) => BeamLatticeAnswer;
  /**
   * Overlay kinds this plugin adds to render_view `overlay` (drawn over orthographic renders, reported in `data.overlays`).
   * @invariant pure queries; a kind may not collide with a built-in kind (`cage`, `net`) or an installed plugin's kind (install throws)
   */
  readonly renderOverlays?: ReadonlyArray<RenderOverlay>;
  /**
   * Called once when the plugin is installed (`installPlugin`, not when its module is imported), e.g. to register with an extension point of another
   * plugin. Idempotent registration is the plugin's job: install is skipped for a name that is already installed.
   */
  readonly onInstall?: () => void;
  /** Retired command name -> rewrite onto its replacement (saved steps are migrated on load). */
  readonly retiredCommands?: Readonly<Record<string, RetiredCommandRewrite>>;
}
