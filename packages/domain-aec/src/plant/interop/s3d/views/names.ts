/** The names and tags an S3D export writes (plant 11 S3D, S3D-GEN-06 / 07): checked against the profile's name rules. */

import { getBuilding, orderedElements } from '@aec/building/model';
import { getPiping } from '@aec/plant/piping/model';
import { getPlantData } from '@aec/plant/data/model';
import type { CadDocument } from '@core/model/types';
import type { S3dRoute } from '../rules/types';
import { inScope } from './objects';

export interface S3dName {
  /** Model or plant object id the name belongs to (the mapping row's key for a system path segment). */
  readonly id: string;
  readonly text: string;
  /** Routes that write the name. */
  readonly routes: readonly S3dRoute[];
  /** Where to fix it, e.g. `equipment-1.mark`. */
  readonly path: string;
}

const ALL: readonly S3dRoute[] = ['reference', 'steel', 'piping', 'equipment', 'pid'];

/** The S3D system path segments (`Plant\Area\Unit`) of a mapped hierarchy row. */
export const systemPathSegments = (path: string): string[] => path.split('\\');

/** Tags, marks, line numbers and the segments of the mapped S3D system paths, in a stable order. */
export function s3dNames(doc: CadDocument, scope: ReadonlySet<string> | undefined): S3dName[] {
  const names: S3dName[] = [];
  for (const element of orderedElements(getBuilding(doc))) {
    if (!inScope(scope, element.id)) continue;
    if (element.category === 'equipment')
      names.push({ id: element.id, text: element.mark, routes: ['equipment', 'reference', 'pid'], path: `${element.id}.mark` });
    else if (element.category === 'member')
      names.push({ id: element.id, text: element.mark, routes: ['steel', 'reference'], path: `${element.id}.mark` });
  }
  const piping = getPiping(doc);
  for (const id of piping.lineOrder) {
    const line = piping.lines[id];
    if (line !== undefined && inScope(scope, id))
      names.push({ id, text: line.lineNumber, routes: ['piping', 'reference', 'pid'], path: `${id}.lineNumber` });
  }
  const data = getPlantData(doc);
  for (const id of data.objectOrder) {
    const object = data.objects[id];
    if (object !== undefined && inScope(scope, id)) names.push({ id, text: object.tag, routes: ALL, path: `${object.tag}.tag` });
  }
  for (const row of doc.plant?.s3d?.tables.hierarchy?.rows ?? []) {
    const node = String(row['llullNode']);
    for (const segment of systemPathSegments(String(row['s3dSystemPath'] ?? '')))
      names.push({ id: node, text: segment, routes: ALL, path: `hierarchy[${node}].s3dSystemPath` });
  }
  return names;
}
