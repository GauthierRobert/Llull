/** Golden package of plant 11 S3D SC-S3D-04 (VC-S3D-18): the manifest and the validation report are pinned as snapshots; a replay of the history gives the same package bytes. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { compactJson } from '../helpers/compactJson';
import { s3dPlans } from './s3dPlans';
import { runPlan } from './runPlan';

interface PackageData {
  files: Array<{ name: string; sha256: string }>;
  manifest: unknown;
  report: unknown;
}

const ctx = { ...defaultContext(), kernel: null };

function exportPackage(doc: Parameters<typeof execute>[0]): PackageData {
  const result = execute(doc, 'export_s3d_package', { routes: ['equipment', 'reference'], timestamp: '2026-11-30T00:00:00' }, ctx);
  expect(result.rejected, result.summary).toBeUndefined();
  return result.data as PackageData;
}

describe('plant_s3d_sc_s3d_04 package', () => {
  const outcome = runPlan(s3dPlans['plant_s3d_sc_s3d_04'] ?? []);
  const built = exportPackage(outcome.document);

  it('builds the document of the plan without a failed step', () => {
    expect(outcome.failedSteps).toEqual([]);
  });

  it('matches the golden manifest and report (file hashes, units, conventions, tables, findings)', async () => {
    await expect(compactJson(built.manifest, 6)).toMatchFileSnapshot('./__snapshots__/plant_s3d_sc_s3d_04_manifest.json');
    await expect(compactJson(built.report, 6)).toMatchFileSnapshot('./__snapshots__/plant_s3d_sc_s3d_04_report.json');
  });

  it('is byte-identical after replay_history of the document (same files, same hashes)', () => {
    const replayed = execute(outcome.document, 'replay_history', {}).document;
    const again = exportPackage(replayed);
    expect(again.files.map((file) => [file.name, file.sha256])).toEqual(built.files.map((file) => [file.name, file.sha256]));
    expect(again.manifest).toEqual(built.manifest);
  });
});
