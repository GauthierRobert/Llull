/**
 * Written PCF files of the S3D rules (plant 11 S3D, TECHNICAL_SPEC §5.12): the text of each file under self-check and its parse by the `import_pcf` reader,
 * memoised per file. A file the reader refuses has `read: null` (the refusal is the L4 `parseError`, S3D-GEN-12).
 */

import { readPcf } from '../../../fabrication/pcf/pcfRead';
import type { PcfLineData } from '../../../fabrication/model';
import type { S3dRuleView, WrittenFile } from '../rules/types';

export interface WrittenPcf {
  readonly file: WrittenFile;
  /** Non-indented keywords of the header, in file order (up to PIPELINE-REFERENCE). */
  readonly header: readonly string[];
  /** `PIPELINE-REFERENCE` records of the text. */
  readonly pipelines: readonly string[];
  readonly hasWeight: boolean;
  readonly read: PcfLineData | null;
}

/** What the writer says about a PCF file: the line it wrote and whether `stressModelId` attributes are in it. */
export interface PcfWrittenMeta {
  readonly lineId?: string;
  readonly stressModelUsed?: boolean;
}

const cache = new WeakMap<WrittenFile, WrittenPcf>();

function parse(file: WrittenFile): WrittenPcf {
  const lines = file.content.split('\n').map((line) => line.replace(/\r$/, ''));
  const header: string[] = [];
  const pipelines: string[] = [];
  let pipelineSeen = false;
  for (const line of lines) {
    if (line === '' || /^\s/.test(line)) continue;
    const key = line.split(/\s+/)[0] as string;
    if (key === 'PIPELINE-REFERENCE') {
      pipelineSeen = true;
      pipelines.push(line.slice(key.length).trim());
    } else if (!pipelineSeen) header.push(key);
  }
  const read = readPcf(file.content);
  return { file, header, pipelines, hasWeight: lines.some((line) => /^\s*WEIGHT\s/.test(line)), read: read.ok ? read.file : null };
}

export const metaOf = (file: WrittenFile): PcfWrittenMeta =>
  typeof file.meta === 'object' && file.meta !== null ? (file.meta as PcfWrittenMeta) : {};

/** The written PCF files of a rule view, parsed. */
export function writtenPcfs(view: S3dRuleView): readonly WrittenPcf[] {
  return (view.written ?? [])
    .filter((file) => file.format === 'pcf')
    .map((file) => {
      const known = cache.get(file) ?? parse(file);
      cache.set(file, known);
      return known;
    });
}
