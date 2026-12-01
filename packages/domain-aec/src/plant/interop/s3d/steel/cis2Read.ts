/**
 * CIS/2 design-model reader on `@lib/stepRead` (plant 11 S3D, TECHNICAL_SPEC §5.12): the independent re-parse behind the L4 self-check of
 * `export_cis2`. Resolves every `#n`, rebuilds the members and counts sections and grades.
 * @invariant pure; never throws: a damaged record is an `errors` entry, a dangling reference is counted in `unresolvedRefs`
 */

import type { Vec3 } from '@core/model/types';
import { readStep, stepReferences, stepString, type StepEntity, type StepValue } from '@lib/stepRead';

export interface Cis2Member {
  readonly id: string;
  readonly mark: string;
  readonly section: string;
  readonly grade: string;
  readonly type: string;
  readonly cardinalPoint: number;
  readonly guid: string;
  readonly start: Vec3;
  readonly end: Vec3;
  readonly axis: Vec3;
  readonly orientation: Vec3;
}

export interface Cis2Read {
  readonly schema: string;
  /** First FILE_DESCRIPTION text, '' when absent. */
  readonly description: string;
  readonly members: readonly Cis2Member[];
  readonly sections: Readonly<Record<string, number>>;
  readonly grades: Readonly<Record<string, number>>;
  readonly unresolvedRefs: number;
  readonly errors: readonly string[];
}

const DESCRIPTION = /FILE_DESCRIPTION\s*\(\s*\(\s*'((?:[^']|'')*)'/;

const refOf = (value: StepValue | undefined): number | null =>
  typeof value === 'string' && value.startsWith('#') && Number.isInteger(Number(value.slice(1))) ? Number(value.slice(1)) : null;

function vec3Of(value: StepValue | undefined): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const numbers = value.map((entry) => (typeof entry === 'string' ? Number(entry) : Number.NaN));
  return numbers.every((entry) => Number.isFinite(entry)) ? [numbers[0] as number, numbers[1] as number, numbers[2] as number] : null;
}

export function readCis2(text: string): Cis2Read {
  const file = readStep(text);
  const errors = [...file.errors];
  const at = (value: StepValue | undefined): StepEntity | undefined => {
    const id = refOf(value);
    return id === null ? undefined : file.entities.get(id);
  };
  let unresolvedRefs = 0;
  const guids = new Map<number, string>();
  for (const entity of file.entities.values()) {
    for (const id of stepReferences(entity.args)) if (!file.entities.has(id)) unresolvedRefs += 1;
    if (entity.type === 'GLOBAL_UNIQUE_ID') {
      const target = refOf(entity.args[0]);
      if (target !== null) guids.set(target, stepString(entity.args[1]));
    }
  }
  const members: Cis2Member[] = [];
  const sections: Record<string, number> = {};
  const grades: Record<string, number> = {};
  for (const entity of file.entities.values()) {
    if (entity.type !== 'ASSEMBLY_DESIGN_STRUCTURAL_MEMBER_LINEAR') continue;
    const part = at(entity.args[0]);
    const frame = at(entity.args[4]);
    const start = at(frame?.args[1]);
    const end = at(entity.args[5]);
    const axis = at(frame?.args[2]);
    const orientation = at(frame?.args[3]);
    const vectors = [start?.args[1], end?.args[1], axis?.args[1], orientation?.args[1]].map(vec3Of);
    if (part === undefined || frame === undefined || vectors.some((vector) => vector === null)) {
      errors.push(`member #${entity.id} is incomplete (part, frame, points or directions missing)`);
      continue;
    }
    const section = stepString(at(part.args[3])?.args[1]);
    const grade = stepString(at(part.args[4])?.args[1]);
    sections[section] = Object.hasOwn(sections, section) ? (sections[section] as number) + 1 : 1;
    grades[grade] = Object.hasOwn(grades, grade) ? (grades[grade] as number) + 1 : 1;
    members.push({
      id: stepString(entity.args[1]),
      mark: stepString(part.args[2]),
      section,
      grade,
      type: stepString(entity.args[2]),
      cardinalPoint: Number(entity.args[3]),
      guid: guids.get(entity.id) ?? '',
      start: vectors[0] as Vec3,
      end: vectors[1] as Vec3,
      axis: vectors[2] as Vec3,
      orientation: vectors[3] as Vec3,
    });
  }
  return {
    schema: file.schema,
    description: DESCRIPTION.exec(text)?.[1]?.replace(/''/g, "'") ?? '',
    members,
    sections,
    grades,
    unresolvedRefs,
    errors,
  };
}
