/** export_batch: several exports of one document in one call (read-only composition of the export commands; the files come back as `data.files`). */

import type { CommandResult } from '../types';
import { codedRejection, exportRefusal, report } from '../noop';
import { execute } from '../execute';
import { confirmExportControlled, defineCommand, z } from '../schema';
import { isRecord } from '../../lib/isRecord';
import { appendAll } from '../../lib/appendAll';
import { nonEmptyString } from '../../lib/nonEmptyString';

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
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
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
      'The params of that command, exactly as you would pass them to it (validated by it): entityIds / ids to export a subset, useSelection:true for the current selection, format, upAxis, schema, …. Omit for its defaults.',
    ),
  fileName: z
    .string()
    .optional()
    .describe(
      'Output file name with extension, e.g. "bracket.stl" (letters, digits, "_", "-", "."; no folders; unique in the batch). Default "<format>-<job number><extension>", e.g. "stl-1.stl". An export_obj also writes "<name without .obj>.mtl" (and its texture images) beside it; export_gltf with params.binary:true should be named *.glb.',
    ),
});

/**
 * @affects none — read-only; document returned unchanged, affected:[]; data = { files: [{ fileName, text | base64 }], jobs: [{ index, command, status, fileNames, summary, code? }], exportedCount, failedCount, skippedCount }
 * @invariant kernel-optional: each job runs through `execute` (params validated, kernel / guards / export-control gates of that command apply); with a kernel the exact formats work, without one their jobs fail by name
 * @invariant every job runs against the SAME document (jobs cannot depend on each other); `files` lists the files of the exported jobs in job order, in the shape `--save <dir>/` writes
 * @invariant file names are checked before any job runs: a name that is not a plain file name, or used twice (an OBJ's .mtl counts), refuses the whole batch
 * @failure the document uses ITAR / EAR material records -> MAT_EXPORT_CONTROLLED (MAT_HUMAN_GATE for an agent confirmation), nothing run; each job is then gated by its own command too (its own confirmExportControlled in params)
 * @failure empty jobs, more than 50 jobs, bad / duplicate fileName -> EXPORT_BATCH_INVALID, nothing run
 * @failure a failing job does not stop the others (stopOnError:true skips the rest); jobs[i].status "failed" carries its refusal summary and code; every job failed -> EXPORT_BATCH_FAILED
 * @failure a job whose result is a host file (export_3mf toFile) or carries no file -> failed (EXPORT_BATCH_NO_PAYLOAD); never throws for user error
 */
export const exportBatch = defineCommand({
  name: 'export_batch',
  annotations: { kernelOptional: true, readsMeshTriangles: 'document', readOnly: true, writesArtifact: true },
  description:
    'Run several exports of the current document in ONE call and return all the files: e.g. STL + STEP + DXF, or one STL per selection. ' +
    'Each job is { command, params?, fileName? } where command is export_stl, export_obj, export_3mf, export_gltf, export_step_ap242, export_iges, export_dxf or export_svg and ' +
    "params are that command's own params (entityIds / ids for a subset, useSelection:true for the current selection). Jobs are independent: each runs on the same " +
    'unchanged document, a job that fails (invalid params, empty selection, no kernel for STEP / IGES, export control) is reported in data.jobs and the others still run ' +
    '(stopOnError:true skips the jobs after the first failure). The batch is refused only when it is malformed (no jobs, over 50, a bad or duplicate fileName: nothing runs) or when EVERY job failed. ' +
    'Returns data: { files: [{ fileName, text | base64 }] (exported jobs, in order; an OBJ adds its .mtl and texture images), jobs: [{ index, command, status "exported" | "failed" | "skipped", fileNames, summary, code? }], ' +
    'exportedCount, failedCount, skippedCount }. `llull export_batch --save outdir/` writes every file into the directory. A document with ITAR / EAR-marked materials needs confirmExportControlled on the batch AND on each job (every export is gated on its own). Does NOT modify the document.',
  params: z.object({
    jobs: z.array(jobSchema).describe('The exports to run (1 to 50), in order.'),
    confirmExportControlled,
    stopOnError: z
      .boolean()
      .optional()
      .describe('true: after the first failed job the remaining jobs are skipped (not run). Default false: every job runs.'),
  }),
  run: (doc, { jobs, stopOnError, confirmExportControlled: confirmation }, ctx): CommandResult => {
    const refused = exportRefusal(doc, 'export_batch', 'data', confirmation, ctx);
    if (refused !== null) return refused;
    const invalid = (why: string, remediation: string): CommandResult =>
      codedRejection(doc, 'export_batch', 'EXPORT_BATCH_INVALID', why, remediation, [], ['jobs']);
    if (jobs.length === 0) return invalid('jobs is empty', 'Pass at least one { command, params?, fileName? } job.');
    if (jobs.length > MAX_JOBS) return invalid(`${jobs.length} jobs, the limit is ${MAX_JOBS}`, 'Split the batch.');
    const names = jobs.map((job, index) => nameOf(job.command, job.fileName, index));
    const badName = names.find((name) => !FILE_NAME.test(name));
    if (badName !== undefined)
      return invalid(
        `fileName "${badName}" is not a plain file name`,
        'Use letters, digits, "_", "-" and "." (no folders, no leading dot), at most 120 characters.',
      );
    const taken = new Set<string>();
    for (const [index, job] of jobs.entries()) {
      const written =
        job.command === 'export_obj'
          ? [names[index] as string, `${(names[index] as string).replace(/\.obj$/i, '')}.mtl`]
          : [names[index] as string];
      const clash = written.find((name) => taken.has(name.toLowerCase()));
      if (clash !== undefined) return invalid(`file name "${clash}" is used twice`, 'Give each job its own fileName.');
      for (const name of written) taken.add(name.toLowerCase());
    }
    const files: OutFile[] = [];
    const reports: JobReport[] = [];
    let stopped = false;
    for (const [index, job] of jobs.entries()) {
      const fileName = names[index] as string;
      const base = { index, command: job.command };
      if (stopped) {
        reports.push({ ...base, status: 'skipped', fileNames: [], summary: 'skipped: an earlier job failed and stopOnError is set' });
        continue;
      }
      const params =
        job.command === 'export_obj' && job.params?.['mtlName'] === undefined
          ? { ...job.params, mtlName: fileName.replace(/\.obj$/i, '').replace(/[^A-Za-z0-9_.-]/g, '_') }
          : (job.params ?? {});
      const result = ctx === undefined ? execute(doc, job.command, params) : execute(doc, job.command, params, ctx);
      const out = result.rejected === true ? null : jobFiles(job.command, result.data, fileName);
      if (out === null) {
        const code = result.rejected === true ? (result.error?.code ?? 'REJECTED') : 'EXPORT_BATCH_NO_PAYLOAD';
        const summary =
          result.rejected === true
            ? result.summary
            : `${job.command} returned no file payload (a host file written with toFile cannot be bundled)`;
        reports.push({ ...base, status: 'failed', fileNames: [], summary, code });
        stopped = stopOnError === true;
        continue;
      }
      appendAll(files, out);
      reports.push({ ...base, status: 'exported', fileNames: out.map((file) => file.fileName), summary: result.summary });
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
