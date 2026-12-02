import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { fromMm } from '@core/model/units';
import { boxPart, cylinderPart, horizontalCylinderPart, type RawNozzle, type RawPart } from './assemblyKit';
import { locationParam } from '../commands/newEquipment';
import { assemblyShape, commitAssembly, ratingOf } from './assemblyCommit';

const COUPLING_GAP_MM = 150;
const SKID_MARGIN_MM = 300;
const SKID_HEIGHT_MM = 250;
const DEFAULT_CLEARANCE_MM = 1500;
const DRIVER_TYPES = ['electric_motor', 'steam_turbine', 'gas_turbine', 'gas_engine'] as const;

/**
 * @affects creates 1 equipment element (plant template 'assembly', type compressor, rotating) plus derived boxes (skid, driver, casing) and the suction / discharge
 *   nozzles S1 / D1 on layer Q-EQPM tagged element:<id>
 * @invariant shaft along X with the driver at -X and the casing at +X after a 150 mm coupling gap, both on the skid top; frame origin = middle of the plan bounding box, floor z = 0; the element clearance is the maintenance envelope (default 1500 mm); centrifugal: suction horizontal on the +Y side, discharge vertical; reciprocating: both vertical
 * @failure duplicate tag, dimensions <= 0, unknown driver type, unknown rating / DN -> coded refusal with the param path
 */
export const addCompressor = defineCommand({
  name: 'add_compressor',
  description:
    'Create a parametric compressor set (equipment element with a tag) on a skid: a casing box casing { lengthMm, widthMm, heightMm } (centrifugal: a barrel casing lying along the shaft, diameter = the smaller of width and height, on the skid; reciprocating: a crankcase 60 % of the height with two compressor cylinders on top), a driver box (driver.type electric_motor | steam_turbine | gas_turbine | gas_engine, ' +
    'driver.lengthMm, optional widthMm / heightMm defaulting to the casing width / 80 % of the casing height) before it on the shaft after a 150 mm coupling gap, and a skid under both ' +
    '(skid { lengthMm, widthMm, heightMm } or, by default, the machine span + 300 mm on every side and 250 mm high, reported in defaulted). type "centrifugal" (suction horizontal on the +Y side, discharge ' +
    'vertical) or "reciprocating" (both vertical). Ports: "<tag>:S1" suction (DN nozzles.suctionDn) and "<tag>:D1" discharge (DN nozzles.dischargeDn). clearance is the maintenance envelope ' +
    'for check_clashes (default 1500 mm, reported in defaulted). The compressor is rotating equipment for the foundation mass ratio of add_equipment_foundation. The shaft runs along the equipment X, location ' +
    'is the middle of the plan bounding box. Envelope geometry, not a vendor model: weightKg is the vendor weight (none is assumed). Returns elementId, tag, type, driver, skid, maintenanceEnvelope, ' +
    'nozzles, defaulted[], weightKg, size, ports. Dimensions in mm, location / clearance in document units.',
  params: z.object({
    ...assemblyShape,
    location: locationParam('the middle of the compressor skid plan bounding box'),
    type: z
      .enum(['centrifugal', 'reciprocating'])
      .describe('centrifugal: horizontal side suction. reciprocating: vertical suction and discharge.'),
    casing: z
      .object({
        lengthMm: z.number().positive().describe('Casing length along the shaft, mm.'),
        widthMm: z.number().positive().describe('Casing width across the shaft, mm.'),
        heightMm: z.number().positive().describe('Casing height above the skid top, mm.'),
      })
      .describe('Compressor casing envelope.'),
    driver: z
      .object({
        type: z.enum(DRIVER_TYPES).describe('Driver type.'),
        lengthMm: z.number().positive().describe('Driver length along the shaft, mm.'),
        widthMm: z.number().positive().optional().describe('Driver width, mm. Default: the casing width.'),
        heightMm: z.number().positive().optional().describe('Driver height above the skid top, mm. Default: 80 % of the casing height.'),
      })
      .describe('Driver on the same skid.'),
    skid: z
      .object({
        lengthMm: z.number().positive().describe('Skid length, mm.'),
        widthMm: z.number().positive().describe('Skid width, mm.'),
        heightMm: z.number().positive().describe('Skid height, mm.'),
      })
      .optional()
      .describe('Skid under driver and casing. Default: machine span + 300 mm each side, 250 mm high (reported in defaulted).'),
    nozzles: z
      .object({
        suctionDn: z.number().int().positive().describe('DN of the suction nozzle S1.'),
        dischargeDn: z.number().int().positive().describe('DN of the discharge nozzle D1.'),
      })
      .describe('Suction and discharge nozzle sizes.'),
  }),
  run: (doc, params): CommandResult => {
    const defaulted: string[] = [];
    const { casing, driver } = params;
    const driverWidth = driver.widthMm ?? casing.widthMm;
    const driverHeight = driver.heightMm ?? casing.heightMm * 0.8;
    const span = driver.lengthMm + COUPLING_GAP_MM + casing.lengthMm;
    if (params.skid === undefined) defaulted.push(`skid = machine span + ${SKID_MARGIN_MM} mm each side, ${SKID_HEIGHT_MM} mm high`);
    const skid = params.skid ?? {
      lengthMm: span + 2 * SKID_MARGIN_MM,
      widthMm: Math.max(casing.widthMm, driverWidth) + 2 * SKID_MARGIN_MM,
      heightMm: SKID_HEIGHT_MM,
    };
    const top = skid.heightMm;
    const driverCentre = -span / 2 + driver.lengthMm / 2;
    const casingCentre = span / 2 - casing.lengthMm / 2;
    const parts: RawPart[] = [
      boxPart('skid', 'Skid', [0, 0, top / 2], [skid.lengthMm, skid.widthMm, top]),
      boxPart('driver', `Driver (${driver.type})`, [driverCentre, 0, top + driverHeight / 2], [driver.lengthMm, driverWidth, driverHeight]),
    ];
    const centrifugal = params.type === 'centrifugal';
    const barrel = Math.min(casing.widthMm, casing.heightMm);
    const casingTop = top + (centrifugal ? barrel : casing.heightMm);
    if (centrifugal)
      parts.push(
        horizontalCylinderPart('casing', 'Barrel casing (centrifugal)', [casingCentre, 0, top + barrel / 2], casing.lengthMm, barrel),
      );
    else {
      const crank = casing.heightMm * 0.6;
      const block = Math.min(casing.widthMm * 0.35, casing.lengthMm / 3);
      parts.push(
        boxPart('casing', 'Crankcase (reciprocating)', [casingCentre, 0, top + crank / 2], [casing.lengthMm, casing.widthMm, crank]),
      );
      for (const side of [-1, 1])
        parts.push(
          cylinderPart(
            `cylinder-${side < 0 ? 1 : 2}`,
            'Compressor cylinder',
            [casingCentre + (side * casing.lengthMm) / 4, 0, top + crank],
            block,
            casing.heightMm - crank,
          ),
        );
    }
    const nozzles: RawNozzle[] = [
      {
        mark: 'S1',
        service: 'suction',
        dn: params.nozzles.suctionDn,
        position: centrifugal
          ? [casingCentre - casing.lengthMm / 4, barrel / 2 + 200, top + barrel / 2]
          : [casingCentre - casing.lengthMm / 4, 0, casingTop + 200],
        direction: centrifugal ? [0, 1, 0] : [0, 0, 1],
      },
      {
        mark: 'D1',
        service: 'discharge',
        dn: params.nozzles.dischargeDn,
        position: [casingCentre + casing.lengthMm / 4, 0, casingTop + 200],
        direction: [0, 0, 1],
      },
    ];
    const clearance = params.clearance ?? fromMm(doc, DEFAULT_CLEARANCE_MM);
    if (params.clearance === undefined) defaulted.push(`clearance = ${DEFAULT_CLEARANCE_MM} mm (maintenance envelope)`);
    return commitAssembly(
      doc,
      'add_compressor',
      { ...params, clearance },
      {
        type: 'compressor',
        parts,
        nozzles,
        parameters: {
          compressorType: params.type,
          driverType: driver.type,
          casingLengthMm: casing.lengthMm,
          casingWidthMm: casing.widthMm,
          casingHeightMm: casing.heightMm,
          driverLengthMm: driver.lengthMm,
          skidLengthMm: skid.lengthMm,
          skidWidthMm: skid.widthMm,
          skidHeightMm: skid.heightMm,
        },
        rotating: true,
        rating: ratingOf(params, defaulted),
        weightKg: params.weightKg,
        defaulted,
      },
      ({ tag }) =>
        `${tag} ${params.type} compressor (${driver.type} driver ${driver.lengthMm} mm) on a ${skid.lengthMm} x ${skid.widthMm} x ${skid.heightMm} mm skid, suction DN${params.nozzles.suctionDn} / discharge DN${params.nozzles.dischargeDn}, maintenance clearance ${clearance}.`,
      {
        compressorType: params.type,
        driver: { type: driver.type, lengthMm: driver.lengthMm, widthMm: driverWidth, heightMm: driverHeight },
        skid,
        maintenanceEnvelope: { clearance },
        nozzles: nozzles.length,
      },
    );
  },
});
