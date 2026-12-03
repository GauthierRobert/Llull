import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../model';
import { NECK_MM, boxPart, cylinderPart, type RawNozzle, type RawPart } from './assemblyKit';
import { locationParam } from '../commands/newEquipment';
import { assemblyShape, commitAssembly, ratingOf } from './assemblyCommit';

const LEG_HEIGHT_MM = 1500;
const LEG_MM = 300;
const BURNER_DN = 150;
const CONVECTION_RATIO = 0.25;

/**
 * @affects creates 1 equipment element (plant template 'assembly', type fired_heater) plus derived boxes / cylinders (firebox, stack, legs) and the burner and
 *   process coil nozzles on layer Q-EQPM tagged element:<id>
 * @invariant frame origin = middle of the plan bounding box (the firebox centre), floor z = 0, firebox bottom at `legHeightMm`; burners B1..Bn on the firebox floor facing down, coil inlet CI on the -X side and outlet CO on the +X side at mid-height; the stack stands on the firebox top at its centre
 * @failure duplicate tag, a box heater without firebox length / width, a cylindrical one without diameter, dimensions <= 0, burners < 1, unknown rating / DN -> coded refusal with the param path
 */
export const addFiredHeater = defineCommand({
  name: 'add_fired_heater',
  description:
    'Create a parametric fired heater (equipment element with a tag): a firebox raised on four legs, a convection section on the firebox and a stack on top, and the burner and process coil nozzles. type "box": give ' +
    'firebox.lengthMm (along X) and widthMm; type "cylindrical": give firebox.diameterMm; both need firebox.heightMm. The stack is stackDiameterMm wide and stackHeightMm high above ' +
    'the firebox top. Burners: burners { count, dn } (default 2 x DN150, reported in defaulted) are vertical nozzles under the firebox floor, marks B1..Bn spread evenly along X. The process coil ' +
    'has coil { inletDn, outletDn }: nozzles CI (side -X, service "coil inlet") and CO (side +X, "coil outlet") at mid-height of the firebox. The firebox sits legHeightMm above the floor ' +
    '(default 1500, reported in defaulted). The geometry is an ENVELOPE (no radiant / convection section, no coil model): weightKg is the vendor weight (none is assumed). Location is the middle of the plan bounding box. ' +
    'Returns elementId, tag, type, firebox, burners, nozzles, defaulted[], weightKg, size, ports. Dimensions in mm, location / clearance in document units.',
  params: z.object({
    ...assemblyShape,
    location: locationParam('the middle of the fired heater plan bounding box (the firebox centre)'),
    type: z
      .enum(['box', 'cylindrical'])
      .describe('box: rectangular firebox (lengthMm x widthMm). cylindrical: round firebox (diameterMm).'),
    firebox: z
      .object({
        lengthMm: z.number().positive().optional().describe('Box heater: firebox length along X, mm.'),
        widthMm: z.number().positive().optional().describe('Box heater: firebox width along Y, mm.'),
        diameterMm: z.number().positive().optional().describe('Cylindrical heater: firebox diameter, mm.'),
        heightMm: z.number().positive().describe('Firebox height, mm.'),
      })
      .describe('Firebox dimensions.'),
    stackDiameterMm: z.number().positive().describe('Stack diameter, mm.'),
    stackHeightMm: z.number().positive().describe('Stack height above the firebox top, mm.'),
    convectionHeightMm: z
      .number()
      .positive()
      .optional()
      .describe(
        'Height of the convection section above the radiant firebox (a box over the firebox, 60 % of its width), mm. Default 0.25 x firebox height (reported in defaulted).',
      ),
    legHeightMm: z
      .number()
      .positive()
      .optional()
      .describe('Height of the firebox bottom above the floor, mm. Default 1500 (reported in defaulted).'),
    burners: z
      .object({
        count: z.number().int().min(1).max(24).describe('Number of burners, 1..24.'),
        dn: z.number().int().positive().describe('Burner nozzle DN.'),
      })
      .optional()
      .describe('Burners on the firebox floor. Default 2 x DN150 (reported in defaulted).'),
    coil: z
      .object({
        inletDn: z.number().int().positive().describe('DN of the process coil inlet nozzle.'),
        outletDn: z.number().int().positive().describe('DN of the process coil outlet nozzle.'),
      })
      .describe('Process coil connections.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, path: string): CommandResult => refuse(doc, 'add_fired_heater', code, message, [], [path]);
    const defaulted: string[] = [];
    const { firebox } = params;
    const box = params.type === 'box';
    if (box && (firebox.lengthMm === undefined || firebox.widthMm === undefined))
      return fail('EQP_PARAM_INVALID', 'a box heater needs firebox.lengthMm and firebox.widthMm', 'firebox.lengthMm');
    if (!box && firebox.diameterMm === undefined)
      return fail('EQP_PARAM_INVALID', 'a cylindrical heater needs firebox.diameterMm', 'firebox.diameterMm');
    const length = box ? (firebox.lengthMm as number) : (firebox.diameterMm as number);
    const width = box ? (firebox.widthMm as number) : (firebox.diameterMm as number);
    if (params.legHeightMm !== undefined && params.legHeightMm < NECK_MM)
      return fail(
        'EQP_PARAM_INVALID',
        `legHeightMm ${params.legHeightMm} leaves no room for the burner nozzles (needs at least ${NECK_MM} mm)`,
        'legHeightMm',
      );
    const legHeight = params.legHeightMm ?? LEG_HEIGHT_MM;
    if (params.legHeightMm === undefined) defaulted.push(`legHeightMm = ${LEG_HEIGHT_MM}`);
    const burners = params.burners ?? { count: 2, dn: BURNER_DN };
    if (params.burners === undefined) defaulted.push(`burners = 2 x DN${BURNER_DN}`);
    const radiantTop = legHeight + firebox.heightMm;
    const convectionHeight = params.convectionHeightMm ?? firebox.heightMm * CONVECTION_RATIO;
    if (params.convectionHeightMm === undefined) defaulted.push(`convectionHeightMm = ${CONVECTION_RATIO} x firebox height`);
    const top = radiantTop + convectionHeight;
    const parts: RawPart[] = [
      box
        ? boxPart('firebox', 'Firebox', [0, 0, legHeight + firebox.heightMm / 2], [length, width, firebox.heightMm])
        : cylinderPart('firebox', 'Firebox', [0, 0, legHeight], length, firebox.heightMm),
      boxPart('convection', 'Convection section', [0, 0, radiantTop + convectionHeight / 2], [length, width * 0.6, convectionHeight]),
      cylinderPart('stack', 'Stack', [0, 0, top], params.stackDiameterMm, params.stackHeightMm),
    ];
    for (const [k, [sx, sy]] of (
      [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ] as const
    ).entries())
      parts.push(
        boxPart(
          `leg-${k + 1}`,
          'Leg',
          box
            ? [(sx * (length - LEG_MM)) / 2, (sy * (width - LEG_MM)) / 2, legHeight / 2]
            : [(sx * (length / 2 - LEG_MM)) / Math.SQRT2, (sy * (length / 2 - LEG_MM)) / Math.SQRT2, legHeight / 2],
          [LEG_MM, LEG_MM, legHeight],
        ),
      );
    const nozzles: RawNozzle[] = Array.from(
      { length: burners.count },
      (_unused, k): RawNozzle => ({
        mark: `B${k + 1}`,
        service: 'burner',
        dn: burners.dn,
        position: [((k + 0.5) / burners.count - 0.5) * length * 0.6, 0, legHeight - 200],
        direction: [0, 0, -1],
      }),
    );
    const mid = legHeight + firebox.heightMm / 2;
    nozzles.push(
      { mark: 'CI', service: 'coil inlet', dn: params.coil.inletDn, position: [-length / 2 - 200, 0, mid], direction: [-1, 0, 0] },
      { mark: 'CO', service: 'coil outlet', dn: params.coil.outletDn, position: [length / 2 + 200, 0, mid], direction: [1, 0, 0] },
    );
    return commitAssembly(
      doc,
      'add_fired_heater',
      params,
      {
        type: 'fired_heater',
        parts,
        nozzles,
        parameters: {
          heaterType: params.type,
          fireboxLengthMm: length,
          fireboxWidthMm: width,
          fireboxHeightMm: firebox.heightMm,
          stackDiameterMm: params.stackDiameterMm,
          stackHeightMm: params.stackHeightMm,
          legHeightMm: legHeight,
          burnerCount: burners.count,
        },
        rotating: false,
        rating: ratingOf(params, defaulted),
        weightKg: params.weightKg,
        defaulted,
      },
      ({ tag }) =>
        `${tag} ${params.type} fired heater, firebox ${length} x ${width} x ${firebox.heightMm} mm on ${legHeight} mm legs, stack ${params.stackDiameterMm} x ${params.stackHeightMm} mm, ${burners.count} burner(s) DN${burners.dn}, coil DN${params.coil.inletDn} / DN${params.coil.outletDn}.`,
      { heaterType: params.type, burners: burners.count, nozzles: nozzles.length },
    );
  },
});
