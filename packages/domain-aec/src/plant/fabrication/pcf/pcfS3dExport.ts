/**
 * `export_pcf` with the Smart 3D profile, as a stage between the line sources and the file results (plant 11 S3D, TECHNICAL_SPEC §5.2, §5.4, §5.12): maps every
 * line, writes its text, re-reads it with the `import_pcf` parser (L4), runs the piping rules over the written files and applies the export gate.
 * @invariant PCF is a hand-off (handoff: true, S3D-PIP-01); the text of a file is the plain writer's output of the mapped line; two runs give the same bytes
 * @failure no profile -> S3D_PROFILE_MISSING; strictSkey (profile) with a component without SKEY -> ISO_SKEY_MISSING; error findings -> S3D_EXPORT_BLOCKED unless forced
 *   with a reason; a re-parse that disagrees with the writer or an L0 / L4 error -> S3D_SELFCHECK_FAILED (never forceable)
 */

import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { refuseS3d } from '../../interop/s3d/codes';
import type { S3dModel } from '../../interop/s3d/model';
import { exportGate, selfCheckGate, type ForcedRule } from '../../interop/s3d/rules/gate';
import type { S3dFinding, S3dRuleView, WrittenFile } from '../../interop/s3d/rules/types';
import { forcedFindings, runS3dChecks, s3dCheckerInstalled } from '../../interop/s3d/view';
import { refuseIso } from '../codes';
import type { PcfLineData } from '../model';
import { missingSkeyIds, networkOf, summarise } from './pcfMap';
import { readPcf } from './pcfRead';
import { mapPcfLine, type S3dPcfLine } from './pcfS3d';
import { writePcfText, type PcfWritten } from './pcfWrite';
import { boreFromMm } from './pcfUnits';

export interface S3dPcfSource {
  readonly data: PcfLineData;
  /** Line id (routed line id, PCF line number, legacy line number) and PIPELINE-REFERENCE. */
  readonly id: string;
  readonly stem: string;
  readonly catalogueKeys: ReadonlyMap<string, string>;
}

export interface S3dPcfSelfCheck {
  readonly ok: boolean;
  readonly parseError: string | null;
  readonly mismatches: readonly string[];
  readonly stable: boolean;
  readonly countsByTypeEqual: boolean;
}

export interface S3dPcfFile {
  readonly line: S3dPcfLine;
  readonly written: PcfWritten;
  readonly selfCheck: S3dPcfSelfCheck;
  readonly findings: readonly S3dFinding[];
}

export interface S3dPcfStage {
  readonly files: readonly S3dPcfFile[];
  readonly findings: readonly S3dFinding[];
  readonly forced: boolean;
  readonly forceReason: string | null;
  readonly forcedRules: readonly ForcedRule[];
}

export interface S3dPcfOptions {
  readonly includeMaterials: boolean;
  readonly force: boolean | undefined;
  readonly forceReason: string | undefined;
  readonly stressModelUsed: boolean;
  /** Ids and keys of the exported lines (the rule scope). */
  readonly scope: ReadonlySet<string>;
  /** The caller's `confirmExportControlled` (S3D-GEN-09). */
  readonly confirm: unknown;
}

const COMMAND = 'export_pcf';

const countIn = (counts: Readonly<Record<string, number>>, type: string): number =>
  Object.hasOwn(counts, type) ? (counts[type] as number) : 0;

const countsOf = (data: PcfLineData): Record<string, number> => ({ ...summarise(networkOf(data).components).countsByType });

/** L4: the written text re-read with the `import_pcf` parser against what the writer wrote. */
function selfCheck(line: S3dPcfLine, text: string, again: string, units: S3dPcfLine['units']): S3dPcfSelfCheck {
  const read = readPcf(text);
  if (!read.ok) {
    const parseError = `${read.code}: ${read.message}`;
    return { ok: false, parseError, mismatches: [], stable: text === again, countsByTypeEqual: false };
  }
  const mismatches: string[] = [];
  const written = countsOf(line.data);
  const found = countsOf(read.file);
  const types = [...new Set([...Object.keys(written), ...Object.keys(found)])].sort();
  const differing = types.filter((type) => countIn(written, type) !== countIn(found, type));
  for (const type of differing) mismatches.push(`${type}: written ${countIn(written, type)}, read ${countIn(found, type)}`);
  if (read.file.lineId !== line.data.lineId) mismatches.push(`PIPELINE-REFERENCE: written ${line.data.lineId}, read ${read.file.lineId}`);
  if (read.file.attributes['PIPING-SPEC'] !== line.spec)
    mismatches.push(`PIPING-SPEC: written ${line.spec}, read ${String(read.file.attributes['PIPING-SPEC'])}`);
  const bores = [
    ...new Set(read.file.components.flatMap((component) => [...component.ends, ...(component.branch ? [component.branch] : [])])),
  ].map((point) => String(boreFromMm(point.boreMm, units.bore)));
  const readBores = [...new Set(bores)].sort((a, b) => Number(a) - Number(b));
  if (readBores.join(' ') !== line.boreValues.join(' '))
    mismatches.push(`bores: written ${line.boreValues.join(', ')}, read ${readBores.join(', ')}`);
  const coded = (data: PcfLineData): number => data.components.filter((component) => component.itemCode !== undefined).length;
  if (coded(read.file) !== coded(line.data))
    mismatches.push(`ITEM-CODE: written on ${coded(line.data)} component(s), read on ${coded(read.file)}`);
  const stable = text === again;
  return { ok: mismatches.length === 0 && stable, parseError: null, mismatches, stable, countsByTypeEqual: differing.length === 0 };
}

/** The S3D_SELFCHECK_FAILED refusal: the rule findings when the rules saw it, else the writer's own re-parse disagreement. */
function selfCheckRefusal(doc: CadDocument, failed: ReturnType<typeof selfCheckGate>, checks: readonly S3dPcfSelfCheck[]): CommandResult {
  const reasons = checks.flatMap((check) => (check.parseError === null ? check.mismatches : [check.parseError]));
  const message = failed === null ? `the written PCF failed the self-check: ${reasons.join('; ')}` : failed.message;
  const detail = { ruleIds: failed === null ? [] : failed.ruleIds, findings: failed === null ? [] : failed.findings, selfChecks: checks };
  return refuseS3d(doc, COMMAND, 'S3D_SELFCHECK_FAILED', message, [], ['pcf'], detail);
}

export type S3dPcfOutcome = { readonly ok: true; readonly stage: S3dPcfStage } | { readonly ok: false; readonly refusal: CommandResult };

export function s3dPcfStage(doc: CadDocument, s3d: S3dModel, sources: readonly S3dPcfSource[], options: S3dPcfOptions): S3dPcfOutcome {
  if (!s3dCheckerInstalled())
    return {
      ok: false,
      refusal: refuseS3d(doc, COMMAND, 'S3D_PARAM_INVALID', 's3d-interop plugin not installed: the S3D rules cannot run', [], ['profile']),
    };
  const lines = sources.map((source) => mapPcfLine({ data: source.data, stem: source.stem, catalogueKeys: source.catalogueKeys, s3d }));
  if (s3d.profile.pcf.strictSkey) {
    const missing = lines.flatMap((line) => missingSkeyIds(line.data.components));
    if (missing.length > 0)
      return {
        ok: false,
        refusal: refuseIso(
          doc,
          COMMAND,
          'ISO_SKEY_MISSING',
          `${missing.length} component(s) have no confirmed SKEY (profile.pcf.strictSkey)`,
          missing,
          ['profile.pcf.strictSkey'],
        ),
      };
  }
  const writeOptions = (line: S3dPcfLine): { units: S3dPcfLine['units']; includeMaterials: boolean } => ({
    units: line.units,
    includeMaterials: options.includeMaterials,
  });
  const written = lines.map((line) => writePcfText(line.data, writeOptions(line)));
  const checks = lines.map((line, index) =>
    selfCheck(line, (written[index] as PcfWritten).content, writePcfText(line.data, writeOptions(line)).content, line.units),
  );
  const writtenFiles: WrittenFile[] = lines.map((line, index) => ({
    name: `${(sources[index] as S3dPcfSource).stem}.pcf`,
    route: 'piping',
    format: 'pcf',
    content: (written[index] as PcfWritten).content,
    selfCheck: {
      parseError: (checks[index] as S3dPcfSelfCheck).parseError,
      mismatches: (checks[index] as S3dPcfSelfCheck).mismatches,
      stable: (checks[index] as S3dPcfSelfCheck).stable,
    },
    meta: { lineId: line.data.lineId, stressModelUsed: options.stressModelUsed },
  }));
  const view: S3dRuleView = {
    doc,
    s3d,
    routes: ['piping'],
    scope: options.scope,
    written: writtenFiles,
    exportControlConfirmed: options.confirm !== undefined && options.confirm !== false,
  };
  const checked = runS3dChecks(view);
  const failedCheck = checks.find((check) => check.parseError !== null || check.mismatches.length > 0);
  const failed = selfCheckGate(checked);
  if (failed !== null || failedCheck !== undefined) return { ok: false, refusal: selfCheckRefusal(doc, failed, checks) };
  const gate = exportGate(checked, options.force, options.forceReason);
  if (!gate.ok)
    return {
      ok: false,
      refusal: refuseS3d(doc, COMMAND, gate.code, gate.message, [], ['force'], { ruleIds: gate.ruleIds, findings: gate.findings }),
    };
  const findings = [...checked, ...forcedFindings(view, gate.forcedRules)];
  const byPath = new Map<string, number[]>();
  findings.forEach((finding, at) => {
    for (const path of new Set(finding.paths)) {
      const bucket = byPath.get(path);
      if (bucket === undefined) byPath.set(path, [at]);
      else bucket.push(at);
    }
  });
  const files = lines.map((line, index): S3dPcfFile => {
    const wanted = new Set([...(byPath.get(line.data.lineId) ?? []), ...(byPath.get((writtenFiles[index] as WrittenFile).name) ?? [])]);
    return {
      line,
      written: written[index] as PcfWritten,
      selfCheck: checks[index] as S3dPcfSelfCheck,
      findings: [...wanted].sort((a, b) => a - b).map((at) => findings[at] as S3dFinding),
    };
  });
  return {
    ok: true,
    stage: {
      files,
      findings,
      forced: gate.forced,
      forceReason: gate.forced ? (options.forceReason ?? null) : null,
      forcedRules: gate.forcedRules,
    },
  };
}
