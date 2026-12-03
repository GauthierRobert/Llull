/** Takeoff lines of one pad footing: concrete, plinths, grout and bottom mat reinforcement. */

import type { FootingElement } from '@aec/building/types';
import { footingFeet } from '../../industrial/foundations/footingGroup';
import { footingRebarMass, type scaleFor, type TakeoffAccumulator } from './takeoffBasics';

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
  if (rebar > 0) takeoff.add('footing', 'rebar', 'Pad footing reinforcement B500', [['kg', 'mass (both ways, 10% laps)', rebar]]);
}
