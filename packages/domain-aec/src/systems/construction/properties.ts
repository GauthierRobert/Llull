/**
 * Entity properties of the construction plugin (FR-S3P-45, colour rules): `workPackage` (every package whose members name the owning object, its pipe line / HVAC system or the object's id) and
 * `installed` (the object is reported installed, set_installation_progress) on the bodies of installable objects, so a colour rule can paint by package or by progress. Space membership is geometric
 * and left to `work_package_report`. The index is built once per construction slice.
 */

import type { PropertyBag, EntityPropertyProvider } from '@core/model/entityProperties';
import type { CadDocument } from '@core/model/types';
import { buildingElementOf } from '../../building/evaluate/integrity';
import { getPiping } from '../../plant/piping/model';
import { own } from '../shared/own';
import { getHvac } from '../hvac/model';
import { getConstruction, packagesOf, type ConstructionSlice } from './model';

interface Index {
  readonly byObject: ReadonlyMap<string, readonly string[]>;
  readonly bySystem: ReadonlyMap<string, readonly string[]>;
  readonly installed: ReadonlySet<string>;
}

const indexes = new WeakMap<ConstructionSlice, Index>();

function indexOf(slice: ConstructionSlice): Index {
  const known = indexes.get(slice);
  if (known !== undefined) return known;
  const byObject = new Map<string, string[]>();
  const bySystem = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, id: string): void => void map.set(key, [...(map.get(key) ?? []), id]);
  for (const pkg of packagesOf(slice)) {
    for (const object of pkg.members.objectIds ?? []) add(byObject, object, pkg.id);
    for (const system of pkg.members.systems ?? []) add(bySystem, system, pkg.id);
  }
  const built: Index = { byObject, bySystem, installed: new Set(slice.installed ?? []) };
  indexes.set(slice, built);
  return built;
}

/** The ids that stand for the object an entity belongs to: its building element or run, and the pipe line / HVAC system of a run. */
function ownersOf(doc: CadDocument, entityId: string): { objects: string[]; systems: string[] } {
  const element = buildingElementOf(doc, entityId);
  if (element !== null) return { objects: [element], systems: [] };
  const runId = entityId.split('/')[0] as string;
  const line = own(getPiping(doc).runs, runId)?.lineId;
  const system = own(getHvac(doc).runs, runId)?.systemId;
  return { objects: [runId], systems: [line, system].filter((id): id is string => id !== undefined) };
}

/** @invariant pure; {} for an entity of no installable object or when the document has no work package */
export const constructionEntityProperties: EntityPropertyProvider = (doc, entityId): PropertyBag => {
  const slice = getConstruction(doc);
  if (slice.order.length === 0) return {};
  const index = indexOf(slice);
  const { objects, systems } = ownersOf(doc, entityId);
  const packages = [
    ...new Set([...objects.flatMap((id) => index.byObject.get(id) ?? []), ...systems.flatMap((id) => index.bySystem.get(id) ?? [])]),
  ];
  const installed = objects.some((id) => index.installed.has(id));
  if (packages.length === 0 && !installed) return {};
  return { ...(packages.length === 0 ? {} : { workPackage: packages }), installed };
};
