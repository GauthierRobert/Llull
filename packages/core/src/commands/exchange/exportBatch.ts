/** export_batch: several exports of one document in one call (read-only composition of the export commands; the files come back as `data.files`). */

import type { CommandResult } from '../types';
import { codedRejection, exportRefusal, report } from '../noop';
import { execute } from '../execute';
import { confirmExportControlled, defineCommand, z } from '../schema';
import { isRecord } from '../../lib/isRecord';
import { appendAll } from '../../lib/appendAll';
import { nonEmptyString } from '../../lib/nonEmptyString';
import type { HumanSignaturePort } from '../../model/analysis';
import type { ExecutionContext } from '../types';
import { isPlainFileName } from './plainFileName';

/** The commands a batch may run, with the extension of the file each writes (glTF is `.glb` when binary). */
const BATCH_COMMANDS = {
  export_stl: '.stl',
  export_obj: '.obj',
  export_3mf: '.3mf',
  export_gltf: '.gltf',
  export_step_ap242: '.stp',
  export_iges: '.igs',
  export_dxf: '.dxf',
  export_svg: '.svg',
} as const;

type BatchCommand = keyof typeof BATCH_COMMANDS;

const MAX_JOBS = 50;
const MAX_PAYLOAD_BYTES = 512 * 1024 * 1024;
const BASE64_KEYS = ['stlBase64', 'base64'] as const;
const TEXT_KEYS = ['text', 'step', 'iges', 'stl', 'dxf', 'svg'] as const;

interface OutFile {
  readonly fileName: string;
  readonly text?: string;
  readonly base64?: string;
}

interface JobReport {
  readonly index: number;
  readonly command: string;
  readonly status: 'exported' | 'failed' | 'skipped';
  readonly fileNames: readonly string[];
  readonly summary: string;
  readonly code?: string;
  /** Id of the human signature that cleared this job's export-control gate, when one did. */
  readonly signatureId?: string;
}

/** The files of one successful job result: its payload (base64 or text) as `fileName`, plus the sibling .mtl of an OBJ. Null when it carries none. */
function jobFiles(command: BatchCommand, data: unknown, fileName: string): OutFile[] | null {
  if (!isRecord(data)) return null;
  const base64 = BASE64_KEYS.map((key) => nonEmptyString(data[key])).find((value) => value !== undefined);
  const text = TEXT_KEYS.map((key) => nonEmptyString(data[key])).find((value) => value !== undefined);
  const main: OutFile | null = base64 !== undefined ? { fileName, base64 } : text !== undefined ? { fileName, text } : null;
  if (main === null) return null;
  const mtl = command === 'export_obj' ? nonEmptyString(data['mtl']) : undefined;
  if (mtl === undefined) return [main];
  const textures = Array.isArray(data['textureFiles']) ? data['textureFiles'].filter(isRecord) : [];
  const textureOut = textures.flatMap((texture) => {
    const name = nonEmptyString(texture['fileName']);
    const bytes = nonEmptyString(texture['base64']);
    return name === undefined || bytes === undefined ? [] : [{ fileName: name, base64: bytes }];
  });
  return [main, { fileName: `${fileName.replace(/\.obj$/i, '')}.mtl`, text: mtl }, ...textureOut];
}

/** The file name of job `index`: its own `fileName`, else `<command without export_>-<n>` + the format extension. */
function nameOf(command: BatchCommand, given: string | undefined, index: number): string {
  return given ?? `${command.replace(/^export_/, '')}-${index + 1}${BATCH_COMMANDS[command]}`;
}

/** A signing port that remembers the id of the last signature that cleared a gate (verified AND spent, or verified on a port without a ledger); null stays null. */
function recordSignatures(port: HumanSignaturePort | null): { port: HumanSignaturePort | null; last: () => string | undefined } {
  let last: string | undefined;
  let pending: string | undefined;
  if (port === null) return { port, last: () => undefined };
  const { spend } = port;
  return {
    port: {
      ...port,
      verify: (signature, payload) => {
        const verified = port.verify(signature, payload);
        pending = verified?.signatureId;
        if (spend === undefined && pending !== undefined) last = pending;
        return verified;
      },
      ...(spend === undefined
        ? {}
        : {
            spend: (signature: unknown, payload: string): boolean => {
              const spent = spend.call(port, signature, payload);
              if (spent) last = pending;
              return spent;
            },
          }),
    },
    last: () => last,
  };
}

const jobSchema = z.object({
  command: z
    .enum(Object.keys(BATCH_COMMANDS) as [BatchCommand, ...BatchCommand[]])
    .describe(
      'The export command to run: export_stl, export_obj, export_3mf, export_gltf, export_step_ap242, export_iges, export_dxf or export_svg.',
    ),
  params: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "The params of that command, exactly as you would pass them to it (validated by it): entityIds / ids to export a subset, useSelection:true for the current selection, format, upAxis, schema, …. Omit for its defaults. An export_obj job's mtlName is ignored: the material library is always named after the job file (<name>.mtl) so the OBJ's mtllib line points at the file the batch returns.",
    ),
  fileName: z
    .string()
    .optional()
    .describe(
      'Output file name with extension, e.g. "bracket.stl" (letters, digits, "_", "-", "."; no folders; unique in the batch). Default "<format>-<job number><extension>", e.g. "stl-1.stl". An export_obj also writes "<name without .obj>.mtl" (and its texture images) beside it; export_gltf with params.binary:true should be named *.glb.',
    ),
});

/**
 * @affects none — read-only; document returned unchanged, affected:[]; data = { files: [{ fileName, text | base64 }], jobs: [{ index, command, status, fileNames, summary, code?, signatureId? }], exportedCount, failedCount, skippedCount }
 * @invariant kernel-optional: each job runs through `execute` (params validated, kernel / guards / export-control gates of that command apply); with a kernel the exact formats work, without one their jobs fail by name
 * @invariant every job runs against the SAME document (jobs cannot depend on each other); `files` lists the files of the exported jobs in job order, in the shape `--save <dir>/` writes
 * @invariant file names are checked before any job runs: a name that is not a plain file name, or used twice (an OBJ's .mtl counts), refuses the whole batch
 * @failure the document uses ITAR / EAR material records -> MAT_EXPORT_CONTROLLED (MAT_HUMAN_GATE for an agent confirmation), nothing run; each job is then gated by its own command too (its own confirmExportControlled in params)
 * @failure more than 50 jobs, bad / duplicate fileName (Windows device names, leading / trailing dot included) -> EXPORT_BATCH_INVALID, nothing run and no signature spent; empty jobs -> EXPORT_BATCH_INVALID (after the gate)
 * @failure an OBJ job's texture file name equal to another job's file -> that job fails EXPORT_BATCH_FILE_CLASH; the payload (text + base64 chars) past maxPayloadBytes -> that job and every later one fail EXPORT_BATCH_TOO_LARGE
 * @failure a failing job does not stop the others (stopOnError:true skips the rest); jobs[i].status "failed" carries its refusal summary and code; every job failed -> EXPORT_BATCH_FAILED
 * @failure a job whose result is a host file (export_3mf toFile) or carries no file -> failed (EXPORT_BATCH_NO_PAYLOAD); never throws for user error
 */
export const exportBatch = defineCommand({
  name: 'export_batch',
  annotations: { kernelOptional: true, readsMeshTriangles: 'document', readOnly: true, writesArtifact: true },
  description:
    'Run several exports of the current document in ONE call and return all the files: e.g. STL + STEP + DXF, or one STL per selection. ' +
    'Each job is { command, params?, fileName? } where command is export_stl, export_obj, export_3mf, export_gltf, export_step_ap242, export_iges, export_dxf or export_svg and ' +
    "params are that command's own params (entityIds / ids for a subset, useSelection:true for the selection held by the document this runs on: a file's saved selection, or under --app the live server document's selection set with set_selection, NOT the viewport highlight). Jobs are independent: each runs on the same " +
    'unchanged document, a job that fails (invalid params, empty selection, no kernel for STEP / IGES, export control) is reported in data.jobs and the others still run ' +
    '(stopOnError:true skips the jobs after the first failure). The whole batch may return at most maxPayloadBytes characters of payload (default 512 MiB): past it that job and the rest fail EXPORT_BATCH_TOO_LARGE, split the batch. The batch is refused only when it is malformed (no jobs, over 50, a bad or duplicate fileName: nothing runs) or when EVERY job failed. ' +
    'Returns data: { files: [{ fileName, text | base64 }] (exported jobs, in order; an OBJ adds its .mtl and texture images), jobs: [{ index, command, status "exported" | "failed" | "skipped", fileNames, summary, code?, signatureId? }], ' +
    'exportedCount, failedCount, skippedCount }. `llull export_batch --save outdir/` writes every file into the directory. A document with ITAR / EAR-marked materials needs confirmExportControlled on the batch AND on each job (every export is gated on its own). Does NOT modify the document.',
  params: z.object({
    jobs: z.array(jobSchema).describe('The exports to run (1 to 50), in order.'),
    confirmExportControlled,
    maxPayloadBytes: z
      .number()
      .int()
      .positive()
      .max(MAX_PAYLOAD_BYTES)
      .optional()
      .describe(
        'Most characters of file payload (text plus base64) the whole batch may return. Default and maximum 536870912 (512 MiB). The job that would pass it, and every job after it, fails EXPORT_BATCH_TOO_LARGE (split the batch); earlier jobs keep their files.',
      ),
    stopOnError: z
      .boolean()
      .optional()
      .describe('true: after the first failed job the remaining jobs are skipped (not run). Default false: every job runs.'),
  }),
  run: (doc, { jobs, stopOnError, maxPayloadBytes = MAX_PAYLOAD_BYTES, confirmExportControlled: confirmation }, ctx): CommandResult => {
    const invalid = (why: string, remediation: string): CommandResult =>
      codedRejection(doc, 'export_batch', 'EXPORT_BATCH_INVALID', why, remediation, [], ['jobs']);
    const names = jobs.map((job, index) => nameOf(job.command, job.fileName, index));
    const taken = new Set<string>();
    // Structure first, so a single-use signature is never spent on a batch that cannot run (an empty list is refused after the gate, as for every export).
    if (jobs.length > MAX_JOBS) return invalid(`${jobs.length} jobs, the limit is ${MAX_JOBS}`, 'Split the batch.');
    const badName = names.find((name) => !isPlainFileName(name));
    if (badName !== undefined)
      return invalid(
        `fileName "${badName}" is not a plain file name`,
        'Use letters, digits, "_", "-" and "." (no folders, no leading or trailing dot, no Windows device name such as con / nul / com1), at most 120 characters.',
      );
    for (const [index, job] of jobs.entries()) {
      const name = names[index] as string;
      const written = job.command === 'export_obj' ? [name, `${name.replace(/\.obj$/i, '')}.mtl`] : [name];
      const clash = written.find((entry) => taken.has(entry.toLowerCase()));
      if (clash !== undefined) return invalid(`file name "${clash}" is used twice`, 'Give each job its own fileName.');
      for (const entry of written) taken.add(entry.toLowerCase());
    }
    const refused = exportRefusal(doc, 'export_batch', 'data', confirmation, ctx);
    if (refused !== null) return refused;
    if (jobs.length === 0) return invalid('jobs is empty', 'Pass at least one { command, params?, fileName? } job.');
    const files: OutFile[] = [];
    const reports: JobReport[] = [];
    let stopped = false;
    let payload = 0;
    let overflow = false;
    for (const [index, job] of jobs.entries()) {
      const fileName = names[index] as string;
      const base = { index, command: job.command };
      const fail = (summary: string, code: string, extra: Partial<JobReport> = {}): void => {
        reports.push({ ...base, status: 'failed', fileNames: [], summary, code, ...extra });
        stopped = stopped || stopOnError === true;
      };
      if (overflow) {
        fail(
          `not run: the batch payload reached the ${maxPayloadBytes} character limit (EXPORT_BATCH_TOO_LARGE); split the batch`,
          'EXPORT_BATCH_TOO_LARGE',
        );
        continue;
      }
      if (stopped) {
        reports.push({ ...base, status: 'skipped', fileNames: [], summary: 'skipped: an earlier job failed and stopOnError is set' });
        continue;
      }
      const params =
        job.command === 'export_obj'
          ? { ...job.params, mtlName: fileName.replace(/\.obj$/i, '').replace(/[^A-Za-z0-9_.-]/g, '_') }
          : (job.params ?? {});
      const recorder = recordSignatures(ctx?.humanSignature ?? null);
      const jobCtx: ExecutionContext | undefined = ctx === undefined ? undefined : { ...ctx, humanSignature: recorder.port };
      const result = jobCtx === undefined ? execute(doc, job.command, params) : execute(doc, job.command, params, jobCtx);
      const signatureId = recorder.last();
      const signed = signatureId === undefined ? {} : { signatureId };
      const out = result.rejected === true ? null : jobFiles(job.command, result.data, fileName);
      if (out === null) {
        const code = result.rejected === true ? (result.error?.code ?? 'REJECTED') : 'EXPORT_BATCH_NO_PAYLOAD';
        const summary =
          result.rejected === true
            ? result.summary
            : `${job.command} returned no file payload (a host file written with toFile cannot be bundled)`;
        fail(summary, code);
        continue;
      }
      const clash = out
        .slice(1)
        .find((file) => taken.has(file.fileName.toLowerCase()) && file.fileName !== `${fileName.replace(/\.obj$/i, '')}.mtl`);
      if (clash !== undefined) {
        fail(
          `${job.command} would write "${clash.fileName}", which another job's file already uses (nothing of this job is returned)`,
          'EXPORT_BATCH_FILE_CLASH',
        );
        continue;
      }
      const size = out.reduce((sum, file) => sum + (file.text?.length ?? 0) + (file.base64?.length ?? 0), 0);
      if (payload + size > maxPayloadBytes) {
        overflow = true;
        fail(
          `its ${size} characters would take the batch past the ${maxPayloadBytes} character limit (EXPORT_BATCH_TOO_LARGE); split the batch`,
          'EXPORT_BATCH_TOO_LARGE',
        );
        continue;
      }
      payload += size;
      for (const file of out) taken.add(file.fileName.toLowerCase());
      appendAll(files, out);
      reports.push({ ...base, status: 'exported', fileNames: out.map((file) => file.fileName), summary: result.summary, ...signed });
    }
    const count = (status: JobReport['status']): number => reports.filter((entry) => entry.status === status).length;
    const exportedCount = count('exported');
    const failedCount = count('failed');
    const skippedCount = count('skipped');
    if (exportedCount === 0) {
      const first = reports.find((entry) => entry.status === 'failed');
      return codedRejection(
        doc,
        'export_batch',
        'EXPORT_BATCH_FAILED',
        `all ${failedCount} job(s) failed; first: job ${first?.index ?? 0} ${first?.command ?? ''}: ${first?.summary ?? ''}`,
        'Fix the failing job(s): run each command alone to see its refusal.',
        [],
        ['jobs'],
      );
    }
    const failures = reports
      .filter((entry) => entry.status === 'failed')
      .map((entry) => `job ${entry.index} ${entry.command} (${entry.code ?? 'failed'})`);
    return report(
      doc,
      `export_batch: ${exportedCount} of ${jobs.length} job(s) exported ${files.length} file(s): ${files.map((file) => file.fileName).join(', ')}.` +
        (failedCount > 0 ? ` ${failedCount} failed: ${failures.join('; ')}.` : '') +
        (skippedCount > 0 ? ` ${skippedCount} skipped (stopOnError).` : ''),
      { files, jobs: reports, exportedCount, failedCount, skippedCount },
    );
  },
});
