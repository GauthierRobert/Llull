/**
 * Reader of an external Smart Electrical / Instrumentation export (cable schedule or instrument index CSV) as reference data. Headers are matched
 * case- and punctuation-insensitively to the llull field names; unknown columns are kept under their normalised header and never compared.
 * @invariant never throws; text only (nothing evaluated); tags unique within the file; rows bounded by MAX_ELECTRICAL_RECORDS
 */

import { readCsv } from '@lib/csvRead';
import { MAX_ELECTRICAL_RECORDS, type ReferenceRow } from '../model';

export const CABLE_FIELDS = ['from', 'to', 'type', 'odMm', 'segregation', 'kgPerM'] as const;
export const INSTRUMENT_FIELDS = ['loop', 'type', 'signal', 'equipment', 'cable'] as const;
export type ReferenceKind = 'cables' | 'instruments';

export const fieldsOf = (kind: ReferenceKind): readonly string[] => (kind === 'cables' ? CABLE_FIELDS : INSTRUMENT_FIELDS);

const ALIASES: Readonly<Record<ReferenceKind, Readonly<Record<string, string>>>> = {
  cables: {
    cabletag: 'tag',
    cablenumber: 'tag',
    cableno: 'tag',
    tag: 'tag',
    from: 'from',
    fromequipment: 'from',
    side1: 'from',
    origin: 'from',
    to: 'to',
    toequipment: 'to',
    side2: 'to',
    destination: 'to',
    type: 'type',
    cabletype: 'type',
    od: 'odMm',
    odmm: 'odMm',
    diameter: 'odMm',
    outsidediameter: 'odMm',
    segregation: 'segregation',
    class: 'segregation',
    segregationclass: 'segregation',
    kgperm: 'kgPerM',
    weight: 'kgPerM',
    weightkgm: 'kgPerM',
  },
  instruments: {
    instrumenttag: 'tag',
    tag: 'tag',
    instrumentnumber: 'tag',
    loop: 'loop',
    loopnumber: 'loop',
    loopno: 'loop',
    type: 'type',
    instrumenttype: 'type',
    signal: 'signal',
    signaltype: 'signal',
    equipment: 'equipment',
    equipmenttag: 'equipment',
    location: 'equipment',
    cable: 'cable',
    cabletag: 'cable',
  },
};

const normal = (header: string): string =>
  header
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

export type ReferenceRead = { readonly ok: true; readonly rows: ReferenceRow[] } | { readonly ok: false; readonly reason: string };

/** The rows of a reference CSV of `kind`, or why it cannot be read. */
export function parseReferenceCsv(text: string, kind: ReferenceKind): ReferenceRead {
  const read = readCsv(text, { maxRows: MAX_ELECTRICAL_RECORDS + 1 });
  if (!read.ok) return { ok: false, reason: `${read.code}: ${read.message} (line ${read.line})` };
  const [head, ...body] = read.rows;
  if (head === undefined) return { ok: false, reason: 'the CSV is empty' };
  const names = head.map((header) => {
    const key = normal(header);
    return ALIASES[kind][key] ?? key;
  });
  const tagColumn = names.indexOf('tag');
  if (tagColumn < 0) return { ok: false, reason: `the header has no tag column (${kind === 'cables' ? 'cable tag' : 'instrument tag'})` };
  if (new Set(names.filter((name) => name !== '')).size !== names.filter((name) => name !== '').length)
    return { ok: false, reason: 'the header names a column twice (after matching aliases)' };
  const rows: ReferenceRow[] = [];
  const seen = new Set<string>();
  for (const [index, cells] of body.entries()) {
    if (cells.every((cell) => cell.trim() === '')) continue;
    const tag = (cells[tagColumn] ?? '').normalize('NFC').trim();
    if (tag === '') return { ok: false, reason: `row ${index + 2}: the tag is empty` };
    if (seen.has(tag)) return { ok: false, reason: `row ${index + 2}: tag ${tag} appears twice` };
    seen.add(tag);
    const attributes: Record<string, string> = {};
    names.forEach((name, column) => {
      const value = (cells[column] ?? '').normalize('NFC').trim();
      if (name !== 'tag' && name !== '' && value !== '') attributes[name] = value;
    });
    rows.push({ tag, attributes });
  }
  if (rows.length === 0) return { ok: false, reason: 'the CSV has no data rows' };
  return { ok: true, rows };
}
