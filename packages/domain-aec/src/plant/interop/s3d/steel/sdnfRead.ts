/**
 * SDNF reader (plant 11 S3D, TECHNICAL_SPEC §5.12): the independent re-parse behind the L0 / L4 checks of `export_sdnf`. Packet order, header
 * member count against the records, line lengths, quote and `#` syntax, and the members of Packet 10.
 * @invariant pure; never throws: every problem is a `syntax` / `errors` entry
 */

import { appendAll } from '@lib/appendAll';
import type { Vec3 } from '@core/model/types';
import { SDNF_MAX_LINE, SDNF_MEMBER_VALUES } from './sdnfWrite';

export interface SdnfMember {
  readonly index: number;
  readonly cardinalPoint: number;
  readonly type: string;
  readonly mark: string;
  readonly section: string;
  readonly grade: string;
  readonly rotation: number;
  readonly orientation: Vec3;
  readonly start: Vec3;
  readonly end: Vec3;
}

export interface SdnfRead {
  /** Packet ids in file order (a repeated id is a repeated packet). */
  readonly packets: readonly string[];
  readonly units: string;
  /** Member count of the Packet 10 header, -1 when absent. */
  readonly headerCount: number;
  readonly members: readonly SdnfMember[];
  readonly maxLineLength: number;
  /** Lines over 132 characters, odd quote counts, `#` inside a quoted value. */
  readonly syntax: readonly string[];
  readonly errors: readonly string[];
}

const TOKEN = /"([^"]*)"|(\S+)/g;

const tokensOf = (line: string): string[] => [...line.matchAll(TOKEN)].map((match) => match[1] ?? match[2] ?? '');

const numberAt = (tokens: readonly string[], at: number): number => Number(tokens[at]);

const vec3At = (tokens: readonly string[], at: number): Vec3 => [numberAt(tokens, at), numberAt(tokens, at + 1), numberAt(tokens, at + 2)];

function memberOf(tokens: readonly string[]): SdnfMember {
  return {
    index: numberAt(tokens, 0),
    cardinalPoint: numberAt(tokens, 1),
    type: tokens[4] ?? '',
    mark: tokens[5] ?? '',
    section: tokens[6] ?? '',
    grade: tokens[7] ?? '',
    rotation: numberAt(tokens, 8),
    orientation: vec3At(tokens, 11),
    start: vec3At(tokens, 14),
    end: vec3At(tokens, 17),
  };
}

export function readSdnf(text: string): SdnfRead {
  const syntax: string[] = [];
  const errors: string[] = [];
  const packets: string[] = [];
  const body: string[] = [];
  let maxLineLength = 0;
  let headerTokens: string[] | null = null;
  let current = '';
  text.split('\n').forEach((raw, lineIndex) => {
    const line = raw.replace(/\r$/, '');
    maxLineLength = Math.max(maxLineLength, line.length);
    const where = `line ${lineIndex + 1}`;
    if (line.length > SDNF_MAX_LINE) syntax.push(`${where} has ${line.length} characters (limit ${SDNF_MAX_LINE})`);
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) return;
    if ([...trimmed].filter((char) => char === '"').length % 2 === 1) syntax.push(`${where} has an unbalanced quote`);
    if (/"[^"]*#[^"]*"/.test(trimmed)) syntax.push(`${where} has a # inside a quoted value`);
    if (/^\d\d$/.test(trimmed)) {
      packets.push(trimmed);
      current = trimmed;
      return;
    }
    if (current === '10') {
      if (headerTokens === null) headerTokens = tokensOf(trimmed);
      else appendAll(body, tokensOf(trimmed));
    }
  });
  const header: string[] = headerTokens ?? [];
  const headerCount = header.length >= 2 ? Number(header[1]) : -1;
  const members: SdnfMember[] = [];
  if (body.length % SDNF_MEMBER_VALUES !== 0) errors.push(`Packet 10 holds ${body.length} values, not a multiple of ${SDNF_MEMBER_VALUES}`);
  for (let at = 0; at + SDNF_MEMBER_VALUES <= body.length; at += SDNF_MEMBER_VALUES)
    members.push(memberOf(body.slice(at, at + SDNF_MEMBER_VALUES)));
  return {
    packets,
    units: header[0] ?? '',
    headerCount: Number.isInteger(headerCount) ? headerCount : -1,
    members,
    maxLineLength,
    syntax,
    errors,
  };
}
