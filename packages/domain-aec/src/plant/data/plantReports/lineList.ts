/** Line list (plant 08 DAT §5.9; whole-plant reports also list the routed lines no plant object stands for, S3P F-01): one row per process line with designation, ends, size, spec, centreline length, bends and design conditions. */

import type { CadDocument } from '@core/model/types';
import { pathOf } from '../hierarchy';
import { naturalCompare } from '../naturalSort';
import { isProcessLine, lineEnds, resolveEnd } from '../lines';
import { getPlantData, type PlantObject } from '../model';
import { lineGeometries, lineGeometryOf } from './lineGeometry';
import { propertyReader } from './propertyColumns';
import { isUnverified } from './scope';
import { unassignedLines } from './unassignedLines';
import { columnOf, type ReportColumn, type ReportRow, type ReportTable } from './types';
import { round6 } from '@lib/compactNumber';

const CONDITIONS: ReadonlyArray<readonly [string, string]> = [
  ['DesignPressure', 'Design pressure'],
  ['DesignTemperature', 'Design temperature'],
  ['OperatingPressure', 'Operating pressure'],
  ['OperatingTemperature', 'Operating temperature'],
  ['TestPressure', 'Test pressure'],
  ['Insulation', 'Insulation'],
];

export function lineList(doc: CadDocument, scoped: readonly PlantObject[], wholePlant: boolean): ReportTable {
  const data = getPlantData(doc);
  const assigned = scoped.filter((object) => isProcessLine(data, object));
  const standIns = wholePlant ? unassignedLines(doc) : [];
  const lines =
    standIns.length === 0
      ? assigned
      : [...assigned, ...standIns].sort((a, b) => naturalCompare(a.tag, b.tag) || naturalCompare(a.id, b.id));
  const geometry = lineGeometries(doc);
  const standInIds = new Set(standIns.map((line) => line.id));
  const readers = CONDITIONS.flatMap(([name, display]) => propertyReader(doc, assigned, name, display) ?? []);
  const columns: ReportColumn[] = [
    columnOf('tag', 'Line number', 'text', null, 'derived'),
    columnOf('className', 'Class', 'text', null, 'derived'),
    columnOf('nominalSize', 'DN', 'integer', null, 'property'),
    columnOf('fluidCode', 'Fluid code', 'text', null, 'property'),
    columnOf('spec', 'Spec', 'text', null, 'property'),
    columnOf('from', 'From', 'text', null, 'property'),
    columnOf('to', 'To', 'text', null, 'property'),
    columnOf('fromStatus', 'From resolved', 'text', null, 'derived'),
    columnOf('toStatus', 'To resolved', 'text', null, 'derived'),
    columnOf('lengthM', 'Length', 'real', 'm', 'geometry'),
    columnOf('straights', 'Straights', 'integer', null, 'geometry'),
    columnOf('bends', 'Bends', 'integer', null, 'geometry'),
    ...readers.map((reader) => reader.column),
    columnOf('hierarchy', 'Hierarchy', 'text', null, 'derived'),
    columnOf('unverified', 'Unverified', 'boolean', null, 'derived'),
    columnOf('id', 'ObjectId', 'text', null, 'derived'),
  ];
  let length = 0;
  let bends = 0;
  const rows = lines.map((line): ReportRow => {
    const ends = lineEnds(doc, line);
    const standIn = standInIds.has(line.id);
    const shape = standIn ? lineGeometryOf(doc, line, []) : geometry.get(line.id);
    length += shape?.lengthM ?? 0;
    bends += shape?.bends ?? 0;
    return {
      tag: line.tag,
      className: standIn ? null : line.className,
      nominalSize: line.properties['nominalSize'] ?? shape?.dn ?? null,
      fluidCode: line.properties['fluidCode'] ?? null,
      spec: line.properties['spec'] ?? null,
      from: ends.from ?? null,
      to: ends.to ?? null,
      fromStatus: resolveEnd(doc, data, standIn ? null : line, ends.from),
      toStatus: resolveEnd(doc, data, standIn ? null : line, ends.to),
      lengthM: shape?.lengthM ?? null,
      straights: shape?.straights ?? null,
      bends: shape?.bends ?? null,
      ...Object.fromEntries(readers.map((reader) => [reader.column.name, reader.read(line)])),
      hierarchy: standIn ? null : pathOf(data, line.hierarchyId),
      unverified: standIn ? false : isUnverified(line),
      id: line.id,
    };
  });
  return {
    columns,
    rows,
    keyColumn: 'tag',
    method: 'centreline',
    totals: { lines: rows.length, lengthM: round6(length), bends },
    defaults: { batteryLimitPattern: data.settings.batteryLimitPattern },
  };
}
