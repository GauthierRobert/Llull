/** Report tables embedded in a drawing (FR-S3P-38): rows from the members the drawing shows. Pure; a table is hashed with the drawing, so a change of its rows makes the drawing out of date. */

import type { CadDocument } from '@core/model/types';
import { getElectrical } from '../electrical/model';
import { own } from '../shared/own';
import type { Report } from './model';
import type { Member } from './member';

export interface ReportTable {
  readonly id: Report;
  readonly title: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

const byText = (a: readonly string[], b: readonly string[]): number => (a.join('\u0000') < b.join('\u0000') ? -1 : 1);
const text = (value: string | number | undefined): string => (value === undefined ? '-' : String(value));

/** Rows grouped on `key` with a quantity and the tags. */
function grouped(members: readonly Member[], key: (member: Member) => readonly string[]): string[][] {
  const groups = new Map<string, { cells: readonly string[]; tags: string[] }>();
  for (const member of members) {
    const cells = key(member);
    const id = cells.join('\u0000');
    const group = groups.get(id) ?? { cells, tags: [] };
    group.tags.push(member.object.tag);
    groups.set(id, group);
  }
  return [...groups.values()].map((group) => [...group.cells, String(group.tags.length), group.tags.join(' ')]).sort(byText);
}

function lineList(members: readonly Member[]): string[][] {
  const lines = new Map<string, { spec: string; dn: string; service: string; runs: number }>();
  for (const { object, properties } of members) {
    if (object.kind !== 'pipe_run') continue;
    const number = text(properties['lineNumber'] ?? object.tag);
    const line = lines.get(number) ?? {
      spec: text(properties['spec']),
      dn: text(properties['dn']),
      service: text(properties['service']),
      runs: 0,
    };
    line.runs += 1;
    lines.set(number, line);
  }
  return [...lines.entries()].map(([number, line]) => [number, line.spec, line.dn, line.service, String(line.runs)]).sort(byText);
}

function cableSchedule(doc: CadDocument, members: readonly Member[]): string[][] {
  const electrical = getElectrical(doc);
  const shown = new Set(members.filter((member) => member.object.kind === 'tray_run').map((member) => member.object.id));
  return electrical.cableOrder.flatMap((id) => {
    const cable = own(electrical.cables, id);
    const path = own(electrical.paths, id);
    if (cable === undefined || path === undefined || !path.runIds.some((run) => shown.has(run))) return [];
    const end = (value: { equipment?: string | undefined }): string => value.equipment ?? 'point';
    return [[cable.tag, text(cable.type), String(cable.odMm), end(cable.from), end(cable.to), String(Math.round(path.routedLengthMm))]];
  });
}

const TABLES: Readonly<Record<Report, { title: string; columns: readonly string[] }>> = {
  bom: { title: 'BILL OF MATERIALS', columns: ['KIND', 'DESCRIPTION', 'QTY', 'TAGS'] },
  nozzle_schedule: { title: 'NOZZLE SCHEDULE', columns: ['TAG', 'NOZZLE', 'DN', 'RATING', 'FACING'] },
  line_list: { title: 'LINE LIST', columns: ['LINE', 'SPEC', 'DN', 'SERVICE', 'RUNS'] },
  equipment_list: { title: 'EQUIPMENT LIST', columns: ['TAG', 'NAME', 'WEIGHT KG'] },
  support_bom: { title: 'SUPPORT BOM', columns: ['KIND', 'DESCRIPTION', 'QTY', 'TAGS'] },
  cable_schedule: { title: 'CABLE SCHEDULE', columns: ['CABLE', 'TYPE', 'OD MM', 'FROM', 'TO', 'LENGTH MM'] },
};

/** The requested tables, in request order. */
export function reportTables(doc: CadDocument, members: readonly Member[], reports: readonly Report[]): ReportTable[] {
  return reports.map((id) => {
    const { title, columns } = TABLES[id];
    switch (id) {
      case 'bom':
        return { id, title, columns, rows: grouped(members, (m) => [m.object.kind, text(m.properties['description'] ?? m.object.tag)]) };
      case 'nozzle_schedule':
        return {
          id,
          title,
          columns,
          rows: members.flatMap((m) =>
            m.object.nozzles.map((n) => [m.object.tag, n.mark, n.dn === null ? '-' : String(n.dn), n.rating, n.facing]),
          ),
        };
      case 'line_list':
        return { id, title, columns, rows: lineList(members) };
      case 'equipment_list':
        return {
          id,
          title,
          columns,
          rows: members
            .filter((m) => m.object.kind === 'equipment')
            .map((m) => [m.object.tag, text(m.properties['name']), text(m.properties['weight'])])
            .sort(byText),
        };
      case 'support_bom':
        return {
          id,
          title,
          columns,
          rows: grouped(
            members.filter((m) => m.object.kind === 'support' || m.object.kind === 'pipeSupport'),
            (m) => [m.object.kind, text(m.properties['description'] ?? m.object.tag)],
          ),
        };
      case 'cable_schedule':
        return { id, title, columns, rows: cableSchedule(doc, members) };
    }
  });
}
