/**
 * The copy / mirror engine: resolves the objects asked for through the behaviours of every area, grows the set to the objects that must come along, copies area by area in
 * order into a copy of the document, and reports what stayed behind (connections leaving the set, objects that could not be mirrored).
 * @invariant the source document is never touched; the result is one new document or one refusal
 */

import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import { relationGraph } from '../relationships/registry';
import {
  copyBehaviour,
  copyBehaviours,
  idOfKey,
  keyOf,
  kindOfKey,
  type CopyBehaviour,
  type CopyRequest,
  type CopySession,
  type CreatedObject,
  type NotMirrored,
  type ObjectKey,
  type Skipped,
} from './registry';
import type { CopyTransform } from './transform';

/** Node kinds of shared library data: the copy refers to them as the original does. */
const LIBRARY_KINDS: ReadonlySet<string> = new Set(['pipeSpec']);

export interface OpenConnection {
  readonly relation: string;
  /** The side in the set. */
  readonly inside: { readonly id: string; readonly kind: string; readonly tag: string | null };
  /** The side that stayed behind. */
  readonly outside: { readonly id: string; readonly kind: string; readonly tag: string | null };
  /** `insideDependsOnOutside`: the copy has lost a connection (a support's member, a placement reference); `outsideDependsOnInside`: an original object still uses the source (a run on a nozzle). */
  readonly direction: 'insideDependsOnOutside' | 'outsideDependsOnInside';
}

export interface CopyRun {
  readonly ok: true;
  readonly document: CadDocument;
  readonly created: readonly CreatedObject[];
  readonly skipped: readonly Skipped[];
  readonly notMirrored: readonly NotMirrored[];
  readonly warnings: readonly string[];
  readonly newTags: readonly string[];
  readonly openConnections: readonly OpenConnection[];
  /** Shared library references (specs) the copy keeps. */
  readonly libraryReferences: readonly OpenConnection[];
  readonly mapped: ReadonlyMap<string, string>;
  readonly flips: ReadonlyMap<string, 'x' | 'y' | null>;
  readonly set: readonly ObjectKey[];
}

export interface CopyFailure {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  readonly ids: readonly string[];
  readonly paths: readonly string[];
}

const failure = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CopyFailure => ({
  ok: false,
  code,
  message,
  ids,
  paths,
});

/** The keys the references name: unknown or ambiguous references are failures. */
function resolveSet(doc: CadDocument, references: readonly string[]): ObjectKey[] | CopyFailure {
  const keys = new Set<ObjectKey>();
  for (const [index, reference] of references.entries()) {
    const claims = copyBehaviours()
      .map((behaviour) => ({ behaviour, keys: behaviour.claim(doc, reference) }))
      .filter((claim) => claim.keys.length > 0);
    if (claims.length === 0)
      return failure(
        'CPY_OBJECT_UNKNOWN',
        `no copyable object "${reference}" (equipment, line, run, support, member, tray, space, provision ...)`,
        [reference],
        [`objectIds[${index}]`],
      );
    if (claims.length > 1)
      return failure(
        'CPY_OBJECT_AMBIGUOUS',
        `"${reference}" names ${claims.map((claim) => claim.behaviour.kind).join(' and ')}: pass an id`,
        [reference],
        [`objectIds[${index}]`],
      );
    const claim = claims[0] as { behaviour: CopyBehaviour; keys: readonly ObjectKey[] };
    if (claim.keys.filter((key) => kindOfKey(key) === claim.behaviour.kind).length > 1)
      return failure(
        'CPY_OBJECT_AMBIGUOUS',
        `"${reference}" names several ${claim.behaviour.kind} objects: pass an id`,
        [reference],
        [`objectIds[${index}]`],
      );
    for (const key of claim.keys) keys.add(key);
  }
  return [...keys];
}

/** The set grown to a fixed point by the `expand` of every behaviour (bounded: a set cannot grow past the objects of the document). */
function grow(doc: CadDocument, seed: readonly ObjectKey[]): ObjectKey[] {
  const set = new Set(seed);
  for (let pass = 0; pass < 16; pass += 1) {
    const before = set.size;
    for (const behaviour of copyBehaviours()) for (const key of behaviour.expand?.(doc, set) ?? []) set.add(key);
    if (set.size === before) break;
  }
  return [...set];
}

/** Connections of the relationship graph with exactly one end in the set. */
function openConnections(doc: CadDocument, copied: readonly ObjectKey[]): { open: OpenConnection[]; library: OpenConnection[] } {
  const graph = relationGraph(doc);
  const inside = new Set<string>();
  for (const key of copied) {
    const behaviour = copyBehaviour(kindOfKey(key));
    for (const id of behaviour?.nodeIds?.(doc, idOfKey(key)) ?? [idOfKey(key)]) inside.add(id);
  }
  const describe = (id: string): { id: string; kind: string; tag: string | null } => {
    const node = graph.nodes.get(id);
    return { id, kind: node?.kind ?? 'unknown', tag: node?.tag ?? null };
  };
  const out: OpenConnection[] = [];
  const library: OpenConnection[] = [];
  for (const edge of graph.edges) {
    const childIn = inside.has(edge.child);
    const parentIn = inside.has(edge.parent);
    if (childIn === parentIn) continue;
    const connection: OpenConnection = childIn
      ? { relation: edge.relation, inside: describe(edge.child), outside: describe(edge.parent), direction: 'insideDependsOnOutside' }
      : { relation: edge.relation, inside: describe(edge.parent), outside: describe(edge.child), direction: 'outsideDependsOnInside' };
    // library data (a pipe spec) is shared by the copy, not a connection that was cut
    (LIBRARY_KINDS.has(connection.outside.kind) ? library : out).push(connection);
  }
  return { open: out, library };
}

/** Largest closed set one copy, mirror or import handles. */
export const MAX_SET_OBJECTS = 5000;

export interface CopyInput {
  readonly doc: CadDocument;
  readonly ctx: ExecutionContext | undefined;
  readonly objectIds: readonly string[];
  readonly transform: CopyTransform;
  readonly request: CopyRequest;
  /** Copy every root object of `doc` (a package import) instead of the objects named in `objectIds`. */
  readonly everything?: boolean | undefined;
  /** The document the copies are written to (default: `doc` itself). A package import / export reads one document and writes another. */
  readonly into?: CadDocument | undefined;
}

/** Runs one copy / mirror of the objects in `input`. */
export function runCopy(input: CopyInput): CopyRun | CopyFailure {
  const { doc, objectIds, transform, request } = input;
  const seed =
    input.everything === true ? copyBehaviours().flatMap((behaviour) => behaviour.roots?.(doc) ?? []) : resolveSet(doc, objectIds);
  if (!Array.isArray(seed)) return seed as CopyFailure;
  if (seed.length === 0) return failure('CPY_NOTHING_TO_COPY', 'the set is empty');
  const set = grow(doc, seed);
  if (set.length > MAX_SET_OBJECTS)
    return failure(
      'CPY_SET_TOO_LARGE',
      `the closed set holds ${set.length} objects (at most ${MAX_SET_OBJECTS}): copy it in parts`,
      [],
      ['objectIds'],
    );
  const known = new Set<string>();
  for (const key of set) {
    known.add(idOfKey(key));
    const tag = copyBehaviour(kindOfKey(key))?.tagOf?.(doc, idOfKey(key));
    if (tag !== undefined) known.add(tag);
  }
  for (const old of Object.keys(request.tagMap))
    if (!known.has(old)) return failure('CPY_TAG_INVALID', `tagMap names "${old}", which is not an object of the set`, [old], ['tagMap']);
  const session: CopySession = {
    source: doc,
    doc: input.into ?? doc,
    transform,
    request,
    ctx: input.ctx,
    set: new Set(set),
    mapped: new Map(),
    flips: new Map(),
    created: [],
    skipped: [],
    notMirrored: [],
    warnings: [],
    newTags: [],
    usedTags: new Set(),
    detached: new Set(),
  };
  for (const behaviour of copyBehaviours()) {
    const ids = set.filter((key) => kindOfKey(key) === behaviour.kind).map(idOfKey);
    if (ids.length === 0) continue;
    const problem = behaviour.copy(session, ids);
    if (problem !== undefined) return failure('CPY_COPY_FAILED', problem, ids);
  }
  for (const behaviour of copyBehaviours()) {
    const problem = behaviour.finish?.(session);
    if (problem !== undefined) return failure('CPY_COPY_FAILED', problem);
  }
  if (session.created.length === 0)
    return failure(
      'CPY_NOTHING_COPIED',
      `nothing was copied (${session.skipped.length} skipped, ${session.notMirrored.length} not mirrorable)`,
      session.skipped.map((item) => item.object),
    );
  return {
    ok: true,
    document: session.doc,
    created: session.created,
    skipped: session.skipped,
    notMirrored: session.notMirrored,
    warnings: session.warnings,
    newTags: session.newTags,
    ...(() => {
      const found = openConnections(
        doc,
        session.created.map((item) => keyOf(item.kind, item.from)),
      );
      return { openConnections: found.open, libraryReferences: found.library };
    })(),
    mapped: session.mapped,
    flips: session.flips,
    set,
  };
}

export type { CopyBehaviour };
