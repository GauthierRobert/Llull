/** Resolving the `drawingIds` of the refresh / update / template commands. */

import type { CadDocument } from '@core/model/types';
import { findSpace, getSpaces } from '../../spaces/model';
import { childrenOf, getConstruction, packageOf, type ConstructionSlice } from '../../construction/model';
import { workPackageReport } from '../../construction/report';
import { resolveStyle } from '../styles';
import { findDrawing, drawingsOf, getDrawings, type DrawingRecord } from '../model';

/** The named drawings (ids or names, deduplicated, in the order given), all drawings when none are named, or the first unknown reference. */
export function selectDrawings(
  doc: CadDocument,
  references: readonly string[] | undefined,
): { drawings: DrawingRecord[] } | { unknown: string } {
  const slice = getDrawings(doc);
  if (references === undefined) return { drawings: drawingsOf(slice) };
  const drawings: DrawingRecord[] = [];
  for (const reference of references) {
    const found = findDrawing(slice, reference);
    if (found === undefined) return { unknown: reference };
    if (!drawings.includes(found)) drawings.push(found);
  }
  return { drawings };
}

/** Drawings made for one of `volumes` (space ids or names) and / or with one of `viewStyles`; both absent keeps all. */
export function filterDrawings(
  doc: CadDocument,
  records: readonly DrawingRecord[],
  volumes: readonly string[] | undefined,
  viewStyles: readonly string[] | undefined,
): { drawings: DrawingRecord[] } | { unknownVolume: string } | { unknownStyle: string } {
  const spaces = getSpaces(doc);
  const ids = new Set<string>();
  for (const reference of volumes ?? []) {
    const space = findSpace(spaces, reference);
    if (space === undefined) return { unknownVolume: reference };
    ids.add(space.id);
  }
  const slice = getDrawings(doc);
  for (const style of viewStyles ?? []) if (resolveStyle(slice, style) === undefined) return { unknownStyle: style };
  return {
    drawings: records.filter(
      (record) =>
        (volumes === undefined || (record.source.kind === 'volume' && ids.has(record.source.spaceId))) &&
        (viewStyles === undefined || viewStyles.includes(record.viewStyle)),
    ),
  };
}

const spacesBelow = (slice: ConstructionSlice, id: string): string[] => {
  const pkg = packageOf(slice, id);
  return pkg === undefined
    ? []
    : [...(pkg.members.spaceIds ?? []), ...childrenOf(slice, id).flatMap((child) => spacesBelow(slice, child.id))];
};

/**
 * The drawings of work package `packageId` (id), or null for no such package: volume drawings of a space the package or one below it holds, and query drawings of an object it holds (its own,
 * those of the packages below, those of its systems and of its spaces: the objects of `work_package_report`). Order is the drawing order.
 */
export function drawingsOfPackage(doc: CadDocument, records: readonly DrawingRecord[], packageId: string): DrawingRecord[] | null {
  const slice = getConstruction(doc);
  if (packageOf(slice, packageId) === undefined) return null;
  const spaces = new Set(spacesBelow(slice, packageId).flatMap((reference) => findSpace(getSpaces(doc), reference)?.id ?? []));
  const objects = new Set(workPackageReport(doc, packageId).packages.find((row) => row.id === packageId)?.objectIds ?? []);
  return records.filter((record) =>
    record.source.kind === 'volume' ? spaces.has(record.source.spaceId) : objects.has(record.source.objectId),
  );
}
