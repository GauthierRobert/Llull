/** Conditions follow their parts (audit U-09): after a command changed an analysed part, targets bound to named faces are put back on those faces. */

import type { AnalysisCase, ThermalSetup } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { FeaTarget } from '@core/model/feaTarget';
import type { GeometryKernel } from '@core/geometry/kernel';
import { followFaces, lostFaceCount } from './faceBinding';

type Follow = (target: FeaTarget) => FeaTarget;

/** `bag` with every record `edit` changed, the same object when none did. */
function mapped<T>(bag: Readonly<Record<string, T>>, edit: (record: T) => T): Readonly<Record<string, T>> {
  const entries = Object.entries(bag).map(([id, record]) => [id, edit(record)] as const);
  return entries.every(([id, record]) => record === bag[id]) ? bag : Object.fromEntries(entries);
}

function withFollowed<T extends { readonly target?: FeaTarget }>(record: T, follow: Follow): T {
  if (record.target === undefined) return record;
  const target = follow(record.target);
  return target === record.target ? record : { ...record, target };
}

function thermalFollowing(thermal: ThermalSetup, follow: Follow): ThermalSetup {
  const bcs = mapped(thermal.bcs, (record) => {
    if (!('target' in record.bc)) return record;
    const bc = withFollowed(record.bc, follow);
    return bc === record.bc ? record : { ...record, bc };
  });
  return bcs === thermal.bcs ? thermal : { ...thermal, bcs };
}

function caseFollowing(study: AnalysisCase, follow: Follow): AnalysisCase {
  const constraints = mapped(study.constraints, (record) => withFollowed(record, follow));
  const loads = mapped(study.loads, (record) => withFollowed(record, follow));
  const thermal = study.thermal === undefined ? undefined : thermalFollowing(study.thermal, follow);
  if (constraints === study.constraints && loads === study.loads && thermal === study.thermal) return study;
  return { ...study, constraints, loads, ...(thermal === undefined ? {} : { thermal }) };
}

/**
 * @invariant pure; only targets on an entity that differs between `previous` and `next` are looked up; `next` itself when nothing moved
 * @failure a face that is gone or split -> its point is kept, or put on the nearest piece, with a WARNING note
 */
export function followParts(
  previous: CadDocument,
  next: CadDocument,
  kernel: GeometryKernel | null = null,
): { readonly document: CadDocument; readonly notes: readonly string[]; readonly affected: readonly string[] } {
  const { analysis } = next;
  if (analysis === undefined || kernel === null || previous.entities === next.entities) return { document: next, notes: [], affected: [] };
  const notes = new Set<string>();
  const follow: Follow = (target) => {
    if (target.faceNames === undefined || next.entities[target.entityId] === previous.entities[target.entityId]) return target;
    if (next.entities[target.entityId] === undefined) return target;
    const followed = followFaces(next, target, kernel);
    if (followed.note !== '') notes.add(followed.note.trim());
    return followed.target;
  };
  const cases = mapped(analysis.cases, (study) => caseFollowing(study, follow));
  const document = cases === analysis.cases ? next : { ...next, analysis: { ...analysis, cases } };
  return { document, notes: [...notes], affected: [] };
}

export interface LostTarget {
  /** Id of the constraint, load or thermal condition. */
  readonly id: string;
  readonly name: string;
  readonly entityId: string;
  readonly count: number;
}

/** Conditions of `study` acting on faces that no longer exist: their points would silently pick whatever face is nearest. */
export function lostTargets(doc: CadDocument, study: AnalysisCase, kernel: GeometryKernel | null): LostTarget[] {
  const targeted = [
    ...Object.values(study.constraints),
    ...Object.values(study.loads),
    ...Object.values(study.thermal?.bcs ?? {}).map(({ id, name, bc }) => ({ id, name, target: 'target' in bc ? bc.target : undefined })),
  ];
  return targeted.flatMap(({ id, name, target }) => {
    const count = target === undefined ? 0 : lostFaceCount(doc, target, kernel);
    return target === undefined || count === 0 ? [] : [{ id, name, entityId: target.entityId, count }];
  });
}

export const lostTargetText = ({ name, entityId, count }: LostTarget): string =>
  `'${name}' acts on ${count === 1 ? 'a face that is' : `${count} faces that are`} no longer on '${entityId}'`;
