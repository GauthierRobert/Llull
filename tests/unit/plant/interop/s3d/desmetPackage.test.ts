/**
 * Plant 11 S3D M5: the Desmet-type plant and the pipe rack (production scripts) go through `export_s3d_package` WITHOUT force after an agent-style setup
 * (profile, plant hierarchy and classification, mapping tables authored for the model): no error finding, no forced file, every file's self-check clean.
 * Nothing is written to disk: the files are the command's `data.files`.
 */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../../../../helpers/commandAssertions';
import { extractionIntent } from '../../../../production/scenarios/extractionIntent';
import { pipeRackIntent } from '../../../../production/scenarios/pipeRackIntent';
import { plantScript } from '../../../../production/plant/script';
import type { PlantIntent } from '../../../../production/plant/intent';
import { withTable } from './s3dFixtures';

const PCF_TYPES = ['PIPE', 'ELBOW', 'BEND', 'TEE', 'FLANGE', 'VALVE', 'REDUCER-CONCENTRIC', 'CAP', 'GASKET'];

interface PackageData {
  files: Array<{
    name: string;
    route: string;
    sha256: string;
    bytes: number;
    selfCheck?: { parseError: string | null; mismatches: string[]; stable: boolean };
  }>;
  manifest: {
    loadOrder: string[];
    forced: boolean;
    validation: { status: string; counts: { error: number; warning: number; info: number } };
  };
  report: {
    status: string;
    counts: { error: number; warning: number; info: number };
    findings: Array<{ ruleId: string; severity: string; message: string }>;
  };
  forced: boolean;
  summaryByRoute: Record<string, unknown>;
}

const unique = (values: readonly string[]): string[] => [...new Set(values)].sort();

/** The plant script, then what an agent does: profile, hierarchy, classes, and mapping tables for the names the model uses. */
function desmetDocument(intent: PlantIntent): CadDocument {
  let doc: CadDocument = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  for (const call of plantScript(intent)) {
    const result = execute(doc, call.tool, call.args);
    if (result.rejected !== true) doc = result.document;
  }
  doc = apply(doc, 'set_s3d_profile', { profile: { origin: { offsetM: [512000, 5600000, 100], rotationDeg: 0, mode: 'site_placement' } } });
  doc = apply(doc, 'define_plant_hierarchy', {
    nodes: [
      { code: 'S1', kind: 'site', name: 'Site 1' },
      { code: 'P1', kind: 'plant', name: 'Desmet plant', parent: 'S1' },
      { code: 'A1', kind: 'area', name: 'Area 1', parent: 'P1' },
      { code: 'U10', kind: 'unit', name: 'Extraction', parent: 'A1', properties: { areaNumber: '1' } },
    ],
  });
  doc = apply(doc, 'load_plant_class_library', { library: 'llull-default-process' });
  const elements = Object.values(doc.building?.elements ?? {});
  let seq = 1;
  for (const element of elements)
    if (element.category === 'equipment')
      doc = apply(doc, 'assign_plant_object', {
        target: element.id,
        className: 'Tank',
        hierarchy: 'U10',
        tagFields: { seq: seq++ },
        properties: { Description: element.name, DesignPressure: 1 },
      });
  const members = elements.flatMap((element) => (element.category === 'member' ? [element] : []));
  doc = withTable(
    doc,
    'section',
    unique(members.map((member) => member.profile)).map((name) => ({ llullSection: name, s3dSection: name, standard: 'Euro' })),
  );
  doc = withTable(
    doc,
    'material',
    unique(members.map((member) => member.material)).map((name) => ({ llullGrade: name, s3dMaterial: 'Steel - Carbon', s3dGrade: name })),
  );
  doc = withTable(
    doc,
    'member_type',
    unique(members.map((member) => member.role)).map((role) => ({ llullRole: role, s3dTypeCategory: role, s3dType: role })),
  );
  doc = withTable(
    doc,
    'component',
    PCF_TYPES.map((pcfType) => ({ pcfType, endType: '*', llullKey: '*', s3dShortCode: pcfType, commodityCode: `C-${pcfType}` })),
  );
  doc = withTable(doc, 'equipment_class', [{ llullClass: 'Tank', mode: 'designed' }]);
  doc = withTable(doc, 'hierarchy', [{ llullNode: 'U10', s3dSystemPath: 'Desmet plant\\Area 1\\Extraction' }]);
  return doc;
}

describe.each([
  ['extraction building (Desmet)', extractionIntent, ['reference', 'steel', 'equipment', 'piping']],
  ['pipe rack', pipeRackIntent, ['reference', 'steel', 'piping']],
])('%s through export_s3d_package', (_name, intent, routes) => {
  const doc = desmetDocument(intent);
  const result = execute(doc, 'export_s3d_package', {});
  const data = result.data as PackageData;

  it('exports without force and without an error finding', () => {
    expect(result.rejected, result.summary).toBeUndefined();
    expect(data.forced).toBe(false);
    expect(data.manifest.forced).toBe(false);
    expect(data.report.status).not.toBe('fail');
    expect(data.report.counts.error).toBe(0);
    expect(data.report.findings.filter((finding) => finding.severity === 'error')).toEqual([]);
  });

  it('writes every route of the plant (the routes with objects) in load order', () => {
    expect(data.manifest.validation.status).toBe(data.report.status);
    expect(Object.keys(data.summaryByRoute).sort()).toEqual([...routes].sort());
    expect(data.manifest.loadOrder).toEqual(routes);
    for (const route of routes)
      expect(
        data.files.some((file) => file.route === route),
        route,
      ).toBe(true);
  });

  it('writes every route as in-memory files with a clean self-check, and never touches the document', () => {
    const names = data.files.map((file) => file.name);
    expect(names).toContain('manifest.json');
    expect(names).toContain('validation-report.json');
    for (const file of data.files.filter((entry) => entry.selfCheck !== undefined))
      expect(file.selfCheck, file.name).toEqual({ parseError: null, mismatches: [], stable: true });
    expect(result.document).toBe(doc);
  });
});
