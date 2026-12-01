/** Fixtures of the S3D PCF tests (plant 11 S3D M3, SC-S3D-03): the routed pump-to-vessel line with the profile and the spec / size / component tables. */

import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { apply } from '../../../../helpers/commandAssertions';
import { routedPumpToVessel } from '../../piping/rteFixtures';
import { mappingExample, withTable } from './s3dFixtures';

export const SIZES = [2, 3, 4, 6].map((npd) => ({ s3dSpec: '1C0031', npdSystem: 'in', npd }));

type Row = Record<string, string | number | boolean>;

export interface PcfScene {
  readonly doc: CadDocument;
  readonly line: string;
}

/** SC-S3D-03 steps 0-12: the routed line 100-P-1001-CS150 with CS150 -> 1C0031, NPS 2 3 4 6 and the example component rows. */
export function pcfScene(
  options: { profile?: Record<string, unknown>; components?: (rows: Row[]) => Row[]; sizes?: Row[] } = {},
): PcfScene {
  const { doc: routed, line } = routedPumpToVessel();
  let doc = apply(routed, 'set_s3d_profile', { profile: options.profile ?? {} });
  doc = withTable(doc, 'spec', [{ llullSpec: 'CS150', s3dSpec: '1C0031' }]);
  doc = withTable(doc, 'size', options.sizes ?? SIZES);
  const rows = (mappingExample().tables['component']?.rows ?? []) as Row[];
  return { doc: withTable(doc, 'component', options.components === undefined ? rows : options.components(rows)), line };
}

interface PcfFileResult {
  name: string;
  content: string;
  countsByType: Record<string, number>;
  handoff: boolean;
  units: Record<string, string>;
  s3d: {
    spec: string;
    boreValues: string[];
    itemCodeCoverage: string;
    sidecar: { name: string; content: string };
    findings: Array<{ code: string; severity: string; ids: string[] }>;
  };
  selfCheck: { ok: boolean; parseError: string | null; mismatches: string[]; stable: boolean; countsByTypeEqual: boolean };
}

export interface PcfS3dData {
  files: PcfFileResult[];
  s3d: { findings: Array<{ code: string; severity: string; ruleId: string }>; forced: boolean; forceReason: string | null };
}

const exportPcfS3d = (scene: PcfScene, params: Record<string, unknown> = {}): CommandResult =>
  execute(scene.doc, 'export_pcf', { lineIds: [scene.line], profile: 's3d', ...params });

export const pcfData = (scene: PcfScene, params: Record<string, unknown> = {}): PcfS3dData =>
  exportPcfS3d(scene, params).data as PcfS3dData;
