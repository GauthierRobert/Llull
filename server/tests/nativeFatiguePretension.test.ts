/**
 * fatigue_field on a model with a bolt pretension cut, with the real `llull-compute post fatigue` when it is built (cargo build --release in solver/),
 * else skipped with a logged reason. The job holds the mesh nodes plus one extra node per cut copy (nodeCount > mesh nodes); the face of larger DAMAGE
 * (face B: amplitude 45, mean 200) governs the cut node although face A has the larger range (amplitude 50, mean 0), as in
 * tests/unit/cae/fatigue/pretensionFaces.test.ts (SWT 105 vs 50 MPa).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { CadDocument } from '@core/model/types';
import type { FeaHost } from '@protocol/index';
import { isEvaluationFailure } from '@cae/fatigue/evaluate';
import { FIELD_COMPONENTS, FLAG_BITS, governingJobIndex, readFatigueField } from '@cae/fatigue/feField';
import { fatigueFieldReference } from '../../tests/helpers/fatigueFieldOracle';
import { build } from '../../tests/unit/cae/fatigue/pretensionFacesFixture';
import { createFeArtifactStore, type FeArtifactCache } from '../src/fea/artifactStore';
import { createComputeRunner } from '../src/native/computeJob';
import { runFatigueField } from '../src/native/fatigueField';
import { nativeBinaryPath } from '../src/native/nativeBinary';
import { requireTool } from '../../tests/requireTool';

const BINARY = nativeBinaryPath('llull-compute');
if (BINARY === null)
  console.warn('nativeFatiguePretension: llull-compute not built (cargo build --release in solver/): native run skipped');
const native = it.skipIf(requireTool('native:llull-compute', BINARY !== null));

const width = FIELD_COMPONENTS.length;

let dir = '';
let store: FeArtifactCache;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'llull-native-pretension-'));
  store = createFeArtifactStore(dir);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('fatigue_field at a bolt pretension cut', () => {
  native('damages the cut copies as job nodes of their own and the face with more damage governs', async () => {
    const b = build('swt', { low: [50, 0], high: [45, 200] });
    store.put(b.f.mesh);
    store.put(b.results);
    const host = (doc: CadDocument): FeaHost => ({
      getDoc: () => doc,
      applyCommand: (name, params) => {
        const result = execute(doc, name, params, { ...defaultContext(), feaArtifacts: store });
        return { summary: result.summary, affected: result.affected, isError: result.rejected === true, data: result.data };
      },
    });
    expect(b.input.faces.length).toBeGreaterThan(0);
    expect(b.input.job.nodeCount).toBeGreaterThan(b.f.mesh.nodes.length);
    expect(b.input.job.nodeCount).toBe(b.input.nodeIds.length + b.input.faces.length);
    const result = await runFatigueField(b.caseId, {}, host(b.doc), { store, runner: createComputeRunner({}, BINARY) });
    expect(result.isError).toBe(false);
    const field = readFatigueField(store, b.input);
    if (isEvaluationFailure(field)) throw new Error(field.message);
    const reference = fatigueFieldReference(b.input);
    for (const face of b.input.faces) {
      const index = b.input.nodeIds.indexOf(face.node);
      expect(field[index * width + 3] ?? 0).toBeGreaterThanOrEqual(FLAG_BITS.high_face);
      expect(governingJobIndex(b.input, field, index)).toBe(face.jobIndex);
      const native = field[index * width] ?? Number.NaN;
      const oracle = reference[face.jobIndex * width] ?? Number.NaN;
      expect(Math.abs(native - oracle)).toBeLessThanOrEqual(1e-9 * oracle);
    }
  });
});
