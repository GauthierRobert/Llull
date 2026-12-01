/**
 * Route exporters of the package (plant 11 S3D, TECHNICAL_SPEC §5.11): each route calls its exporter through the command registry with the profile applied and
 * turns the result into package files. A refusal of an exporter is the refusal of the package.
 * @invariant no exporter is imported: every call goes through `lookup(name)` (L10); the exporters re-run their own L0-L4 checks on the file they write
 */

import { canonicalJson } from '@lib/canonicalJson';
import { isRecord } from '@lib/isRecord';
import { sha256Hex } from '@lib/sha256';
import type { CadDocument } from '@core/model/types';
import type { CommandLookup, CommandResult, ExecutionContext } from '@core/commands/types';
import { getBuilding } from '../../../../building/model';
import { readPcf } from '../../../fabrication/pcf/pcfRead';
import { readDexpi } from '../../../pid/dexpi/proteusRead';
import { refuseS3d } from '../codes';
import type { S3dModel } from '../model';
import type { WrittenSelfCheck } from '../rules/types';
import { routedLinesOf, steelMembersOf } from '../views/objects';
import type { ObjectHash } from './changeSet';
import { inFolder, textFile, type PackageFile } from './layout';

export interface RouteInput {
  readonly doc: CadDocument;
  readonly ctx: ExecutionContext | undefined;
  readonly lookup: CommandLookup;
  readonly s3d: S3dModel;
  readonly stem: string;
  readonly scope: string | undefined;
  readonly scopeIds: ReadonlySet<string> | undefined;
  readonly timestamp: string;
  readonly force: boolean | undefined;
  readonly forceReason: string | undefined;
  readonly confirm: unknown;
  readonly dexpiVersion: '1.3' | '2.0';
}

export type RouteOutcome =
  | { readonly ok: true; readonly files: readonly PackageFile[]; readonly objects: readonly ObjectHash[] }
  | { readonly ok: false; readonly result: CommandResult };

const NO_OBJECTS: readonly ObjectHash[] = [];

const forceParams = (input: RouteInput): Record<string, unknown> => ({
  ...(input.force === true ? { force: true } : {}),
  ...(input.forceReason === undefined ? {} : { forceReason: input.forceReason }),
  ...(input.confirm === undefined ? {} : { confirmExportControlled: input.confirm }),
});

type Called = { readonly ok: true; readonly data: Record<string, unknown> } | { readonly ok: false; readonly result: CommandResult };

/** Runs the exporter `name`; a refusal, a missing command or a result without data is a refusal of the package. */
function call(input: RouteInput, name: string, params: Record<string, unknown>): Called {
  const command = input.lookup(name);
  if (command === undefined)
    return {
      ok: false,
      result: refuseS3d(input.doc, 'export_s3d_package', 'S3D_PARAM_INVALID', `${name} is not registered`, [], ['routes']),
    };
  const result = command.run(input.doc, params, input.ctx);
  if (result.rejected === true) return { ok: false, result };
  if (!isRecord(result.data))
    return {
      ok: false,
      result: refuseS3d(input.doc, 'export_s3d_package', 'S3D_ROUTE_EMPTY', `${name} wrote nothing: ${result.summary}`, [], ['routes']),
    };
  return { ok: true, data: result.data };
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const CLEAN: WrittenSelfCheck = { parseError: null, mismatches: [], stable: true };

function checkOf(value: unknown): WrittenSelfCheck {
  if (!isRecord(value)) return CLEAN;
  const mismatches = Array.isArray(value['mismatches']) ? value['mismatches'].map(String) : [];
  return {
    parseError: typeof value['parseError'] === 'string' ? value['parseError'] : null,
    mismatches,
    stable: value['stable'] !== false,
  };
}

/** The reference model: `export_ifc` with profile s3d. */
export function referenceRoute(input: RouteInput): RouteOutcome {
  const called = call(input, 'export_ifc', {
    profile: 's3d',
    timestamp: input.timestamp,
    ...(input.scope === undefined ? {} : { plant: { scope: input.scope } }),
    ...forceParams(input),
  });
  if (!called.ok) return called;
  const s3d = called.data['s3d'];
  const file = textFile(inFolder('reference', `${input.stem}.ifc`), 'reference', 'ifc', text(called.data['ifc']), {
    schema: text(called.data['schema']),
    selfCheck: checkOf(isRecord(s3d) ? s3d['selfCheck'] : undefined),
  });
  return { ok: true, files: [file], objects: NO_OBJECTS };
}

const STEEL_FILES = {
  cis2: { command: 'export_cis2', suffix: 'cis2.stp', format: 'cis2', content: 'step', schema: 'STRUCTURAL_FRAME_SCHEMA' },
  sdnf: { command: 'export_sdnf', suffix: 'sdnf', format: 'sdnf', content: 'text', schema: 'SDNF 3.0' },
} as const;

/** The steel files of the profile's routes (CIS/2 and / or SDNF) and the member objects. */
export function steelRoute(input: RouteInput): RouteOutcome {
  const files: PackageFile[] = [];
  for (const route of input.s3d.profile.steel.routes) {
    const spec = STEEL_FILES[route];
    const name = `${input.stem}.${spec.suffix}`;
    const called = call(input, spec.command, {
      timestamp: input.timestamp,
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      ...(route === 'cis2' ? { fileName: name } : {}),
      ...forceParams(input),
    });
    if (!called.ok) return called;
    const selfCheck = called.data['selfCheck'];
    const ok = isRecord(selfCheck) && selfCheck['ok'] === true;
    files.push(
      textFile(inFolder('steel', name), 'steel', spec.format, text(called.data[spec.content]), {
        schema: spec.schema,
        selfCheck: ok ? CLEAN : { parseError: 'the exporter reported a failed self-check', mismatches: [], stable: false },
        meta: { memberCount: called.data['memberCount'], unitDeclared: true },
      }),
    );
  }
  const objects = steelMembersOf(input.doc, input.scopeIds).map((member) => ({
    key: `steel/${member.id}`,
    sha256: sha256Hex(canonicalJson(member)),
  }));
  return { ok: true, files, objects };
}

/** Line ids and legacy line numbers in scope (`export_pcf` lineIds); undefined = every line. */
function pipingLineIds(input: RouteInput): string[] | undefined {
  if (input.scopeIds === undefined) return undefined;
  const routed = routedLinesOf(input.doc, input.scopeIds).map((line) => line.id);
  const legacy = Object.values(getBuilding(input.doc).elements).flatMap((element) =>
    element.category === 'pipe' && element.line !== undefined && input.scopeIds?.has(element.id) === true ? [element.line] : [],
  );
  return [...new Set([...routed, ...legacy])];
}

/** The PCF files (profile s3d) with their sidecar maps and the line objects. */
export function pipingRoute(input: RouteInput): RouteOutcome {
  const lineIds = pipingLineIds(input);
  const called = call(input, 'export_pcf', { profile: 's3d', ...(lineIds === undefined ? {} : { lineIds }), ...forceParams(input) });
  if (!called.ok) return called;
  const files: PackageFile[] = [];
  const objects: ObjectHash[] = [];
  for (const entry of Array.isArray(called.data['files']) ? called.data['files'].filter(isRecord) : []) {
    const name = text(entry['name']);
    const pcf = readPcf(text(entry['content']));
    files.push(
      textFile(inFolder('piping', name), 'piping', 'pcf', text(entry['content']), {
        selfCheck: checkOf(entry['selfCheck']),
        meta: { lineId: pcf.ok ? pcf.file.lineId : name.replace(/\.pcf$/, ''), stressModelUsed: false },
      }),
    );
    objects.push({ key: `piping/${name.replace(/\.pcf$/, '')}`, sha256: sha256Hex(text(entry['content'])) });
    const s3d = entry['s3d'];
    const sidecar = isRecord(s3d) ? s3d['sidecar'] : undefined;
    if (isRecord(sidecar)) files.push(textFile(inFolder('piping', text(sidecar['name'])), 'piping', 'csv', text(sidecar['content'])));
  }
  return { ok: true, files, objects };
}

/** The DEXPI file of the P&ID route, re-read with the DEXPI reader (equipment and nozzle counts against the writer's). */
export function pidRoute(input: RouteInput): RouteOutcome {
  const called = call(input, 'export_dexpi', {
    version: input.dexpiVersion,
    ...(input.confirm === undefined ? {} : { confirmExportControlled: input.confirm }),
  });
  if (!called.ok) return called;
  const content = text(called.data['text']);
  const read = readDexpi(content, 'selfcheck', input.dexpiVersion);
  const mismatches: string[] = [];
  if (read.ok && isRecord(called.data['counts'])) {
    const counts = called.data['counts'];
    const items = Object.values(read.items);
    for (const [kind, key] of [
      ['equipment', 'equipmentAll'],
      ['nozzle', 'nozzles'],
    ] as const) {
      const found = items.filter((item) => item.kind === kind).length;
      if (found !== counts[key]) mismatches.push(`${key}: written ${String(counts[key])}, read ${found}`);
    }
  }
  const file = textFile(inFolder('pid', `${input.stem}.dexpi.xml`), 'pid', 'dexpi', content, {
    schema: `DEXPI ${input.dexpiVersion}`,
    selfCheck: { parseError: read.ok ? null : `${read.code}: ${read.message}`, mismatches, stable: true },
  });
  return { ok: true, files: [file], objects: NO_OBJECTS };
}

/** The handover registers of `export_handover` (generic or the unverified CFIHOS-like profile), under `registers/`. */
export function registersRoute(input: RouteInput, profile: 'generic' | 'cfihos-subset'): RouteOutcome {
  const called = call(input, 'export_handover', {
    profile,
    ...(input.scope === undefined ? {} : { hierarchy: input.scope }),
    ...(input.confirm === undefined ? {} : { confirmExportControlled: input.confirm }),
  });
  if (!called.ok) return called;
  const files = (Array.isArray(called.data['files']) ? called.data['files'].filter(isRecord) : []).map((entry) =>
    textFile(
      inFolder('registers', text(entry['fileName'])),
      'equipment',
      text(entry['fileName']).endsWith('.json') ? 'json' : 'csv',
      text(entry['content']),
    ),
  );
  return { ok: true, files, objects: NO_OBJECTS };
}
