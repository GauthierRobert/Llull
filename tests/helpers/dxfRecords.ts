/** Test reader of an ASCII DXF as raw sections / records / group codes (independent of `parseDxf`, so the writer is checked against the file format). */

export type Pair = readonly [code: number, value: string];

export interface RawRecord {
  readonly type: string;
  readonly codes: readonly Pair[];
}

/** Every [code, value] pair of the file. */
export function pairsOf(dxf: string): Pair[] {
  const lines = dxf.split('\n');
  const pairs: Pair[] = [];
  for (let at = 0; at + 1 < lines.length; at += 2) pairs.push([Number(lines[at]), lines[at + 1] as string]);
  return pairs;
}

/** The records (a group-0 pair and what follows) of section `name`, nested tables included as flat records. */
export function sectionRecords(dxf: string, name: string): RawRecord[] {
  const pairs = pairsOf(dxf);
  const start = pairs.findIndex(([code, value], index) => code === 0 && value === 'SECTION' && pairs[index + 1]?.[1] === name);
  const records: Array<{ type: string; codes: Pair[] }> = [];
  for (let at = start + 2; at < pairs.length; at++) {
    const [code, value] = pairs[at] as Pair;
    if (code === 0 && value === 'ENDSEC') break;
    if (code === 0) records.push({ type: value, codes: [] });
    else records[records.length - 1]?.codes.push([code, value]);
  }
  return records;
}

export const values = (record: RawRecord, code: number): string[] => record.codes.filter(([c]) => c === code).map(([, value]) => value);
export const first = (record: RawRecord, code: number): string | undefined => values(record, code)[0];
export const num = (record: RawRecord, code: number): number => Number(first(record, code));

/** The point of codes (base, base + 10, base + 20). */
export const pointOf = (record: RawRecord, base: number): [number, number, number] => [
  num(record, base),
  num(record, base + 10),
  num(record, base + 20),
];

/** The subclass markers (group 100) in order. */
export const markers = (record: RawRecord): string[] => values(record, 100);

/** Every entity record of the ENTITIES section of the given type. */
export const entitiesOf = (dxf: string, type: string): RawRecord[] =>
  sectionRecords(dxf, 'ENTITIES').filter((record) => record.type === type);

/** The entities of the BLOCKS section between BLOCK `name` and its ENDBLK. */
export function blockEntities(dxf: string, name: string): { begin: RawRecord; end: RawRecord; entities: RawRecord[] } | undefined {
  const records = sectionRecords(dxf, 'BLOCKS');
  const start = records.findIndex((record) => record.type === 'BLOCK' && first(record, 2) === name);
  if (start < 0) return undefined;
  const stop = records.findIndex((record, index) => index > start && record.type === 'ENDBLK');
  return { begin: records[start] as RawRecord, end: records[stop] as RawRecord, entities: records.slice(start + 1, stop) };
}
