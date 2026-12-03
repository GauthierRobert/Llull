/** Copy behaviours of records that hang on other objects: steel connections, fireproofing, penetration provisions and Ex ratings. Each is copied only with what it refers to. */

import type { CadDocument } from '@core/model/types';
import { nextId } from '@lib/id';
import { getSteelConnections, steelConnectionsOf, withSteelConnections } from '../../../industrial/connections/assembly/model';
import { fireproofingRecords, getFireproofing, withFireproofing } from '../../../plant/structures/fireproofing/model';
import { getPenetrations, provisionsOf, withPenetrations } from '../../penetrations/model';
import { getSpaces, withSpaces } from '../../spaces/model';
import { own } from '../../shared/own';
import { keyOf, type CopyBehaviour, type ObjectKey } from '../registry';

const hostKey = (set: ReadonlySet<ObjectKey>, id: string): boolean => set.has(keyOf('element', id)) || set.has(keyOf('equipment', id));

export const steelConnectionCopy: CopyBehaviour = {
  kind: 'steelConnection',
  order: 60,
  claim: (doc: CadDocument, reference) =>
    own(getSteelConnections(doc).connections, reference) === undefined ? [] : [keyOf('steelConnection', reference)],
  expand: (doc, set) =>
    steelConnectionsOf(getSteelConnections(doc))
      .filter((connection) => set.has(keyOf('element', connection.memberId)) && set.has(keyOf('element', connection.supportId)))
      .map((connection) => keyOf('steelConnection', connection.id)),
  nodeIds: (_doc, id) => [id],
  copy(session, ids) {
    const slice = getSteelConnections(session.doc);
    const added = ids.flatMap((id) => {
      const connection = own(getSteelConnections(session.source).connections, id);
      const memberId = connection === undefined ? undefined : session.mapped.get(connection.memberId);
      const supportId = connection === undefined ? undefined : session.mapped.get(connection.supportId);
      if (connection === undefined || memberId === undefined || supportId === undefined) return [];
      const copy = { ...connection, id: nextId('steelcon'), memberId, supportId };
      session.mapped.set(id, copy.id);
      session.created.push({ kind: 'steelConnection', from: id, id: copy.id });
      return [copy];
    });
    if (added.length > 0)
      session.doc = withSteelConnections(session.doc, {
        ...slice,
        connections: { ...slice.connections, ...Object.fromEntries(added.map((item) => [item.id, item])) },
        order: [...slice.order, ...added.map((item) => item.id)],
      });
    return undefined;
  },
};

export const fireproofingCopy: CopyBehaviour = {
  kind: 'fireproofing',
  order: 65,
  claim: (doc: CadDocument, reference) =>
    own(getFireproofing(doc).records, reference) === undefined ? [] : [keyOf('fireproofing', reference)],
  expand: (doc, set) =>
    fireproofingRecords(getFireproofing(doc))
      .filter((record) => hostKey(set, record.hostId))
      .map((record) => keyOf('fireproofing', record.id)),
  nodeIds: (_doc, id) => [id],
  copy(session, ids) {
    const slice = getFireproofing(session.doc);
    const added = ids.flatMap((id) => {
      const record = own(getFireproofing(session.source).records, id);
      const hostId = record === undefined ? undefined : session.mapped.get(record.hostId);
      if (record === undefined) return [];
      if (hostId === undefined) {
        session.skipped.push({ object: id, kind: 'fireproofing', reason: `its host ${record.hostId} was not copied` });
        return [];
      }
      const copy = {
        ...record,
        id: nextId('fireproofing'),
        hostId,
        ...(record.zoneTopMm === undefined ? {} : { zoneTopMm: record.zoneTopMm + session.transform.dz }),
      };
      session.mapped.set(id, copy.id);
      session.created.push({ kind: 'fireproofing', from: id, id: copy.id });
      return [copy];
    });
    if (added.length > 0)
      session.doc = withFireproofing(session.doc, {
        ...slice,
        records: { ...slice.records, ...Object.fromEntries(added.map((item) => [item.id, item])) },
        order: [...slice.order, ...added.map((item) => item.id)],
      });
    return undefined;
  },
};

const serviceInSet = (set: ReadonlySet<ObjectKey>, id: string): boolean =>
  ['run', 'ductRun', 'containmentRun', 'element'].some((kind) => set.has(keyOf(kind, id)));

export const provisionCopy: CopyBehaviour = {
  kind: 'provision',
  order: 80,
  claim: (doc: CadDocument, reference) =>
    own(getPenetrations(doc).provisions, reference) === undefined ? [] : [keyOf('provision', reference)],
  expand: (doc, set) =>
    provisionsOf(getPenetrations(doc))
      .filter((provision) => serviceInSet(set, provision.sourceId) && hostKey(set, provision.hostId))
      .map((provision) => keyOf('provision', provision.id)),
  nodeIds: (_doc, id) => [id],
  copy(session, ids) {
    const slice = getPenetrations(session.doc);
    const t = session.transform;
    const added = ids.flatMap((id) => {
      const provision = own(getPenetrations(session.source).provisions, id);
      if (provision === undefined) return [];
      const sourceId = session.mapped.get(provision.sourceId);
      const hostId = session.mapped.get(provision.hostId);
      if (sourceId === undefined || hostId === undefined) {
        session.skipped.push({ object: id, kind: 'provision', reason: 'its service or host was not copied' });
        return [];
      }
      const { realized: _realized, firestop, ...rest } = provision;
      void _realized;
      const ordinal = provision.crossingKey.slice(provision.crossingKey.lastIndexOf('|') + 1);
      const copy = {
        ...rest,
        id: nextId('provision'),
        status: 'requested' as const,
        sourceId,
        hostId,
        crossingKey: `${sourceId}|${hostId}|${ordinal}`,
        point: t.point(provision.point),
        axis: t.direction(provision.axis),
        uAxis: t.direction(provision.uAxis),
        ...(firestop === undefined ? {} : { firestop }),
      };
      session.mapped.set(id, copy.id);
      session.created.push({ kind: 'provision', from: id, id: copy.id });
      return [copy];
    });
    if (added.length > 0)
      session.doc = withPenetrations(session.doc, {
        ...slice,
        provisions: { ...slice.provisions, ...Object.fromEntries(added.map((item) => [item.id, item])) },
        order: [...slice.order, ...added.map((item) => item.id)],
      });
    return undefined;
  },
};

/** Ex ratings keyed on an element id follow the element's copy. */
export const exRatingCopy: CopyBehaviour = {
  kind: 'exRating',
  order: 75,
  claim: () => [],
  expand: (doc, set) =>
    Object.keys(getSpaces(doc).ratings)
      .filter((id) => hostKey(set, id))
      .map((id) => keyOf('exRating', id)),
  copy(session, ids) {
    const slice = getSpaces(session.doc);
    const ratings = { ...slice.ratings };
    for (const id of ids) {
      const copy = session.mapped.get(id);
      const rating = own(getSpaces(session.source).ratings, id);
      if (copy !== undefined && rating !== undefined) ratings[copy] = rating;
    }
    session.doc = withSpaces(session.doc, { ...slice, ratings });
    return undefined;
  },
};
