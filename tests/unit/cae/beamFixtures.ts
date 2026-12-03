/** Fixtures of the beam tests: a steel bar document with a static analysis, and a mesh built by the beam mesher. */

import { execute } from '@core/commands/registry';
import type { AnalysisCase, FeMeshArtifact } from '@core/model/analysis';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { buildBeamMesh } from '@cae/beam/mesh';
import { meshRequest } from '@cae/hash/meshRequest';

export const must = (doc: CadDocument, command: string, params: Record<string, unknown>): CadDocument => {
  const result = execute(doc, command, params);
  if (result.rejected === true) throw new Error(`${command}: ${result.summary}`);
  return result.document;
};

export interface Bar {
  readonly doc: CadDocument;
  readonly barId: string;
  readonly analysisId: string;
}

/** Steel box 100 x 10 x 20 (min corner at the origin) in a case of `analysisType`; `beam` params are applied through set_part_idealization when given. */
export function barDocument(beam: Record<string, unknown> | null = {}, analysisType = 'static', geometry: 'box' | 'cylinder' = 'box'): Bar {
  let doc = createEmptyDocument();
  const made =
    geometry === 'box'
      ? execute(doc, 'add_box', { size: [100, 10, 20], position: [0, 0, 0], anchor: 'min' })
      : execute(doc, 'add_cylinder', { radius: 5, height: 100, axis: [1, 0, 0], position: [50, 0, 0] });
  const barId = made.affected[0] ?? '';
  doc = must(made.document, 'create_material', { name: 'steel', density: 0.00785 });
  doc = must(doc, 'add_material_model', {
    material: 'steel',
    id: 'elastic',
    model: { kind: 'elastic_isotropic', E: { value: 210, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } },
    basis: 'unspecified',
    source: { citation: 'test' },
  });
  doc = must(doc, 'define_constitutive_set', { material: 'steel', set: { id: 'linear', elastic: 'elastic' }, makeDefault: true });
  doc = must(doc, 'assign_material', { materialName: 'steel', entityIds: [barId] });
  const created = execute(doc, 'create_analysis', { name: 'bar', analysisType });
  const analysisId = created.affected[0] ?? '';
  doc = created.document;
  if (beam !== null) doc = must(doc, 'set_part_idealization', { analysisId, entityId: barId, idealization: 'beam', ...beam });
  return { doc, barId, analysisId };
}

export const caseOf = (doc: CadDocument, analysisId: string): AnalysisCase => {
  const found = doc.analysis?.cases[analysisId];
  if (found === undefined) throw new Error(`no analysis ${analysisId}`);
  return found;
};

/** Clamp at the x = 0 end face, force at the x = 100 end (document units). */
export function supportsAndLoad(doc: CadDocument, analysisId: string, barId: string, load: Record<string, unknown> = {}): CadDocument {
  let next = must(doc, 'add_fea_constraint', {
    analysisId,
    name: 'fix',
    kind: 'fixed',
    target: { entityId: barId, facesNear: [[0, 5, 10]] },
  });
  next = must(next, 'add_fea_load', {
    analysisId,
    name: 'tip',
    kind: 'force',
    vector: [0, -100, 0],
    target: { entityId: barId, facesNear: [[100, 5, 10]] },
    ...load,
  });
  return must(next, 'set_mesh_controls', { analysisId, globalSize: 25, order: 2 });
}

/** `supportsAndLoad` plus a per-length line load (force per unit length along the whole beam, distribution per_length). */
export function lineLoadedBar(bar: Bar): CadDocument {
  return must(supportsAndLoad(bar.doc, bar.analysisId, bar.barId), 'add_fea_load', {
    analysisId: bar.analysisId,
    name: 'line',
    kind: 'force',
    distribution: 'per_length',
    vector: [0, 0, -1],
    target: { entityId: bar.barId, pointsNear: [[0, 5, 10]] },
  });
}

/** The beam mesh of a case (throws on a refusal). */
export function beamMeshOf(doc: CadDocument, analysisId: string): { mesh: FeMeshArtifact; warnings: string[]; notes: string[] } {
  const request = meshRequest(doc, analysisId);
  if ('code' in request) throw new Error(request.message);
  const built = buildBeamMesh(doc, request);
  if ('code' in built) throw new Error(`${built.code}: ${built.message}`);
  return built;
}

/** `.frd` node block text of `nodes` (id, x, y, z) in CalculiX's fixed columns. */
export function frdNodes(nodes: readonly (readonly [number, number, number, number])[]): string {
  const cell = (value: number): string =>
    (value < 0 ? '-' : ' ') +
    Math.abs(value)
      .toExponential(5)
      .replace(/e([+-])(\d+)/, (_m, sign: string, digits: string) => `E${sign}${digits.padStart(2, '0')}`);
  return [
    `    2C${' '.repeat(25)}${nodes.length}                                     1`,
    ...nodes.map(([id, x, y, z]) => ` -1${String(id).padStart(10)}${cell(x)}${cell(y)}${cell(z)}`),
    ' -3',
  ].join('\n');
}
