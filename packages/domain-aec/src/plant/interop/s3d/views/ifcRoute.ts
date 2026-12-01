/**
 * The reference route of the S3D rules (plant 11 S3D, TECHNICAL_SPEC §5.1): the IFC the exporter wrote (`view.written`), or, for `check_s3d_export`, the
 * IFC4 the profile would write, built in memory with the same writer. The facts are memoised per file / document.
 * @invariant pure; null when there is nothing to write (no levels, no pipe runs, no profile, a schema other than IFC4)
 */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../../building/model';
import { buildIfc } from '../../../../building/exchange/ifcBuild';
import { ifcS3dRun, type IfcS3dRun } from '../../../../building/exchange/ifcS3d';
import { getPiping } from '../../../piping/model';
import type { S3dRuleView, WrittenFile } from '../rules/types';
import { stepFileOfRecords, type StepFile } from '@lib/stepRead';
import { ifcFacts, ifcFactsOf, type IfcFacts } from './ifcParse';

export interface IfcRoute {
  readonly facts: IfcFacts;
  readonly run: IfcS3dRun;
  readonly name: string;
}

const built = new WeakMap<CadDocument, IfcRoute | null>();
const parsed = new WeakMap<WrittenFile, IfcFacts>();

function build(doc: CadDocument, view: S3dRuleView): IfcRoute | null {
  const s3d = view.s3d;
  if (s3d === null || s3d.profile.ifc.schema !== 'IFC4') return null;
  if (getBuilding(doc).levelOrder.length === 0 && getPiping(doc).runOrder.length === 0) return null;
  const run = ifcS3dRun(s3d, getBuilding(doc).project.name);
  const sink = { records: [] as readonly string[] };
  const options = { ports: true, systems: 'line', hierarchy: true, s3d: run } as const;
  const result = buildIfc(doc, '1970-01-01T00:00:00', 'IFC4', options, null, sink);
  return { facts: ifcFactsOf(stepFileOfRecords('IFC4', sink.records)), run, name: result.filename };
}

/** The exporter hands its own parse of the text in `meta.stepFile` (one read per export); else the text is read here. */
function factsOfWritten(file: WrittenFile): IfcFacts {
  const meta = file.meta;
  const step = typeof meta === 'object' && meta !== null && 'stepFile' in meta ? (meta as { stepFile: StepFile }).stepFile : null;
  return step !== null && step.entities instanceof Map ? ifcFactsOf(step) : ifcFacts(file.content);
}

/** The route of a rule view, null when the reference route has nothing to check. */
export function ifcRouteOf(view: S3dRuleView): IfcRoute | null {
  const s3d = view.s3d;
  const file = view.written?.find((candidate) => candidate.format === 'ifc');
  if (s3d === null) return null;
  const run = ifcS3dRun(s3d, getBuilding(view.doc).project.name);
  if (file !== undefined) {
    const facts = parsed.get(file) ?? factsOfWritten(file);
    parsed.set(file, facts);
    return { facts, run, name: file.name };
  }
  if (built.has(view.doc)) return built.get(view.doc) ?? null;
  const route = build(view.doc, view);
  built.set(view.doc, route);
  return route;
}
