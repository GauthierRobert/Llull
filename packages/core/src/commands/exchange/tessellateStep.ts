/**
 * tessellate_step: STEP / IGES -> world-space triangle bodies (name, colour) through the exact kernel's reader, for the mesh import of the
 * `import_step` CLI tool (LC2: the native replacement of the Python bridge's STEP import). The product tree is read (names, colours, placements)
 * and flattened; unlike import_step_exact a solid that still fails BRepCheck after healing is meshed too (data.invalid), and open shells / loose
 * faces are kept as sheets (data.sheets), so a dirty or surface-only file still imports as meshes.
 */

import type { CadDocument } from '../../model/types';
import type { CommandResult, ExecutionContext } from '../types';
import type { GeometryKernel } from '../../geometry/kernel';
import type { ImportedShapes, ImportShapesResult } from '../../geometry/kernelPorts';
import type { ImportedExchange, ImportExchangeResult } from '../../geometry/kernelExchange';
import { defineCommand, z } from '../schema';
import { codedRejection, report } from '../noop';
import { currentContext } from '../context';
import { makeBlob } from '../../model/blobs';
import { MM_PER_UNIT } from '../../model/units';
import { modelingToleranceOf } from '../../model/kernelSettings';
import { MAX_DIAGONAL_PER_DEFLECTION, MIN_CHORD_TOLERANCE, tessellateAt } from '../../geometry/exactMesh';
import { MAX_IMPORT_BODIES, MAX_IMPORT_TRIANGLES } from '../limits';
import { IMPORT_ERRORS, stepText } from './importStepExactRun';
import { importStepExactParams } from './importStepExactSchema';
import { type Matrix34, type PlacedSolid, determinant, flatSolids, flattenTree } from './stepFlatten';

/** Chord error of the Python bridge this replaces (BRepMesh 0.05 mm linear, 0.3 rad angular). */
const DEFAULT_CHORD_MM = 0.05;
const ANGULAR_DEFLECTION = 0.3;
const COMMAND = 'tessellate_step';

export interface TessellatedBody {
  /** 1-based index of the read's solid this body places (a part used n times gives n bodies of one solid). */
  readonly solid: number;
  readonly name?: string;
  readonly color?: string;
  readonly positions: number[];
  readonly indices: number[];
}

const tessellateStepParams = importStepExactParams
  .pick({ stepBase64: true, text: true, format: true, heal: true, sew: true, name: true })
  .extend({
    chordTolerance: z
      .number()
      .min(MIN_CHORD_TOLERANCE)
      .optional()
      .describe(
        'Maximum chord error of the triangles, in DOCUMENT UNITS (at least 0.0001). Default 0.05 mm expressed in the document unit; the angular limit is 0.3 rad.',
      ),
  });
type Params = z.output<typeof tessellateStepParams>;

const refuse = (doc: CadDocument, code: string, remediation: string, message: string): CommandResult =>
  codedRejection(doc, COMMAND, code, message, remediation, [], ['text', 'stepBase64']);

const isTree = (read: ImportedShapes): read is ImportedExchange => 'products' in read && 'roots' in read && 'occurrences' in read;

interface Read {
  readonly kernel: GeometryKernel;
  readonly imported: ImportedShapes;
  readonly placed: PlacedSolid[];
}

/** The file through the product-tree reader when the kernel has one (names, colours, placements), else the flat solid list; or the coded refusal. */
function readFile(doc: CadDocument, params: Params, ctx: ExecutionContext | undefined): Read | CommandResult {
  if ((params.stepBase64 === undefined) === (params.text === undefined))
    return refuse(
      doc,
      'CMD_INVALID_PARAMS',
      'pass the file as stepBase64 (base64) or text (Part 21 / IGES), not both',
      'give exactly one of stepBase64 or text',
    );
  const kernel = (ctx ?? currentContext()).kernel;
  if (kernel?.importShapes === undefined || kernel.loadBlob === undefined)
    return refuse(doc, ...IMPORT_ERRORS.unavailable, 'the active kernel has no exact STEP reader (kernel_info shows it)');
  const text = stepText(params);
  if (text === null || text === undefined || text.trim() === '')
    return refuse(doc, ...IMPORT_ERRORS.unreadable, 'the content is empty or not valid base64 UTF-8 text');
  const tolerance = modelingToleranceOf(doc);
  const format = params.format ?? 'step';
  const options = {
    precision: tolerance.linear,
    maxTolerance: Math.max(0.1, tolerance.maxImportTolerance),
    heal: params.heal !== false,
    sew: params.sew !== false,
    sheets: true,
  };
  const read: ImportExchangeResult | ImportShapesResult | null =
    kernel.importExchange?.(format, text, options) ?? kernel.importShapes(format, text, options);
  if (read === null) return refuse(doc, ...IMPORT_ERRORS.unreadable, 'the kernel could not read the file');
  if ('error' in read) {
    const [code, remediation] = IMPORT_ERRORS[read.error];
    return refuse(doc, code, remediation, read.detail);
  }
  const placed = isTree(read) ? flattenTree(read, MAX_IMPORT_BODIES) : flatSolids(read);
  if (placed === 'cyclic')
    return refuse(doc, 'KRN_STEP_UNREADABLE', 'the file is malformed: report it to its sender', 'the product tree contains itself');
  if (placed === 'too_deep')
    return refuse(doc, 'KRN_STEP_UNREADABLE', 'flatten the assembly in the sending tool', 'the product tree nests deeper than 64 levels');
  if (placed === 'too_many' || placed.length > MAX_IMPORT_BODIES)
    return refuse(
      doc,
      'KRN_IMPORT_TOO_LARGE',
      'split the file',
      `the file places more than MAX_IMPORT_BODIES (${MAX_IMPORT_BODIES}) solids`,
    );
  return { kernel, imported: read, placed };
}

interface SolidMesh {
  readonly positions: readonly number[];
  readonly indices: readonly number[];
  /** The chord actually used, mm: the asked one, coarsened to the mesher's budget (diagonal / 1e6) on a very large solid. */
  readonly chordMm: number;
}

/** Indexed triangles of one stored solid in millimetres, or null when the kernel cannot mesh it. */
function meshSolid(kernel: GeometryKernel, brep: string, chordMm: number): SolidMesh | null {
  const blob = makeBlob('model/x-occt-brep', brep);
  kernel.loadBlob?.(blob.sha256, brep);
  const shape = kernel.evaluate({ op: 'brep', blob: blob.sha256, format: 'occt-brep-v1' });
  if (shape === null) return null;
  const bounds = kernel.shapeBounds?.(shape) ?? null;
  const diagonal =
    bounds === null ? 0 : Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1], bounds.max[2] - bounds.min[2]);
  const chord = Number.isFinite(diagonal) ? Math.max(chordMm, (diagonal / MAX_DIAGONAL_PER_DEFLECTION) * (1 + 1e-9)) : chordMm;
  const mesh = tessellateAt(kernel, shape, { linearDeflection: chord, angularDeflection: ANGULAR_DEFLECTION });
  return mesh === null || mesh.indices.length === 0 ? null : { positions: mesh.positions, indices: mesh.indices, chordMm: chord };
}

/** `positions` (mm) placed by `matrix` and scaled by `factor`; a mirror reverses the winding so normals stay outward. */
function placeMesh(
  mesh: { positions: readonly number[]; indices: readonly number[] },
  matrix: Matrix34,
  factor: number,
): Pick<TessellatedBody, 'positions' | 'indices'> {
  const m = (index: number): number => matrix[index] ?? 0;
  const positions: number[] = [];
  for (let i = 0; i + 2 < mesh.positions.length; i += 3) {
    const [x, y, z] = [mesh.positions[i] ?? 0, mesh.positions[i + 1] ?? 0, mesh.positions[i + 2] ?? 0];
    positions.push(
      (m(0) * x + m(1) * y + m(2) * z + m(3)) * factor,
      (m(4) * x + m(5) * y + m(6) * z + m(7)) * factor,
      (m(8) * x + m(9) * y + m(10) * z + m(11)) * factor,
    );
  }
  const indices = [...mesh.indices];
  if (determinant(matrix) < 0)
    for (let i = 0; i + 2 < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2] ?? 0, indices[i + 1] ?? 0];
  return { positions, indices };
}

interface Tessellated {
  readonly bodies: TessellatedBody[];
  readonly untessellated: number[];
  /** Solids meshed coarser than asked (the mesher's size budget), with the chord used in the document unit. */
  readonly coarsened: Array<{ readonly solid: number; readonly chordTolerance: number }>;
  readonly triangles: number;
}

/** Every placed solid's triangles in the document unit, each distinct solid meshed once; 1-based numbers of the solids the kernel could not mesh. */
function tessellate(doc: CadDocument, read: Read, chordTolerance: number, name: string | undefined): Tessellated | number {
  const mmPerUnit = MM_PER_UNIT[doc.units];
  const chordMm = chordTolerance * mmPerUnit;
  const meshes = new Map<number, SolidMesh | null>();
  const meshOf = (index: number): SolidMesh | null => {
    if (!meshes.has(index)) meshes.set(index, meshSolid(read.kernel, read.imported.solids[index]?.brep ?? '', chordMm));
    return meshes.get(index) ?? null;
  };
  const triangles = read.placed.reduce((sum, entry) => sum + (meshOf(entry.solid)?.indices.length ?? 0) / 3, 0);
  if (triangles > MAX_IMPORT_TRIANGLES) return triangles;
  const bodies: TessellatedBody[] = [];
  for (const [k, entry] of read.placed.entries()) {
    const mesh = meshOf(entry.solid);
    if (mesh === null) continue;
    const label = name !== undefined && read.placed.length > 1 ? `${name} ${k + 1}` : (name ?? entry.name);
    bodies.push({
      solid: entry.solid + 1,
      ...(label !== undefined ? { name: label } : {}),
      ...(entry.color !== undefined ? { color: entry.color } : {}),
      ...placeMesh(mesh, entry.matrix, 1 / mmPerUnit),
    });
  }
  const untessellated = [...meshes].flatMap(([index, mesh]) => (mesh === null ? [index + 1] : []));
  const coarsened = [...meshes].flatMap(([index, mesh]) =>
    mesh !== null && mesh.chordMm > chordMm ? [{ solid: index + 1, chordTolerance: mesh.chordMm / mmPerUnit }] : [],
  );
  return { bodies, untessellated, coarsened, triangles };
}

/**
 * @affects nothing — read-only
 * @invariant data.bodies are world-space triangles in the document unit, one per solid (or sheet) per placed occurrence of the file's product
 *   tree, with the file's names and colours; a solid failing BRepCheck after healing is still meshed (data.invalid), open shells / loose faces
 *   are meshed as sheets (data.sheets); numbers are 1-based indices of the read's solid list
 * @failure no exact kernel / both or neither input / unreadable / tessellated-only / nothing readable / cyclic tree / over the body or triangle
 *   budget / nothing could be meshed -> no-op, no data, error.code KRN_* or CMD_INVALID_PARAMS
 */
export const tessellateStep = defineCommand({
  name: COMMAND,
  annotations: { readOnly: true, requiresKernel: true },
  description:
    'Read a STEP (or IGES) file with the exact kernel and return every solid as world-space triangles: data.bodies [{ solid, name, color, positions, indices }] in the ' +
    'document unit, ready for import_mesh (the CLI tool import_step does exactly that). The assembly is flattened: a part placed n times gives n bodies, ' +
    'named after the solid, else its product (the part: bolt), else its occurrence. Shells are healed and sewn into solids first; a solid that still fails BRepCheck is meshed ' +
    'anyway (data.invalid) and, in a STEP file, open shells / loose faces become sheet bodies (data.sheets), so a dirty or surface-only STEP still imports ' +
    '(import_step_exact refuses those and keeps exact B-rep instead). solid / invalid / sheets / untessellated number the solids of the read (1-based). ' +
    'A solid whose diagonal exceeds 1e6 x the chord is meshed at diagonal / 1e6 instead (data.coarsened). data also has census, skipped, ' +
    'triangles and chordTolerance. Refusals carry error.code: KRN_NO_EXACT_KERNEL, KRN_STEP_UNREADABLE, KRN_STEP_TESSELLATED_ONLY, KRN_STEP_NO_SOLID, ' +
    'KRN_IMPORT_TOO_LARGE. Does not modify the document.',
  params: tessellateStepParams,
  run(doc, params, ctx): CommandResult {
    const read = readFile(doc, params, ctx);
    if ('document' in read) return read;
    const chord = params.chordTolerance ?? DEFAULT_CHORD_MM / MM_PER_UNIT[doc.units];
    const meshed = tessellate(doc, read, chord, params.name);
    if (typeof meshed === 'number')
      return refuse(
        doc,
        'KRN_IMPORT_TOO_LARGE',
        'pass a larger chordTolerance',
        `${meshed} triangles exceed MAX_IMPORT_TRIANGLES (${MAX_IMPORT_TRIANGLES}) at chord ${chord}`,
      );
    const { bodies, untessellated, coarsened, triangles } = meshed;
    if (bodies.length === 0)
      return refuse(
        doc,
        'KRN_STEP_NO_SOLID',
        'retry with heal: true and sew: true, or a larger chordTolerance',
        'the kernel could not mesh any solid of the file',
      );
    const solids = read.imported.solids;
    const invalid = solids.flatMap((solid, index) => (solid.sheet !== true && !solid.validAfterHeal ? [index + 1] : []));
    const sheets = solids.flatMap((solid, index) => (solid.sheet === true ? [index + 1] : []));
    const notes =
      (invalid.length > 0 ? ` ${invalid.length} solid(s) fail BRepCheck after healing (data.invalid) and were meshed as read.` : '') +
      (sheets.length > 0 ? ` ${sheets.length} open shell(s) / loose face set(s) meshed as sheets (data.sheets).` : '') +
      (coarsened.length > 0 ? ` ${coarsened.length} very large solid(s) meshed at a coarser chord (diagonal / 1e6, data.coarsened).` : '') +
      (untessellated.length > 0 ? ` ${untessellated.length} solid(s) could not be meshed (data.untessellated).` : '');
    return report(
      doc,
      `${COMMAND}: ${bodies.length} bod${bodies.length === 1 ? 'y' : 'ies'}, ${triangles} triangles at chord ${chord} ${doc.units}; ` +
        `${read.imported.skipped.length} item(s) skipped.${notes}`,
      {
        bodies,
        census: read.imported.census,
        skipped: read.imported.skipped,
        invalid,
        sheets,
        untessellated,
        coarsened,
        triangles,
        chordTolerance: chord,
      },
    );
  },
});
