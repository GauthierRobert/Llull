/**
 * export_code — the document as parametric source code: CadQuery / build123d / OpenSCAD / FreeCAD (parameters → variables, `=expr`
 * dimensions → expressions, features in history order). The reverse direction is apply_code_trace (code_trace.ts).
 */

import type { CommandResult } from '../types';
import { confirmExportControlled, defineCommand, z } from '../schema';
import { currentContext } from '../context';
import { getCommand } from '../commandTable';
import { omittedArrayMembers, undecodableArrayMembers } from '../../codegen/arrayMembers';
import { buildFeatureProgram } from '../../codegen/featureProgram';
import { emitPython } from '../../codegen/python';
import { emitOpenScad } from '../../codegen/openscad';
import { emitFreeCad } from '../../codegen/freecad';
import { safeFileName } from '../../lib/safeFileName';
import { exportRefusal, report } from '../noop';

type CodeLanguage = 'cadquery' | 'build123d' | 'openscad' | 'freecad';

const FILE_EXTENSIONS: Readonly<Record<CodeLanguage, string>> = { cadquery: 'py', build123d: 'py', openscad: 'scad', freecad: 'FCMacro' };

/**
 * @affects nothing — read-only; document returned unchanged, affected:[]
 * @invariant data.text regenerates the document's 3D solids; data.source tells whether it came from the feature history ('history',
 *   parametric) or the current geometry ('snapshot')
 * @invariant instance arrays: every member is lowered as an instance (one placed solid per component child, all four emitters); over 2000 members none is written and a note says so
 * @invariant data.omittedArrayMembers counts the array members left out for being over the 2,000-member limit; data.undecodableArrayMembers those of arrays with an undecodable transform table; both 0 = every member is in data.text
 * @failure unknown language -> no-op with summary, affected:[]
 * @invariant kernel-optional: exact recipes are lowered with the kernel (buildFeatureProgram) when present, as meshes otherwise
 */
export const exportCode = defineCommand({
  name: 'export_code',
  description:
    'Export the model as parametric source code: CadQuery or build123d (Python), OpenSCAD, or a FreeCAD ' +
    'macro. Parameters become named variables, parameter-driven dimensions stay expressions, and every ' +
    'feature (primitive, boolean, fillet, chamfer, shell, move, delete, rename) appears in feature-history ' +
    'order — kernel results are rebuilt from their exact construction, not triangles — so the code ' +
    'states exact dimensions and build order. CadQuery/build123d output can be edited and re-imported ' +
    'with import_code. Instance arrays (add_instance_array) are written as per-member placements (one placed solid per component child) up to 2,000 members in total; ' +
    'over that none of them is written, the summary says so and data.omittedArrayMembers is the number left out, data.undecodableArrayMembers the members of broken arrays (use export_step_ap242 for up to 10,000 members). ' +
    'Read-only: returns data.text (plus fileName, language, source, counts, notes, omittedArrayMembers).',
  params: z.object({
    language: z
      .enum(['cadquery', 'build123d', 'openscad', 'freecad'])
      .describe('Target: "cadquery" | "build123d" | "openscad" | "freecad".'),
    name: z.string().optional().describe('Base file name without extension (sanitized). Default "model".'),
    confirmExportControlled,
  }),
  annotations: { kernelOptional: true, readsMeshTriangles: true, readOnly: true, writesArtifact: true, idempotent: true },
  run: (doc, params, ctx): CommandResult => {
    const { language, name } = params;
    const refused = exportRefusal(doc, 'export_code', 'code', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const program = buildFeatureProgram(doc, getCommand, (ctx ?? currentContext()).kernel, language !== 'freecad');
    const text =
      language === 'openscad' ? emitOpenScad(program) : language === 'freecad' ? emitFreeCad(program) : emitPython(program, language);
    const base = safeFileName(name, 'model');
    const fileName = `${base}.${FILE_EXTENSIONS[language]}`;
    const notes = program.notes.length > 0 ? ` Notes: ${program.notes.join(' ')}` : '';
    return report(
      doc,
      `export_code (${language}): ${program.parameters.length} parameter(s), ${program.features.length} ` +
        `feature(s), ${program.outputs.length} solid(s) from ${program.source}; ${text.length} chars → ${fileName}.${notes}`,
      {
        format: 'code',
        language,
        fileName,
        source: program.source,
        parameterCount: program.parameters.length,
        featureCount: program.features.length,
        solidCount: program.outputs.length,
        notes: program.notes,
        omittedArrayMembers: omittedArrayMembers(doc),
        undecodableArrayMembers: undecodableArrayMembers(doc),
        text,
      },
    );
  },
});
