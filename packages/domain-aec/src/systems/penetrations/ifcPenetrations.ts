/**
 * IFC4 penetrations (FR-S3P-18 / §7.1): per provision that is not rejected and still has its crossing, an IfcOpeningElement (extruded along the service axis through the host) related to
 * the host product by IfcRelVoidsElement; a sleeve provision adds an IfcPipeSegment (PredefinedType USERDEFINED, ObjectType SLEEVE: hollow section, 3 mm wall around the inner size)
 * filling the opening (IfcRelFillsElement), contained in the building. The void of a sleeve is the sleeve outer size (inner + 3 mm wall). A provision not yet approved (status requested) is NOT a void: it exports as an IfcBuildingElementProxy PROVISIONFORVOID with the same body. Pset_llullPenetration carries status, type, service, size and firestop.
 * @invariant pure; same document -> same entities in provision order; a provision whose host has no product is skipped
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import {
  addPropertySet,
  circleProfile,
  extrusion,
  framePlacement,
  ifcReal,
  ifcString,
  point2,
  rectangleProfile,
  shape,
  type Context,
} from '../../building/exchange/ifcStep';
import { findCrossings, matchProvisions } from './crossings';
import { getPenetrations, provisionsOf, type Provision } from './model';

/** Wall of a sleeve, mm. */
export const SLEEVE_WALL_MM = 3;
const MARGIN_MM = 10;

function profileOf(context: Context, provision: Provision, hollow: boolean): string {
  const { writer } = context;
  const [width, height] = provision.sizeMm;
  const position = writer.add(`IFCAXIS2PLACEMENT2D(${point2(context, [0, 0])},$)`);
  if (provision.shape === 'round')
    return hollow
      ? writer.add(`IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,${position},${ifcReal(width / 2 + SLEEVE_WALL_MM)},${ifcReal(SLEEVE_WALL_MM)})`)
      : circleProfile(context, width / 2 + (provision.type === 'sleeve' ? SLEEVE_WALL_MM : 0));
  return hollow
    ? writer.add(
        `IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,${position},${ifcReal(width + 2 * SLEEVE_WALL_MM)},${ifcReal(height + 2 * SLEEVE_WALL_MM)},${ifcReal(SLEEVE_WALL_MM)},$,$)`,
      )
    : rectangleProfile(
        context,
        [0, 0],
        width + (provision.type === 'sleeve' ? 2 * SLEEVE_WALL_MM : 0),
        height + (provision.type === 'sleeve' ? 2 * SLEEVE_WALL_MM : 0),
      );
}

/** Writes the openings and sleeves; returns how many products (openings + sleeves) were written. */
export function writePenetrations(
  context: Context,
  doc: CadDocument,
  buildingPlacement: string,
  buildingRef: string,
  productRefs: ReadonlyMap<string, string>,
): number {
  const provisions = provisionsOf(getPenetrations(doc)).filter((provision) => provision.status !== 'rejected');
  if (doc.units !== 'mm' || provisions.length === 0) return 0;
  const { writer } = context;
  const found = findCrossings(doc);
  const matched = matchProvisions(found.crossings, provisions);
  const crossingOf = new Map(
    [...matched].map(([key, provision]) => [provision.id, found.crossings.find((crossing) => crossing.key === key)]),
  );
  const sleeves: string[] = [];
  const proxies: string[] = [];
  let count = 0;
  for (const provision of provisions) {
    const crossing = crossingOf.get(provision.id);
    const host = productRefs.get(provision.hostId);
    if (crossing === undefined || host === undefined) continue;
    const start: Vec3 = [
      crossing.entry[0] - crossing.axis[0] * MARGIN_MM,
      crossing.entry[1] - crossing.axis[1] * MARGIN_MM,
      crossing.entry[2] - crossing.axis[2] * MARGIN_MM,
    ];
    const depth = crossing.thicknessMm + 2 * MARGIN_MM;
    const local = framePlacement(context, buildingPlacement, start, crossing.axis, crossing.u);
    const solid = shape(context, [extrusion(context, profileOf(context, provision, false), context.mm(depth))]);
    const voided = provision.status === 'approved' || provision.status === 'built';
    const opening = writer.add(
      voided
        ? `IFCOPENINGELEMENT('${context.guid(`${provision.id}:opening`)}',$,${ifcString(`Opening ${provision.sourceId}`)},$,$,${local},${solid},$,.OPENING.)`
        : `IFCBUILDINGELEMENTPROXY('${context.guid(`${provision.id}:opening`)}',$,${ifcString(`Provision ${provision.sourceId}`)},$,$,${local},${solid},${ifcString(provision.id)},.PROVISIONFORVOID.)`,
    );
    if (voided) writer.add(`IFCRELVOIDSELEMENT('${context.guid(`${provision.id}:voids`)}',$,$,$,${host},${opening})`);
    else proxies.push(opening);
    count += 1;
    const properties = [
      `IFCPROPERTYSINGLEVALUE('Status',$,IFCLABEL(${ifcString(provision.status)}),$)`,
      `IFCPROPERTYSINGLEVALUE('Type',$,IFCLABEL(${ifcString(provision.type)}),$)`,
      `IFCPROPERTYSINGLEVALUE('Service',$,IFCLABEL(${ifcString(`${provision.serviceKind} ${provision.sourceId}`)}),$)`,
      `IFCPROPERTYSINGLEVALUE('InnerWidthMm',$,IFCLENGTHMEASURE(${ifcReal(provision.sizeMm[0])}),$)`,
      `IFCPROPERTYSINGLEVALUE('InnerHeightMm',$,IFCLENGTHMEASURE(${ifcReal(provision.sizeMm[1])}),$)`,
      `IFCPROPERTYSINGLEVALUE('ClearanceMm',$,IFCLENGTHMEASURE(${ifcReal(provision.clearanceMm)}),$)`,
      ...(provision.requiredRatingMin === undefined
        ? []
        : [`IFCPROPERTYSINGLEVALUE('RequiredFireRatingMin',$,IFCREAL(${ifcReal(provision.requiredRatingMin)}),$)`]),
      ...(provision.firestop === undefined
        ? []
        : [
            `IFCPROPERTYSINGLEVALUE('Firestop',$,IFCLABEL(${ifcString(provision.firestop.product)}),$)`,
            `IFCPROPERTYSINGLEVALUE('FirestopRatingMin',$,IFCREAL(${ifcReal(provision.firestop.ratingMin)}),$)`,
          ]),
    ];
    addPropertySet(context, { id: provision.id, ref: opening }, 'Pset_llullPenetration', properties);
    if (provision.type !== 'sleeve' || !voided) continue;
    const half = provision.sleeveLengthMm / 2;
    const sleeveStart: Vec3 = [
      provision.point[0] - provision.axis[0] * half,
      provision.point[1] - provision.axis[1] * half,
      provision.point[2] - provision.axis[2] * half,
    ];
    const sleeveLocal = framePlacement(context, buildingPlacement, sleeveStart, provision.axis, provision.uAxis);
    const sleeveShape = shape(context, [extrusion(context, profileOf(context, provision, true), context.mm(provision.sleeveLengthMm))]);
    const sleeve = writer.add(
      `IFCPIPESEGMENT('${context.guid(`${provision.id}:sleeve`)}',$,${ifcString(`Sleeve ${provision.sourceId}`)},$,${ifcString('SLEEVE')},${sleeveLocal},${sleeveShape},${ifcString(provision.id)},.USERDEFINED.)`,
    );
    writer.add(`IFCRELFILLSELEMENT('${context.guid(`${provision.id}:fills`)}',$,$,$,${opening},${sleeve})`);
    addPropertySet(context, { id: `${provision.id}:sleeve`, ref: sleeve }, 'Pset_llullPenetration', properties);
    sleeves.push(sleeve);
    count += 1;
  }
  const contained = [...sleeves, ...proxies];
  if (contained.length > 0)
    writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:sleeves')}',$,$,$,(${contained.join(',')}),${buildingRef})`,
    );
  return count;
}
