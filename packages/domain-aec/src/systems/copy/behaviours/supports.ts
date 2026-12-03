/** Copy behaviour of placed supports and trapezes: re-targeted to the copied runs, the bearing member kept only when it was copied too (else the rule finds the steel at the new place). */

import type { CadDocument } from '@core/model/types';
import { nextFreeId, nextId } from '@lib/id';
import {
  getSupports,
  withSupports,
  type PlacedSupport,
  type PlacedTrapeze,
  type SupportReference,
  type TrapezeService,
} from '../../supports/model';
import { own, ownValues } from '../../shared/own';
import { chooseTag } from '../naming';
import { sha256Hex } from '@lib/sha256';
import { keyOf, type CopyBehaviour, type CopySession, type LinkSupport, type ObjectKey } from '../registry';

const serviceKey = (service: TrapezeService): ObjectKey =>
  keyOf(service.kind === 'duct' ? 'ductRun' : service.kind === 'tray' ? 'containmentRun' : 'run', service.runId);

/** A reference that moves with the copy: an elevation shifts by dz, a slab follows its copy when copied, the others stay. */
function referenceOf(session: CopySession, reference: SupportReference | undefined, mark: string): SupportReference | undefined {
  if (reference === undefined) return undefined;
  if (reference.kind === 'elevation') return { kind: 'elevation', elevationMm: reference.elevationMm + session.transform.dz };
  if (reference.kind === 'slab') {
    const slab = session.mapped.get(reference.slabId);
    if (slab === undefined)
      session.warnings.push(
        `${mark}: it bears on slab ${reference.slabId}, which was not copied; the copy keeps that slab as its reference`,
      );
    return slab === undefined ? reference : { kind: 'slab', slabId: slab };
  }
  return reference;
}

function memberOf(session: CopySession, memberId: string | undefined, mark: string): string | undefined {
  if (memberId === undefined) return undefined;
  const copy = session.mapped.get(memberId);
  if (copy === undefined)
    session.warnings.push(
      `${mark}: its forced member ${memberId} was not copied; the copy takes the steel its rule finds at the new place`,
    );
  return copy;
}

function copySupports(session: CopySession, ids: readonly string[]): string | undefined {
  const source = getSupports(session.source);
  const added: PlacedSupport[] = [];
  for (const id of ids) {
    const support = own(source.supports, id);
    const runId = support === undefined ? undefined : session.mapped.get(support.runId);
    if (support === undefined) continue;
    if (runId === undefined) {
      session.skipped.push({ object: support.mark, kind: 'support', reason: `its run ${support.runId} was not copied` });
      continue;
    }
    const current = getSupports(session.doc);
    const choice = chooseTag(
      session,
      'support',
      support.mark,
      {},
      (tag) => Object.values(current.supports).some((other) => other.mark === tag) || added.some((other) => other.mark === tag),
      (taken) => nextFreeId('HS', taken, { pad: 4 }),
    );
    if ('problem' in choice) return choice.problem;
    const member = memberOf(session, support.memberId, support.mark);
    const reference = referenceOf(session, support.reference, support.mark);
    const { memberId: _member, reference: _reference, ...rest } = support;
    void _member;
    void _reference;
    const copy: PlacedSupport = {
      ...rest,
      id: nextId('hsup'),
      mark: choice.tag,
      runId,
      ...(member === undefined ? {} : { memberId: member }),
      ...(reference === undefined ? {} : { reference }),
    };
    added.push(copy);
    session.mapped.set(support.id, copy.id);
    session.usedTags.add(copy.mark);
    session.newTags.push(copy.mark);
    session.created.push({ kind: 'support', from: support.id, id: copy.id, tag: copy.mark });
  }
  if (added.length === 0) return undefined;
  const current = getSupports(session.doc);
  session.doc = withSupports(session.doc, {
    ...current,
    supports: { ...current.supports, ...Object.fromEntries(added.map((support) => [support.id, support])) },
    supportOrder: [...current.supportOrder, ...added.map((support) => support.id)],
  });
  return undefined;
}

function copyTrapezes(session: CopySession, ids: readonly string[]): string | undefined {
  const source = getSupports(session.source);
  const added: PlacedTrapeze[] = [];
  for (const id of ids) {
    const trapeze = own(source.trapezes, id);
    if (trapeze === undefined) continue;
    const services = trapeze.services.map((service) => ({ service, runId: session.mapped.get(service.runId) }));
    if (services.some((item) => item.runId === undefined)) {
      session.skipped.push({ object: trapeze.mark, kind: 'trapeze', reason: 'a service it carries was not copied' });
      continue;
    }
    const current = getSupports(session.doc);
    const choice = chooseTag(
      session,
      'trapeze',
      trapeze.mark,
      {},
      (tag) => Object.values(current.trapezes).some((other) => other.mark === tag) || added.some((other) => other.mark === tag),
      (taken) => nextFreeId('TZ', taken, { pad: 4 }),
    );
    if ('problem' in choice) return choice.problem;
    const member = memberOf(session, trapeze.memberId, trapeze.mark);
    const reference = referenceOf(session, trapeze.reference, trapeze.mark);
    const { memberId: _member, reference: _reference, ...rest } = trapeze;
    void _member;
    void _reference;
    const copy: PlacedTrapeze = {
      ...rest,
      id: nextId('htrp'),
      mark: choice.tag,
      services: services.map((item) => ({ ...item.service, runId: item.runId as string })),
      ...(member === undefined ? {} : { memberId: member }),
      ...(reference === undefined ? {} : { reference }),
    };
    added.push(copy);
    session.mapped.set(trapeze.id, copy.id);
    session.usedTags.add(copy.mark);
    session.newTags.push(copy.mark);
    session.created.push({ kind: 'trapeze', from: trapeze.id, id: copy.id, tag: copy.mark });
  }
  if (added.length === 0) return undefined;
  const current = getSupports(session.doc);
  session.doc = withSupports(session.doc, {
    ...current,
    trapezes: { ...current.trapezes, ...Object.fromEntries(added.map((item) => [item.id, item])) },
    trapezeOrder: [...current.trapezeOrder, ...added.map((item) => item.id)],
  });
  return undefined;
}

const claimBy =
  (kind: string, pick: (doc: CadDocument) => ReadonlyArray<{ id: string; mark: string }>) =>
  (doc: CadDocument, reference: string): ObjectKey[] =>
    pick(doc)
      .filter((item) => item.id === reference || item.mark === reference)
      .map((item) => keyOf(kind, item.id));

const supportSignature = (support: PlacedSupport): string =>
  sha256Hex(
    JSON.stringify({
      alongMm: support.alongMm,
      assemblyId: support.assemblyId ?? null,
      byRule: support.byRule,
      reference: support.reference ?? null,
    }),
  );

const supportLink: LinkSupport = {
  exists: (doc, id) => own(getSupports(doc).supports, id) !== undefined,
  signature: (doc, id) => {
    const support = own(getSupports(doc).supports, id);
    return support === undefined ? undefined : supportSignature(support);
  },
  resync(doc, sourceId, replicaId, transform) {
    const slice = getSupports(doc);
    const source = own(slice.supports, sourceId);
    const replica = own(slice.supports, replicaId);
    if (source === undefined || replica === undefined) return doc;
    const { assemblyId: _assembly, reference: _reference, ...rest } = replica;
    void _assembly;
    void _reference;
    const reference: SupportReference | undefined =
      source.reference?.kind === 'elevation'
        ? { kind: 'elevation', elevationMm: source.reference.elevationMm + transform.dz }
        : source.reference;
    const synced: PlacedSupport = {
      ...rest,
      alongMm: source.alongMm,
      byRule: source.byRule,
      ...(source.assemblyId === undefined ? {} : { assemblyId: source.assemblyId }),
      ...(reference === undefined ? {} : { reference }),
    };
    return withSupports(doc, { ...slice, supports: { ...slice.supports, [replicaId]: synced } });
  },
};

export const supportCopy: CopyBehaviour = {
  link: supportLink,
  kind: 'support',
  order: 50,
  roots: (doc) => getSupports(doc).supportOrder.map((id) => keyOf('support', id)),
  claim: claimBy('support', (doc) => ownValues(getSupports(doc).supports, getSupports(doc).supportOrder)),
  expand(doc, set): ObjectKey[] {
    const slice = getSupports(doc);
    return ownValues(slice.supports, slice.supportOrder)
      .filter((support) => set.has(keyOf('run', support.runId)))
      .map((support) => keyOf('support', support.id));
  },
  nodeIds: (_doc, id) => [id],
  tagOf: (doc, id) => own(getSupports(doc).supports, id)?.mark,
  copy: copySupports,
};

export const trapezeCopy: CopyBehaviour = {
  kind: 'trapeze',
  order: 55,
  roots: (doc) => getSupports(doc).trapezeOrder.map((id) => keyOf('trapeze', id)),
  claim: claimBy('trapeze', (doc) => ownValues(getSupports(doc).trapezes, getSupports(doc).trapezeOrder)),
  expand(doc, set): ObjectKey[] {
    const slice = getSupports(doc);
    return ownValues(slice.trapezes, slice.trapezeOrder)
      .filter((trapeze) => trapeze.services.length > 0 && trapeze.services.every((service) => set.has(serviceKey(service))))
      .map((trapeze) => keyOf('trapeze', trapeze.id));
  },
  nodeIds: (_doc, id) => [id],
  tagOf: (doc, id) => own(getSupports(doc).trapezes, id)?.mark,
  copy: copyTrapezes,
};
