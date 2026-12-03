import { maxOf, minOf } from '@lib/arrayExtrema';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec2 } from '@core/model/vectors';
import { toMm } from '@core/model/units';
import type { EquipmentElement } from '@aec/building/types';
import { elementsOf, getBuilding, isVec2, toVec2 } from '../../../building/model';
import { locationInput, placeAt, resolveLocation } from '../commands/frameInput';
import type { CadDocument } from '@core/model/types';
import { planRotationRadians, type AngleConvention } from '../commands/angles';
import { findEquipment } from '../commands/equipmentRef';
import { placementShape } from '../commands/newEquipment';
import { refuse } from '../model';
import { boxPart } from './assemblyKit';
import { commitAssembly } from './assemblyCommit';

const SKID_HEIGHT_MM = 250;
const MARGIN_MM = 300;

/** Plan corners (world) of the footprint of `element`. */
function corners(element: EquipmentElement): Vec2[] {
  const [cos, sin] = [Math.cos(element.angle), Math.sin(element.angle)];
  return (
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const
  ).map(([sx, sy]): Vec2 => {
    const [x, y] = [(sx * element.size[0]) / 2, (sy * element.size[1]) / 2];
    return [element.location[0] + cos * x - sin * y, element.location[1] + sin * x + cos * y];
  });
}

interface Footprint {
  readonly length: number;
  readonly width: number;
  readonly location: unknown;
  readonly frame: string | undefined;
}

/** The skid footprint covering the children + margin (in the skid frame, world placement), or the reason it cannot be derived. */
function derivedFootprint(
  doc: CadDocument,
  kids: readonly EquipmentElement[],
  params: {
    location?: unknown;
    frame?: string | undefined;
    planRotationDeg?: number | undefined;
    angleConvention?: AngleConvention | undefined;
  },
  marginMm: number,
): Footprint | { readonly error: string; readonly path: string } {
  if (kids.length === 0) return { error: 'give children, or lengthMm and widthMm with location', path: 'children' };
  const hasLocation = params.location !== undefined && isVec2(params.location);
  if (!hasLocation && params.frame !== undefined && params.frame !== 'world')
    return { error: 'a skid derived from its children without a location is placed in the world frame', path: 'frame' };
  const points = kids.flatMap(corners);
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  const middle: Vec2 = [(minOf(xs) + maxOf(xs)) / 2, (minOf(ys) + maxOf(ys)) / 2];
  const rotation = planRotationRadians(params.planRotationDeg ?? 0, params.angleConvention ?? 'north_cw');
  const placed = hasLocation ? placeAt(doc, params.frame, toVec2(params.location as never), rotation) : null;
  if (typeof placed === 'string') return { error: placed, path: 'frame' };
  const centre = placed === null ? middle : placed.location;
  const angle = placed === null ? rotation : placed.angle;
  const [cos, sin] = [Math.cos(-angle), Math.sin(-angle)];
  const local = points.map(
    (p): Vec2 => [cos * (p[0] - centre[0]) - sin * (p[1] - centre[1]), sin * (p[0] - centre[0]) + cos * (p[1] - centre[1])],
  );
  const reach = (axis: 0 | 1): number => maxOf(local.map((p) => Math.abs(p[axis])));
  return {
    length: toMm(doc, 2 * reach(0)) + 2 * marginMm,
    width: toMm(doc, 2 * reach(1)) + 2 * marginMm,
    location: hasLocation ? params.location : middle,
    frame: hasLocation ? params.frame : 'world',
  };
}

/**
 * @affects creates 1 equipment element (plant template 'assembly', type skid) plus one derived base box on layer Q-EQPM tagged element:<id>; the children are referenced by tag, not moved
 * @invariant the skid base sits on the level floor (z 0..heightMm); without lengthMm / widthMm the footprint is the smallest rectangle (in the skid frame, plan rotation as given) covering every child footprint + margin, centred on the children; a derived skid is placed in the world frame; a child belongs to one skid; the skid weight is its own (children keep their weights)
 * @failure duplicate tag, a child that is not equipment / is a skid / is already on another skid (EQP_NOT_FOUND / EQP_PARAM_INVALID), neither children nor lengthMm + widthMm + location, dimensions <= 0 -> coded refusal with the param path
 */
export const addSkid = defineCommand({
  name: 'add_skid',
  description:
    'Create a box skid (equipment element with a tag) that carries child equipment: children = tags of existing equipment (a pump and its driver, a compressor set ...). Give lengthMm and widthMm (with ' +
    'location, the middle of the skid) or let them be derived from the children: the smallest rectangle covering all child footprints plus marginMm (default 300) on every side, centred on them ' +
    '(derived skids are placed in the world frame; the plan rotation applies). heightMm is the base steel height (default 250). The children stay where they are (the skid is a base under them, listed in ' +
    'data.children with their weight): it does not move or re-elevate them, and a child can belong to one skid only. The skid is an envelope, not a steel design: weightKg is its own steel weight (children ' +
    'keep their own, so floor loads do not double count). Foundations: add_equipment_foundation under the skid. Returns elementId, tag, children[{ tag, id, weightKg }], size, defaulted[], weightKg, ports. Dimensions in mm, location / clearance in document units.',
  params: z.object({
    ...placementShape,
    location: locationInput('Plan position [x, y] of the middle of the skid (document units). Required without children.').optional(),
    lengthMm: z.number().positive().optional().describe('Skid length along its X, mm. Derived from the children when omitted.'),
    widthMm: z.number().positive().optional().describe('Skid width along its Y, mm. Derived from the children when omitted.'),
    heightMm: z.number().positive().optional().describe('Base steel height, mm. Default 250 (reported in defaulted).'),
    marginMm: z
      .number()
      .min(0)
      .optional()
      .describe('Margin around the children when the size is derived, mm. Default 300 (reported in defaulted).'),
    children: z.array(z.string().min(1)).optional().describe('Tags (or element ids) of the equipment the skid carries.'),
    weightKg: z.number().positive().optional().describe('Own weight of the skid steel, kg (none is assumed).'),
  }),
  run: (doc, given): CommandResult => {
    const fail = (code: string, message: string, path: string, ids: string[] = []): CommandResult =>
      refuse(doc, 'add_skid', code, message, ids, [path]);
    const located = given.location === undefined ? { location: undefined } : resolveLocation(doc, given.frame, given.location);
    if ('error' in located) return fail('EQP_PARAM_INVALID', located.error, 'location');
    const params = { ...given, location: located.location as Vec2 | undefined };
    const building = getBuilding(doc);
    const defaulted: string[] = [];
    const kids: EquipmentElement[] = [];
    for (const key of params.children ?? []) {
      const child = findEquipment(building, key);
      if (child === undefined) return fail('EQP_NOT_FOUND', `no equipment with tag or id '${key}'`, 'children');
      if (child.plant?.template.kind === 'assembly' && child.plant.template.type === 'skid')
        return fail('EQP_PARAM_INVALID', `${child.mark} is a skid: a skid does not carry a skid`, 'children', [child.id]);
      const owner = elementsOf(building, 'equipment').find((other) => {
        const template = other.plant?.template;
        return template?.kind === 'assembly' && template.type === 'skid' && (template.children ?? []).includes(child.id);
      });
      if (owner !== undefined)
        return fail('EQP_PARAM_INVALID', `${child.mark} is already on skid ${owner.mark}`, 'children', [child.id, owner.id]);
      if (!kids.includes(child)) kids.push(child);
    }
    const marginMm = params.marginMm ?? MARGIN_MM;
    if (params.marginMm === undefined && kids.length > 0) defaulted.push(`marginMm = ${MARGIN_MM}`);
    const height = params.heightMm ?? SKID_HEIGHT_MM;
    if (params.heightMm === undefined) defaulted.push(`heightMm = ${SKID_HEIGHT_MM}`);
    const footprint =
      params.lengthMm !== undefined && params.widthMm !== undefined
        ? { length: params.lengthMm, width: params.widthMm, location: params.location as unknown, frame: params.frame }
        : derivedFootprint(doc, kids, params, marginMm);
    if ('error' in footprint) return fail('EQP_PARAM_INVALID', footprint.error, footprint.path);
    const { length, width, location, frame } = footprint;
    if (location === undefined)
      return fail('EQP_PARAM_INVALID', 'give location (the middle of the skid) with lengthMm and widthMm', 'location');
    return commitAssembly(
      doc,
      'add_skid',
      { ...params, location, ...(frame === undefined ? {} : { frame }) },
      {
        type: 'skid',
        parts: [boxPart('base', 'Skid base', [0, 0, height / 2], [length, width, height])],
        nozzles: [],
        parameters: { lengthMm: length, widthMm: width, heightMm: height },
        rotating: false,
        rating: 'CL150',
        weightKg: params.weightKg,
        children: kids.map((child) => child.id),
        defaulted,
      },
      ({ tag }) =>
        `${tag} skid ${length} x ${width} x ${height} mm carrying ${kids.length} equipment${kids.length > 0 ? ` (${kids.map((child) => child.mark).join(', ')})` : ''}.`,
      {
        children: kids.map((child) => ({ tag: child.mark, id: child.id, weightKg: child.weight })),
        lengthMm: length,
        widthMm: width,
        heightMm: height,
      },
    );
  },
});
