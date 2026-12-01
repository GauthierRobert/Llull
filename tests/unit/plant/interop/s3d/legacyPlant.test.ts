/** Plant 11 S3D: the Desmet-type plant (grids, levels, slabs, openings, stairs, trays, steel, equipment, legacy pipes and supports) exports through both S3D routes without force. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../../../../helpers/commandAssertions';
import { extractionIntent } from '../../../../production/scenarios/extractionIntent';
import { plantScript } from '../../../../production/plant/script';
import { withTable } from './s3dFixtures';

const PCF_TYPES = ['PIPE', 'ELBOW', 'BEND', 'TEE', 'FLANGE', 'VALVE', 'REDUCER-CONCENTRIC', 'CAP', 'GASKET'];

function plantDocument(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  for (const call of plantScript(extractionIntent)) {
    const result = execute(doc, call.tool, call.args);
    if (result.rejected !== true) doc = result.document;
  }
  doc = apply(doc, 'set_s3d_profile', { profile: { origin: { offsetM: [512000, 5600000, 100], rotationDeg: 0, mode: 'site_placement' } } });
  return withTable(
    doc,
    'component',
    PCF_TYPES.map((pcfType) => ({ pcfType, endType: '*', llullKey: '*', s3dShortCode: pcfType, commodityCode: `C-${pcfType}` })),
  );
}

describe('the Desmet-type plant through the S3D routes', () => {
  const doc = plantDocument();

  it('writes the reference IFC without force and without an error finding', () => {
    const result = execute(doc, 'export_ifc', { profile: 's3d' });
    expect(result.rejected, result.summary).toBeUndefined();
    const s3d = (
      result.data as {
        s3d: { findings: Array<{ severity: string }>; selfCheck: { ok: boolean }; forced: boolean; ifc4x3EntityCount: number };
      }
    ).s3d;
    expect(s3d.findings.filter((finding) => finding.severity === 'error')).toEqual([]);
    expect(s3d).toMatchObject({ forced: false, ifc4x3EntityCount: 0, selfCheck: { ok: true } });
  });

  it('writes the legacy lines as PCF without force: the legacy fittings are a warning, never an error', () => {
    const result = execute(doc, 'export_pcf', { profile: 's3d' });
    expect(result.rejected, result.summary).toBeUndefined();
    const data = result.data as {
      files: Array<{ selfCheck: { ok: boolean }; handoff: boolean }>;
      s3d: { findings: Array<{ code: string; severity: string }>; forced: boolean };
    };
    expect(data.files.length).toBeGreaterThan(0);
    expect(data.files.every((file) => file.handoff && file.selfCheck.ok)).toBe(true);
    expect(data.s3d.forced).toBe(false);
    expect(data.s3d.findings.filter((finding) => finding.severity === 'error')).toEqual([]);
    const legacy = data.s3d.findings.filter((finding) => finding.code === 'S3D_PIP_LEGACY');
    expect(legacy.every((finding) => finding.severity === 'warning')).toBe(true);
  });
});
