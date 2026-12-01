/** Mesh studies (UNSTRUCTURED_SPEC §4): the `discretization` parameter of create_topology_study and the element regions of set_topology_regions. */

import type { AnalysisCase, FeArtifactPort, FeMeshArtifact } from '@core/model/analysis';
import type { TopologyObjective, TopologyStudy } from '@core/model/topology';
import { z } from '@core/commands/schema';
import { changed } from '@core/commands/noop';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { toMetres } from '@core/model/units';
import type { CadDocument } from '@core/model/types';
import { nextId } from '@lib/id';
import { significantNumber } from '@lib/compactNumber';
import { analysisLengthMetres } from '../shared/defaults';
import { fetchArtifact } from '../shared/trust';
import { defaultSettings, TOP_MESH_DOF_CAP } from './defaults';
import { isMeshRefusal, medianEdge, meshDomainOf, type MeshDomain } from './meshDomain';
import { unitMismatch } from './meshMath';
import { meshRegionMasks } from './meshRegions';
import { withStudy, type MeshStudy } from './model';

export const discretizationSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('voxel').describe('Voxel grid of `voxel` document length units (same as the top-level `voxel`).'),
      voxel: z.number().describe('Grid spacing in document length units, > 0.'),
    }),
    z.object({
      kind: z
        .literal('mesh')
        .describe(
          "One design variable per element of the 05 tetrahedral mesh (C3D4 / C3D10) of the analysis: a curved boundary is the mesher's, loads and supports are the 05 sets. 3D only; symmetry (mirrored-element pairing: refused with TOP_SYMMETRY_UNPAIRED unless the mesh and the loads, supports and regions are mirror-symmetric, which llull's meshes generally are not: use a voxel study for symmetry) and extrusion (approximate column binning) are enforced in the solve; displacement constraints are not available (use a voxel study for them); gravity needs optimizer mma.",
        ),
      meshHash: z
        .string()
        .optional()
        .describe(
          "sha256 of the mesh artifact (the meshHash of the analysis summary). Default: the analysis's current mesh (run fea_mesh first).",
        ),
      depthLayers: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          'Element layers added around the elements that have a face on a target region (keep-in / keep-out `target`), at least 1; a layer adds the elements that share a corner node. Default 1.',
        ),
    }),
  ])
  .describe(
    'How the design domain is discretised: { kind: "voxel", voxel } (same as `voxel`) or { kind: "mesh", meshHash?, depthLayers? } for an unstructured study on the current 05 mesh (3D only; the mesh must hold C3D4 or C3D10 elements for every part).',
  );

/**
 * The discretization a create_topology_study request asks for (the grid spacing of a voxel study), or the message that refuses its `voxel` / `discretization`.
 */
export function voxelInput(params: {
  readonly voxel?: number | undefined;
  readonly discretization?: { readonly kind: 'voxel'; readonly voxel: number } | { readonly kind: 'mesh' } | undefined;
}): { readonly kind: 'voxel'; readonly voxel: number } | { readonly kind: 'mesh' } | { readonly message: string } {
  const { discretization } = params;
  if (discretization?.kind === 'voxel' && params.voxel !== undefined) return { message: 'give voxel or discretization, not both' };
  if (discretization?.kind === 'mesh')
    return params.voxel === undefined ? { kind: 'mesh' } : { message: 'a mesh study has no voxel: omit voxel' };
  const voxel = discretization?.kind === 'voxel' ? discretization.voxel : params.voxel;
  return voxel !== undefined && voxel > 0 && Number.isFinite(voxel)
    ? { kind: 'voxel', voxel }
    : { message: `voxel ${voxel} must be > 0 (give voxel, or discretization voxel / mesh)` };
}

type Fail = (code: string, message: string, ids?: readonly string[], paths?: readonly string[]) => CommandResult;

/** The mesh artifact `hash` from the host store, or the refusal. */
function meshArtifactOf(port: FeArtifactPort | null | undefined, hash: string): FeMeshArtifact | string {
  const fetched = fetchArtifact(port, hash, 'fe_mesh');
  return 'code' in fetched ? fetched.message : fetched.artifact;
}

export interface MeshCreateInput {
  readonly doc: CadDocument;
  readonly ctx: ExecutionContext | undefined;
  readonly params: {
    readonly name: string;
    readonly analysisId: string;
    readonly designDomain: readonly string[];
    readonly dimension: 2 | 3;
    readonly plane?: 'XY' | 'XZ' | 'YZ' | undefined;
    readonly volumeFraction: number;
  };
  readonly discretization: { readonly kind: 'mesh'; readonly meshHash?: string | undefined; readonly depthLayers?: number | undefined };
  readonly analysisCase: AnalysisCase;
  readonly objective: TopologyObjective;
  readonly fail: Fail;
}

/**
 * @failure 2D -> TOP_MESH_UNSUPPORTED; displacement constraints -> TOP_SETUP_INVALID; no mesh in the analysis or the store -> TOP_MESH_MISSING; a hash other
 *   than the analysis's current mesh -> TOP_MESH_STALE; a block that is not C3D4 / C3D10 -> TOP_MESH_UNSUPPORTED; a design entity without a block -> TOP_DOMAIN_INVALID;
 *   DOFs above the cap -> TOP_MESH_TOO_LARGE
 */
export function createMeshStudy(input: MeshCreateInput): CommandResult {
  const { doc, ctx, params, discretization, analysisCase, objective, fail } = input;
  if (params.dimension !== 3)
    return fail('TOP_MESH_UNSUPPORTED', 'a mesh study is 3D: a 2D (plane-stress) study uses the voxel discretization', [], ['dimension']);
  if (objective.kind === 'min_volume' && objective.displacementConstraints !== undefined && objective.displacementConstraints.length > 0)
    return fail(
      'TOP_SETUP_INVALID',
      'displacement constraints are not available on a mesh study: use a voxel study',
      [],
      ['objective.displacementConstraints'],
    );
  const current = analysisCase.meshSummary;
  if (current === undefined || current.verified === false)
    return fail(
      'TOP_MESH_MISSING',
      `analysis '${params.analysisId}' has no verified mesh: run fea_mesh first (set_mesh_controls elementFamily tet)`,
      [params.analysisId],
      ['discretization.meshHash'],
    );
  const meshHash = discretization.meshHash ?? current.meshHash;
  if (current.meshHash !== meshHash)
    return fail(
      'TOP_MESH_STALE',
      `mesh ${meshHash.slice(0, 12)} is not the current mesh ${current.meshHash.slice(0, 12)} of analysis '${params.analysisId}'`,
      [params.analysisId],
      ['discretization.meshHash'],
    );
  const mesh = meshArtifactOf(ctx?.feaArtifacts, meshHash);
  if (typeof mesh === 'string') return fail('TOP_MESH_MISSING', mesh, [params.analysisId], ['discretization.meshHash']);
  const units = unitMismatch(mesh, analysisCase.unitSystem);
  if (units !== null) return fail('TOP_SETUP_INVALID', units, [params.analysisId]);
  const domain = meshDomainOf(mesh, params.designDomain);
  if (isMeshRefusal(domain)) return fail(domain.code, domain.message, domain.ids, ['designDomain']);
  if (domain.nodes.length > TOP_MESH_DOF_CAP)
    return fail('TOP_MESH_TOO_LARGE', `${domain.nodes.length} DOFs exceed the mesh cap of ${TOP_MESH_DOF_CAP}`, [params.analysisId]);
  const lengthFactor = toMetres(doc, 1) / analysisLengthMetres(analysisCase.unitSystem);
  const edge = medianEdge(domain) / lengthFactor;
  const defaults = defaultSettings(edge);
  const study: MeshStudy = {
    id: nextId('ts'),
    name: params.name,
    analysisId: params.analysisId,
    dimension: 3,
    designDomain: [...params.designDomain],
    keepIn: [],
    keepOut: [],
    discretization: { kind: 'mesh', meshHash, depthLayers: discretization.depthLayers ?? 1 },
    volumeFraction: params.volumeFraction,
    objective,
    manufacturing: { symmetry: [] },
    settings: {
      ...(objective.kind === 'min_volume' ? { ...defaults, optimizer: 'mma' as const } : defaults),
      filter: {
        kind: 'sensitivity',
        radius: { value: 1.5 * edge, source: 'UNSTRUCTURED_SPEC D6: 1.5 x the median element edge of the design domain', defaulted: true },
      },
    },
  };
  const goal =
    objective.kind === 'min_volume'
      ? `objective min_volume with compliance <= ${objective.maxCompliance} ${objective.unit} (optimizer mma)`
      : 'objective min_compliance';
  return changed(
    withStudy(doc, study),
    `create_topology_study: ${study.id} '${study.name}' — 3D mesh study on ${meshHash.slice(0, 12)}: ${domain.designCount} design of ${domain.count} ${domain.elementType} elements, ${domain.nodes.length} dofs, median edge ${significantNumber(edge, 4)} ${doc.units}, volume fraction ${study.volumeFraction}, ${goal}; settings at named defaults (filter ${study.settings.filter.kind} radius ${significantNumber(study.settings.filter.radius.value, 4)} ${doc.units} = 1.5 median edges, penal 3, move 0.2, changeTol 0.01, max 300 iterations; protectLoadSupport true); next: set_topology_regions, then topology_solve.`,
    [study.id],
  );
}

/** The mesh domain of a mesh study from the store (stale mesh -> TOP_MESH_STALE, no artifact -> TOP_MESH_MISSING), or the refusal. */
function meshDomainOfStudy(
  doc: CadDocument,
  study: MeshStudy,
  ctx: ExecutionContext | undefined,
  fail: Fail,
): { readonly domain: MeshDomain; readonly lengthFactor: number } | CommandResult {
  const { meshHash } = study.discretization;
  const analysisCase = doc.analysis?.cases[study.analysisId];
  if (analysisCase === undefined) return fail('TOP_ANALYSIS_MISSING', `no analysis '${study.analysisId}'`, [study.analysisId]);
  const current = analysisCase.meshSummary;
  if (current === undefined || current.verified === false || current.meshHash !== meshHash)
    return fail('TOP_MESH_STALE', `the study's mesh ${meshHash.slice(0, 12)} is not the current mesh of analysis '${study.analysisId}'`, [
      study.id,
    ]);
  const mesh = meshArtifactOf(ctx?.feaArtifacts, meshHash);
  if (typeof mesh === 'string') return fail('TOP_MESH_MISSING', mesh, [study.id]);
  const units = unitMismatch(mesh, analysisCase.unitSystem);
  if (units !== null) return fail('TOP_SETUP_INVALID', units, [study.id]);
  const domain = meshDomainOf(mesh, study.designDomain);
  if (isMeshRefusal(domain)) return fail(domain.code, domain.message, domain.ids);
  return { domain, lengthFactor: toMetres(doc, 1) / analysisLengthMetres(analysisCase.unitSystem) };
}

/**
 * set_topology_regions on a mesh study: element masks by centroid; the same refusals as the voxel path (region outside the domain, overlap, keep-in
 * volume at the budget).
 */
export function setMeshRegions(doc: CadDocument, study: MeshStudy, ctx: ExecutionContext | undefined, fail: Fail): CommandResult {
  const resolved = meshDomainOfStudy(doc, study, ctx, fail);
  if ('document' in resolved) return resolved;
  const { domain, lengthFactor } = resolved;
  const masks = (list: 'keepIn' | 'keepOut'): CommandResult | { readonly mask: Uint8Array } => {
    const outcome = meshRegionMasks(doc, domain, lengthFactor, study[list], study.discretization.depthLayers);
    if ('error' in outcome)
      return fail('TOP_REGION_OUTSIDE_DOMAIN', `${list}[${outcome.index}]: ${outcome.error}`, [study.id], [`${list}.${outcome.index}`]);
    const empty = outcome.counts.indexOf(0);
    return empty >= 0
      ? fail('TOP_REGION_OUTSIDE_DOMAIN', `${list}[${empty}] contains no element of the design domain`, [study.id], [`${list}.${empty}`])
      : { mask: outcome.mask };
  };
  const inside = masks('keepIn');
  if ('document' in inside) return inside;
  const outside = masks('keepOut');
  if ('document' in outside) return outside;
  const volume = (mask: Uint8Array): number =>
    mask.reduce((sum, flag, element) => sum + (flag === 1 ? (domain.volumes[element] ?? 0) : 0), 0);
  const overlap = inside.mask.reduce((sum, flag, element) => sum + (flag & (outside.mask[element] ?? 0)), 0);
  if (overlap > 0) return fail('TOP_SETUP_INVALID', `${overlap} element(s) are both keep-in and keep-out`, [study.id]);
  const designVolume = volume(domain.inDesign);
  const budget = study.volumeFraction * designVolume;
  if (volume(inside.mask) >= budget)
    return fail(
      'TOP_KEEPIN_EXCEEDS_BUDGET',
      `the keep-in regions hold ${significantNumber(volume(inside.mask), 6)} of ${significantNumber(designVolume, 6)} (mesh length unit cubed), the budget is ${significantNumber(budget, 6)} (volumeFraction ${study.volumeFraction})`,
      [study.id],
    );
  const count = (mask: Uint8Array): number => mask.reduce((sum, flag) => sum + flag, 0);
  return changed(
    withStudy(doc, study as TopologyStudy),
    `set_topology_regions: ${study.id} — ${study.keepIn.length} keep-in region(s) = ${count(inside.mask)} elements, ${study.keepOut.length} keep-out region(s) = ${count(outside.mask)} elements of ${domain.designCount} design; budget ${significantNumber(budget / designVolume, 4)} of the design volume${study.result === undefined ? '' : '; the recorded result is now stale'}.`,
    [study.id],
  );
}
