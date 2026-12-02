/** check_topology items of a mesh study (UNSTRUCTURED_SPEC §6): the mesh, its grading and the set-up the mesh job would refuse. */

import type { FeArtifactPort } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { toMetres } from '@core/model/units';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { item, type Item } from '../fatigue/items';
import { analysisLengthMetres } from '../shared/defaults';
import { caseOf } from '../shared/access';
import { fetchArtifact } from '../shared/trust';
import { REMEDIATION } from './codes';
import { isMeshRefusal, meshDomainOf, medianEdge } from './meshDomain';
import { buildTopologyMeshJob } from './meshJob';
import type { MeshStudy } from './model';

const entry = (code: string, severity: Item['severity'], message: string, ids: readonly string[] = []): Item =>
  item(code, severity, message, REMEDIATION[code] ?? 'see the command description', ids);

/** Largest / smallest design element volume above which the filter radius cannot suit both ends (UNSTRUCTURED_SPEC §6). */
const MESH_GRADING_LIMIT = 1000;

/**
 * Items of the mesh and set-up of `study`.
 * @invariant read-only; `TOP_MESH_STALE` / `TOP_MESH_MISSING` stop the other items (they need the mesh)
 */
export function meshItems(doc: CadDocument, study: MeshStudy, port: FeArtifactPort | null | undefined): Item[] {
  const { meshHash } = study.discretization;
  const analysisCase = caseOf(doc, study.analysisId);
  const current = analysisCase?.meshSummary;
  if (current === undefined || current.verified === false || current.meshHash !== meshHash)
    return [
      entry(
        'TOP_MESH_STALE',
        'error',
        `the study's mesh ${meshHash.slice(0, 12)} is not the current mesh of analysis '${study.analysisId}'`,
        [study.id],
      ),
    ];
  const fetched = fetchArtifact(port, meshHash, 'fe_mesh');
  if ('code' in fetched) return [entry('TOP_MESH_MISSING', 'error', fetched.message, [study.id])];
  const built = buildTopologyMeshJob(doc, study, fetched.artifact);
  const items: Item[] = [];
  if (!built.ok) items.push(entry(built.code, 'error', built.message, built.ids));
  else {
    const { job } = built;
    for (const warning of job.warnings) items.push(entry(warning.code, 'warning', warning.message, [study.id]));
    if (job.material.unverifiedReasons.length > 0)
      items.push(
        entry('TOP_INPUT_UNVERIFIED', 'warning', `material inputs are unverified: ${job.material.unverifiedReasons.join('; ')}`, [
          study.id,
        ]),
      );
  }
  const domain = meshDomainOf(fetched.artifact, study.designDomain);
  if (isMeshRefusal(domain) || analysisCase === undefined) return items;
  const volumes = Array.from(domain.volumes).filter((_, element) => domain.inDesign[element] === 1);
  const ratio = maxOf(volumes) / minOf(volumes);
  if (ratio > MESH_GRADING_LIMIT)
    items.push(
      entry(
        'TOP_MESH_GRADED',
        'warning',
        `the largest design element is ${ratio.toPrecision(3)} times the volume of the smallest (limit ${MESH_GRADING_LIMIT})`,
        [study.id],
      ),
    );
  const edge = medianEdge(domain) / (toMetres(doc, 1) / analysisLengthMetres(analysisCase.unitSystem));
  if (study.settings.filter.radius.value < edge)
    items.push(
      entry(
        'TOP_FILTER_TOO_SMALL',
        'warning',
        `filter radius ${study.settings.filter.radius.value} ${doc.units} is below the median element edge (${edge.toPrecision(4)})`,
        [study.id],
      ),
    );
  return items;
}
