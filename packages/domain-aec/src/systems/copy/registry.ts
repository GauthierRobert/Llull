/**
 * Registry of copy / mirror behaviours (TR-SVC-15, TR-S3P-16): every area contributes the entry for the objects it owns (`registerCopyBehaviour` from the copy plugin's
 * `onInstall`; later kinds plug in the same way), so copy and mirror never switch on kinds. A behaviour names the objects of its kind a reference stands for (`claim`), the
 * objects that must come along with a set (`expand`: the runs between copied equipment, the supports of copied runs ...), and writes the copies (`copy`) through the
 * area's own stored form and re-derivation, in `order`.
 * @invariant a behaviour reads the pristine `source` document and writes only `session.doc`
 */

import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import type { Flip, CopyTransform } from './transform';

/** `<kind>:<id>` of an object in a copy set. */
export type ObjectKey = string;
export const keyOf = (kind: string, id: string): ObjectKey => `${kind}:${id}`;
export const idOfKey = (key: ObjectKey): string => key.slice(key.indexOf(':') + 1);
export const kindOfKey = (key: ObjectKey): string => key.slice(0, key.indexOf(':'));

export type MirrorChoice = 'mirror' | 'rotate' | 'copy' | 'skip';

export interface CopyRequest {
  readonly tagMap: Readonly<Record<string, string>>;
  readonly specMap: Readonly<Record<string, string>>;
  /** Per object (id or tag) override of the mirror behaviour. */
  readonly behaviours: Readonly<Record<string, MirrorChoice>>;
  /** What happens to an object that cannot be mirrored: skipped (default), rotated or copied. */
  readonly fallback: Exclude<MirrorChoice, 'mirror'>;
  /** Keep every tag as it is (a package export into an empty document: nothing can collide). */
  readonly keepTags?: boolean | undefined;
}

export interface CreatedObject {
  readonly kind: string;
  readonly from: string;
  readonly id: string;
  readonly tag?: string | undefined;
}

export interface Skipped {
  readonly object: string;
  readonly kind: string;
  readonly reason: string;
}

export interface NotMirrored extends Skipped {
  /** What was done with it: skipped, rotated (same body, mirrored axis) or copied (same orientation). */
  readonly handled: 'skipped' | 'rotated' | 'copied';
}

export interface CopySession {
  /** The pristine document the set is read from. */
  readonly source: CadDocument;
  /** The document the copies are written to (replaced as objects are added). */
  doc: CadDocument;
  readonly transform: CopyTransform;
  readonly request: CopyRequest;
  readonly ctx: ExecutionContext | undefined;
  readonly set: ReadonlySet<ObjectKey>;
  /** Old object id -> id of its copy, for every kind. */
  readonly mapped: Map<string, string>;
  /** Copy element id -> the local axis its frame was flipped along (a mirrored equipment). */
  readonly flips: Map<string, Flip | null>;
  readonly created: CreatedObject[];
  readonly skipped: Skipped[];
  readonly notMirrored: NotMirrored[];
  readonly warnings: string[];
  readonly newTags: string[];
  /** Tags handed out in this run (so two copies never get one tag). */
  readonly usedTags: Set<string>;
  /** Source equipment ids copied by a fallback (rotate / copy) under a mirror: their ports are not the reflected ports, so runs on them are left open. */
  readonly detached: Set<string>;
}

export interface CopyBehaviour {
  /** Object kind of its keys (`equipment`, `element`, `line`, `run`, `support`, `space`, ...). */
  readonly kind: string;
  /** Copy order: smaller first (equipment before the runs on its nozzles, runs before their supports). */
  readonly order: number;
  /** Keys of the objects `reference` (an id or a tag) names: its own kind, and the objects that are part of it (the runs of a line). */
  claim(doc: CadDocument, reference: string): readonly ObjectKey[];
  /** Objects of any kind that must be copied with `set` (keys not yet in it). */
  expand?(doc: CadDocument, set: ReadonlySet<ObjectKey>): readonly ObjectKey[];
  /** Every object of this kind the document holds (the roots of a whole-document copy: a package import). Absent = the kind only comes along through `expand`. */
  roots?(doc: CadDocument): readonly ObjectKey[];
  /** Node ids of the relationship graph that belong to object `id` (what is "inside the set" for the connections that leave it). */
  nodeIds?(doc: CadDocument, id: string): readonly string[];
  /** Tag, mark or name of object `id` for reports. */
  tagOf?(doc: CadDocument, id: string): string | undefined;
  /** Writes the copies of `ids` into `session.doc`; a text says why it cannot (nothing is applied). */
  copy(session: CopySession, ids: readonly string[]): string | undefined;
  /** Runs once after EVERY behaviour has copied: what refers to objects of other kinds copied later (a placement constraint on a copied member). */
  finish?(session: CopySession): string | undefined;
  /** Linked copies (S3P-CPY-03): a replica of this kind follows its source. Absent = the kind is copied once. */
  readonly link?: LinkSupport;
}

export interface LinkSupport {
  exists(doc: CadDocument, id: string): boolean;
  /** Hash of what the replica takes from the source; undefined when the source is gone. */
  signature(doc: CadDocument, id: string): string | undefined;
  /** `doc` with the replica taken from the source again under the link's transform (its own id, tag, place references kept), or undefined when it cannot follow now (the link stays pending). */
  resync(doc: CadDocument, sourceId: string, replicaId: string, transform: CopyTransform, flip: Flip | null): CadDocument | undefined;
}

const behaviours = new Map<string, CopyBehaviour>();

export function registerCopyBehaviour(behaviour: CopyBehaviour): void {
  behaviours.set(behaviour.kind, behaviour);
}

export const copyBehaviours = (): readonly CopyBehaviour[] => [...behaviours.values()].sort((a, b) => a.order - b.order);
export const copyBehaviour = (kind: string): CopyBehaviour | undefined => behaviours.get(kind);

/** The new id of the copy of `oldId` (any kind), or undefined when it was not copied. */
export const copyOf = (session: CopySession, oldId: string): string | undefined => session.mapped.get(oldId);

export const inSet = (session: Pick<CopySession, 'set'>, kind: string, id: string): boolean => session.set.has(keyOf(kind, id));
