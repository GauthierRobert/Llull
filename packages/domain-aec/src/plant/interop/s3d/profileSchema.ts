/**
 * Parameter schema of `set_s3d_profile` (plant 11 S3D, TECHNICAL_SPEC §3.1, §4): the profile as a deep partial. The schema accepts the values the command
 * refuses with a coded reason (`IFC4X3_ADD2`, `delete_replace`) so the command, not zod, answers them (AC-01 / AC-14).
 */

import { z } from '@core/commands/schema';

const patch = <Shape extends z.ZodRawShape>(shape: Shape) => z.object(shape).partial().strict(); // oxlint-disable-line typescript/explicit-function-return-type

const rootShape = {
  target: patch({
    product: z.literal('smart3d').describe('Target product: smart3d (Hexagon Smart 3D, renamed Octave Forte 3D in 2026), the only value.'),
    version: z.string().min(1).describe('Smart 3D major version of the target, text, e.g. "14" (default "14").'),
    sipVersion: z.string().min(1).describe('Smart Interop Publisher (SIP) version, text, e.g. "17" (default "17").'),
  }).describe('Target product: Smart 3D (Octave Forte 3D) and the SIP version used for the reference model.'),
  units: patch({
    length: z.enum(['mm', 'm']).describe('Length unit of every written file: mm (default) or m.'),
    npdSystem: z.enum(['in', 'mm']).describe('Nominal pipe size system of the target catalogues: in (inches, default) or mm.'),
  }).describe('Length unit and nominal pipe size system of the exports.'),
  origin: patch({
    offsetM: z
      .tuple([z.number(), z.number(), z.number()])
      .describe('llull model origin in plant global coordinates [E, N, El] in metres (default [0, 0, 0]).'),
    rotationDeg: z.number().describe('Rotation of the model about +Z in degrees, counter-clockwise (default 0).'),
    mode: z
      .enum(['site_placement', 'none'])
      .describe(
        'site_placement (default): the offset and rotation go into the IFC site placement; none: coordinates stay in the model frame.',
      ),
  }).describe('Plant origin: where the llull origin sits in the plant global frame.'),
  coordinateLimitM: z.number().describe('A plant coordinate beyond this many metres draws S3D_COORD_LARGE (default 100000).'),
  ifc: patch({
    schema: z
      .enum(['IFC4', 'IFC2X3', 'IFC4X3_ADD2'])
      .describe(
        'Reference model schema: IFC4 (default) or IFC2X3. IFC4X3_ADD2 is refused (S3D_PROFILE_SCHEMA): no evidence SIP reads IFC 4.3.',
      ),
    maxFacetsPerProduct: z.number().describe('Facets per IFC product above which S3D_REF_FACETS warns (default 50000).'),
  }).describe('Reference IFC options.'),
  pcf: patch({
    units: patch({
      bore: z.enum(['INCH', 'MM']).describe('UNITS-BORE of the PCF: INCH (default) or MM.'),
      coords: z.enum(['MM', 'INCH']).describe('UNITS-CO-ORDS of the PCF: MM (default) or INCH.'),
    }).describe('PCF header units.'),
    boreMode: z.enum(['nominal']).describe('nominal (the only S3D mode): bores are written as nominal sizes.'),
    strictSkey: z.boolean().describe('true (default): a fitting, flange, valve or reducer without an SKEY is a finding.'),
    itemCode: z
      .enum(['commodity', 'llull', 'none'])
      .describe('ITEM-CODE content: commodity (mapped commodity code, default), llull (llull part key) or none.'),
    shortCodeAttribute: z
      .string()
      .min(1)
      .describe('PCF component attribute that carries the S3D short code, e.g. "COMPONENT-ATTRIBUTE20"; absent = sidecar CSV only.'),
  }).describe('PCF profile options.'),
  steel: patch({
    routes: z.array(z.enum(['cis2', 'sdnf'])).describe('Steel formats written: cis2 (default) and / or sdnf.'),
    cardinalPoints: z.array(z.number()).describe('Cardinal points (1 to 10) the target accepts for members (default all ten).'),
    sdnfVersion: z.enum(['3.0']).describe('SDNF version (only 3.0).'),
  }).describe('Structural steel route options.'),
  equipment: patch({
    nozzleDirection: z.enum(['outward']).describe('outward (fixed): nozzle direction vectors point out of the equipment.'),
    geometry: z.enum(['step', 'none']).describe('Equipment geometry files: step (default, needs a kernel) or none.'),
    catalogMode: z
      .enum(['reference', 'catalog_pack'])
      .describe('reference (default): equipment is placed from the sheets; catalog_pack: a catalog pack is written too.'),
    bulkloadMode: z
      .enum(['append', 'delete_replace'])
      .describe('Bulkload mode. append is the only mode llull writes; delete_replace is refused (S3D_BULKLOAD_MODE).'),
    sheetFormat: z.enum(['csv', 'xlsx']).describe('Format of the equipment, nozzle and hierarchy sheets: csv (default) or xlsx.'),
  }).describe('Equipment handover options.'),
  naming: patch({
    maxNameLength: z.number().describe('Longest accepted Area / Unit name or tag, in characters (default 30).'),
    forbiddenCharacters: z.string().describe('Characters a name must not contain (default \\/:*?"<>|).'),
  }).describe('Name rules of the target project.'),
  severity: z
    .record(z.string(), z.enum(['error', 'warning', 'info']))
    .describe(
      'Rule severity overrides by rule id, e.g. {"S3D-STL-03":"error"}. Any rule may be raised; only an overridable (grade B / C, forceable) rule may be lowered.',
    ),
};

export const profilePatchSchema = patch(rootShape).describe(
  'Fields of the S3D profile to change; omitted fields keep their current (or default) value. Nested objects merge field by field; arrays and offsetM are replaced whole.',
);
