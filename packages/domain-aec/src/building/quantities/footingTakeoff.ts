/** Takeoff lines of one pad footing: concrete, plinths, grout and bottom mat reinforcement. */

import type { FootingElement } from '@aec/building/types';
import { footingFeet } from '../../industrial/foundations/footingGroup';
import { footingRebarMass, type scaleFor, type TakeoffAccumulator } from './takeoffBasics';

/** Mass (kg) of the top bars along the column line of a combined pad incl. 10% laps; 0 without topReinforcement. */
function topRebarMass(footing: FootingElement, scale: ReturnType<typeof scaleFor>): number {
  const top = footing.topReinforcement;
  if (top === undefined) return 0;
  const [along, across] = top.direction === 'x' ? [footing.width, footing.length] : [footing.length, footing.width];
  const [d, spacing, cover, run, wide] = [top.barDiameter, top.spacing, top.cover, along, across].map(scale.length) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const bars = Math.max(0, Math.floor((wide - 2 * cover) / spacing) + 1);
  return bars * Math.max(0, run - 2 * cover) * ((Math.PI * d ** 2) / 4) * 7850 * 1.1;
}

export function addFootingTakeoff(takeoff: TakeoffAccumulator, footing: FootingElement, scale: ReturnType<typeof scaleFor>): void {
  takeoff.add('footing', footing.material, `Pad footings, ${footing.material}`, [
    ['ea', 'count', 1],
    ['m3', 'volume', scale.volume(footing.width * footing.length * footing.thickness)],
  ]);
  const { plinth, grout } = footing;
  const feet = footingFeet(footing).length;
  if (plinth !== undefined && plinth.height > 0)
    takeoff.add('footing', 'plinth', `Footing plinths, ${footing.material}`, [
      ['ea', 'count', feet],
      ['m3', 'volume', scale.volume(feet * plinth.width * plinth.length * plinth.height)],
    ]);
  if (plinth !== undefined && grout !== undefined && grout > 0)
    takeoff.add('footing', 'grout', 'Footing grout', [['m3', 'volume', scale.volume(feet * plinth.width * plinth.length * grout)]]);
  const rebar = footingRebarMass(footing, scale);
  const topMass = topRebarMass(footing, scale);
  if (rebar + topMass > 0)
    takeoff.add('footing', 'rebar', 'Pad footing reinforcement B500', [['kg', 'mass (both ways, 10% laps)', rebar + topMass]]);
}
