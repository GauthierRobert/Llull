/** Fixtures of the S3D equipment package tests (plant 11 S3D M5): the documents of SC-S3D-04 / 05 and a scripted XDE kernel context. */

import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { CadDocument } from '@core/model/types';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { apply } from '../../../../helpers/commandAssertions';
import { fakeXdeKernel, type FakeXdeKernel, type XdeFakeSpec } from '../../../../helpers/fakeXdeKernel';
import { loadPlan, runPlan } from './planFixtures';

export interface PackageData {
  files: Array<{
    name: string;
    route: string;
    format: string;
    content?: string;
    base64?: string;
    sha256: string;
    bytes: number;
    rows?: number;
    selfCheck?: { parseError: string | null; mismatches: string[]; stable: boolean };
  }>;
  manifest: Record<string, unknown> & {
    files: Array<{ name: string; route: string; sha256: string; bytes: number }>;
    tables: Array<{ kind: string; unverified: boolean }>;
    forced: boolean;
    forceReason: string | null;
    forcedRules: Array<{ ruleId: string; count: number }>;
    loadOrder: string[];
    unconfirmed: string[];
    objects: Array<{ key: string; sha256: string }>;
    notes?: string[];
    changeSet?: { counts: Record<string, number>; deleted: string[] };
  };
  report: {
    status: string;
    counts: { error: number; warning: number; info: number };
    findings: Array<{ ruleId: string; code: string; severity: string; message: string; ids: string[] }>;
  };
  forced: boolean;
  forceReason: string | null;
  reviewRequired: boolean;
  summaryByRoute: Record<string, { files: number; bytes: number; error: number; warning: number; info: number }>;
  geometry: { written: string[]; skipped: Array<{ tag: string; reason: string }> };
}

export const TIMESTAMP = '2026-11-30T00:00:00';

/** SC-S3D-04 up to and including the mapping imports (the pump P-101, the vessel V-101 and the routed line between them, classified, profile and tables set). */
export const equipmentDocument = (): CadDocument => runPlan(loadPlan('sc-s3d-04-equipment-package.json'), { count: 18 }).document;

/** SC-S3D-05 up to the last mapping import: unclassified equipment and an RTJ / CL600 DN50 nozzle. */
export const negativeDocument = (): CadDocument => runPlan(loadPlan('sc-s3d-05-negative.json'), { count: 15 }).document;

export interface KernelContext {
  readonly ctx: ExecutionContext;
  readonly fake: FakeXdeKernel;
}

export function kernelContext(spec: XdeFakeSpec = {}): KernelContext {
  const fake = fakeXdeKernel(spec);
  return { ctx: { ...defaultContext(), kernel: fake.kernel }, fake };
}

export const noKernelContext = (): ExecutionContext => ({ ...defaultContext(), kernel: null });

export function packageOf(
  doc: CadDocument,
  params: Record<string, unknown> = {},
  ctx: ExecutionContext = noKernelContext(),
): { result: CommandResult; data: PackageData } {
  const result = execute(doc, 'export_s3d_package', { routes: ['equipment', 'reference'], timestamp: TIMESTAMP, ...params }, ctx);
  return { result, data: result.data as PackageData };
}

export const fileOf = (data: PackageData, name: string): PackageData['files'][number] => {
  const found = data.files.find((file) => file.name === name);
  if (found === undefined) throw new Error(`no file ${name} in ${data.files.map((file) => file.name).join(', ')}`);
  return found;
};

export const withProfile = (doc: CadDocument, profile: Record<string, unknown>): CadDocument => apply(doc, 'set_s3d_profile', { profile });
