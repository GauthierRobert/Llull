import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../model';
import { boxPart, cylinderPart, type RawNozzle, type RawPart } from './assemblyKit';
import { locationParam } from '../commands/newEquipment';
import { assemblyShape, commitAssembly } from './assemblyCommit';
import { ratingOf } from './assemblyCommit';

const BUNDLE_HEIGHT_MM = 700;
const HEADER_DEPTH_MM = 400;
const RING_HEIGHT_MM = 300;
const COLUMN_MM = 400;
const PLUG_MM = 50;

/**
 * @affects creates 1 equipment element (plant template 'assembly', type air_cooler) plus derived boxes / cylinders (bundles, headers, plenums, fan rings, structure
 *   columns) and the header nozzles on layer Q-EQPM tagged element:<id>
 * @invariant x along the tubes, bays side by side along y, frame origin = middle of the plan bounding box, floor z = 0; one inlet (I<n>) and one outlet (O<n>) header
 *   nozzle per bay, vertical on the header top; fans are spaced evenly along the tubes; forced draft puts plenum and fans under the bundle, induced draft above
 * @failure duplicate tag, bays / fans not integers >= 1, dimensions <= 0, fans that do not fit along the tubes, forced-draft fans below the floor, unknown rating / DN -> coded refusal with the param path
 */
export const addAirCooler = defineCommand({
  name: 'add_air_cooler',
  description:
    'Create a parametric air-cooled heat exchanger (equipment element with a tag): `bays` tube bundles side by side, each `tubeLengthMm` long and `bundleWidthMm` wide, ' +
    'raised so that the bundle bottom is `elevationMm` above the floor, with an inlet header at one end and an outlet header at the other (each header is a box ' +
    '`headers.depthMm` deep, default 400), a plenum, `fansPerBay` fan rings of `fanDiameterMm` per bay and structure columns under the headers. draft "forced" (default: ' +
    'fans and plenum under the bundle) or "induced" (above it). The tubes run along the equipment X, the bays are spread along Y; location is the middle of the plan bounding box. ' +
    'Ports: one inlet "<tag>:I<bay>" (DN headers.inletDn) and one outlet "<tag>:O<bay>" (DN headers.outletDn) per bay, vertical on the header tops (4 nozzles for 2 bays). ' +
    'bundleHeightMm defaults to 700 mm (named default). The geometry is an ENVELOPE, not a vendor model: weightKg is the vendor weight (none is assumed), the tube count, fins and the structure are not designed. ' +
    'A fan wider than the bundle is reported in data.warnings (EQP_FAN_WIDER_THAN_BUNDLE). Returns elementId, tag, type, parts, nozzles, warnings[], defaulted[], weightKg, size, ports. Dimensions in mm, location / clearance in document units.',
  params: z.object({
    ...assemblyShape,
    location: locationParam('the middle of the air cooler plan bounding box'),
    bays: z.number().int().min(1).max(12).describe('Number of bays (bundles side by side), 1..12.'),
    tubeLengthMm: z.number().positive().describe('Tube length of every bundle, mm (along the equipment X).'),
    bundleWidthMm: z.number().positive().describe('Width of one bundle / bay, mm (along Y).'),
    bundleHeightMm: z
      .number()
      .positive()
      .optional()
      .describe('Height of a bundle and its headers, mm. Default 700 (reported in defaulted).'),
    fansPerBay: z.number().int().min(1).max(8).describe('Fans per bay, 1..8, spaced evenly along the tubes.'),
    fanDiameterMm: z
      .number()
      .positive()
      .describe('Fan diameter (fan ring bore), mm; fansPerBay x fanDiameterMm must not exceed tubeLengthMm.'),
    elevationMm: z.number().positive().describe('Elevation of the bottom of the bundles above the floor, mm.'),
    draft: z.enum(['forced', 'induced']).optional().describe('forced (default): fans and plenum under the bundle. induced: above it.'),
    headers: z
      .object({
        inletDn: z.number().int().positive().describe('DN of the inlet header nozzles.'),
        outletDn: z.number().int().positive().describe('DN of the outlet header nozzles.'),
        type: z
          .enum(['plug', 'box'])
          .optional()
          .describe(
            'plug (default): removable plug-sheet headers, a plug sheet on the outer face of every header (the plug rows of the tube ends); box: plain box headers.',
          ),
        depthMm: z.number().positive().optional().describe('Header depth along the tubes, mm. Default 400 (reported in defaulted).'),
      })
      .describe('Inlet and outlet header nozzles: one inlet and one outlet nozzle per bay.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, path: string): CommandResult => refuse(doc, 'add_air_cooler', code, message, [], [path]);
    const defaulted: string[] = [];
    const [length, width, elevation] = [params.tubeLengthMm, params.bundleWidthMm, params.elevationMm];
    if (params.fansPerBay * params.fanDiameterMm > length)
      return fail(
        'EQP_PARAM_INVALID',
        `${params.fansPerBay} fans of ${params.fanDiameterMm} mm do not fit along ${length} mm of tube`,
        'fanDiameterMm',
      );
    const height = params.bundleHeightMm ?? BUNDLE_HEIGHT_MM;
    if (params.bundleHeightMm === undefined) defaulted.push(`bundleHeightMm = ${BUNDLE_HEIGHT_MM}`);
    const headerDepth = params.headers.depthMm ?? HEADER_DEPTH_MM;
    if (params.headers.depthMm === undefined) defaulted.push(`headers.depthMm = ${HEADER_DEPTH_MM}`);
    const draft = params.draft ?? 'forced';
    const plug = (params.headers.type ?? 'plug') === 'plug';
    if (params.headers.type === undefined) defaulted.push('headers.type = plug');
    const plenum = params.fanDiameterMm / 4;
    const forced = draft === 'forced';
    if (forced && elevation - plenum - RING_HEIGHT_MM < 0)
      return fail(
        'EQP_PARAM_INVALID',
        `forced draft needs ${plenum + RING_HEIGHT_MM} mm under the bundle for plenum and fan ring: raise elevationMm`,
        'elevationMm',
      );
    const parts: RawPart[] = [];
    const nozzles: RawNozzle[] = [];
    const bayY = (bay: number): number => (bay - (params.bays - 1) / 2) * width;
    const headerX = length / 2 + headerDepth / 2;
    const top = elevation + height;
    for (let bay = 0; bay < params.bays; bay++) {
      const n = bay + 1;
      const y = bayY(bay);
      parts.push(boxPart(`bundle-${n}`, `Tube bundle ${n}`, [0, y, elevation + height / 2], [length, width, height]));
      parts.push(boxPart(`header-in-${n}`, `Inlet header ${n}`, [-headerX, y, elevation + height / 2], [headerDepth, width, height]));
      parts.push(boxPart(`header-out-${n}`, `Outlet header ${n}`, [headerX, y, elevation + height / 2], [headerDepth, width, height]));
      if (plug) {
        parts.push(
          boxPart(
            `plug-sheet-in-${n}`,
            `Inlet plug sheet ${n}`,
            [-headerX - headerDepth / 2 - PLUG_MM / 2, y, elevation + height / 2],
            [PLUG_MM, width, height],
          ),
        );
        parts.push(
          boxPart(
            `plug-sheet-out-${n}`,
            `Outlet plug sheet ${n}`,
            [headerX + headerDepth / 2 + PLUG_MM / 2, y, elevation + height / 2],
            [PLUG_MM, width, height],
          ),
        );
      }
      const plenumZ = forced ? elevation - plenum / 2 : top + plenum / 2;
      parts.push(boxPart(`plenum-${n}`, `Plenum ${n}`, [0, y, plenumZ], [length, width, plenum]));
      const ringBase = forced ? elevation - plenum - RING_HEIGHT_MM : top + plenum;
      for (let fan = 0; fan < params.fansPerBay; fan++)
        parts.push(
          cylinderPart(
            `fan-ring-${n}-${fan + 1}`,
            `Fan ring ${n}.${fan + 1}`,
            [-length / 2 + ((fan + 0.5) * length) / params.fansPerBay, y, ringBase],
            params.fanDiameterMm,
            RING_HEIGHT_MM,
          ),
        );
      nozzles.push(
        { mark: `I${n}`, service: 'inlet', dn: params.headers.inletDn, position: [-headerX, y, top + 200], direction: [0, 0, 1] },
        { mark: `O${n}`, service: 'outlet', dn: params.headers.outletDn, position: [headerX, y, top + 200], direction: [0, 0, 1] },
      );
    }
    for (let line = 0; line <= params.bays; line++)
      for (const side of [-1, 1])
        parts.push(
          boxPart(
            `column-${line + 1}${side < 0 ? 'a' : 'b'}`,
            'Structure column',
            [side * headerX, (line - params.bays / 2) * width, elevation / 2],
            [COLUMN_MM, COLUMN_MM, elevation],
          ),
        );
    const warnings =
      params.fanDiameterMm > width
        ? [
            {
              code: 'EQP_FAN_WIDER_THAN_BUNDLE',
              message: `fan ${params.fanDiameterMm} mm is wider than the bundle ${width} mm: the fan rings overhang the bay`,
            },
          ]
        : [];
    return commitAssembly(
      doc,
      'add_air_cooler',
      params,
      {
        type: 'air_cooler',
        parts,
        nozzles,
        parameters: {
          bays: params.bays,
          tubeLengthMm: length,
          bundleWidthMm: width,
          bundleHeightMm: height,
          fansPerBay: params.fansPerBay,
          fanDiameterMm: params.fanDiameterMm,
          elevationMm: elevation,
          headerDepthMm: headerDepth,
          draft,
        },
        rotating: false,
        rating: ratingOf(params, defaulted),
        weightKg: params.weightKg,
        defaulted,
      },
      ({ tag }) =>
        `${tag} air cooler, ${params.bays} bay(s) of ${length} x ${width} mm, ${params.fansPerBay} fan(s) of ${params.fanDiameterMm} mm per bay (${draft} draft), bundle bottom at ${elevation} mm, inlet DN${params.headers.inletDn} / outlet DN${params.headers.outletDn}${warnings.length > 0 ? `; warning: ${warnings[0]?.message}` : ''}.`,
      { bays: params.bays, nozzles: nozzles.length, warnings },
    );
  },
});
