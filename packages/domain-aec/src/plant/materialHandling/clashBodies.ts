/**
 * Clash bodies of conveyors and chutes: one oriented box per chord of the conveyor structure (stringer width x belt trough + stringer depth, group = the conveyor, kind `solid`) and one per chord of a chute stream
 * (group = the chute, connected to the conveyors it joins, so a chute never clashes with its own conveyors).
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { ExternalBody } from '../../industrial/clash/clashSources';
import type { OrientedBox } from '../../industrial/clash/clashBoxes';
import { analyse, analyseChute } from './analysis';
import { chutesOf, conveyorsOf, getMaterialHandling } from './model';

const STRINGER_MARGIN_MM = 150;
const FRAME_DEPTH_MM = 400;

/** Box of the chord from `a` to `b` with the given across / up half sizes (axes: across, up, along). */
function chordBox(a: Vec3, b: Vec3, halfAcross: number, halfUp: number, upOffset: number): OrientedBox | null {
  const delta: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(delta[0], delta[1], delta[2]);
  if (!(length > 1e-9)) return null;
  const d: Vec3 = [delta[0] / length, delta[1] / length, delta[2] / length];
  const reference: Vec3 = Math.abs(d[2]) > 0.999 ? [1, 0, 0] : [0, 0, 1];
  const dot = reference[0] * d[0] + reference[1] * d[1] + reference[2] * d[2];
  const rawUp: Vec3 = [reference[0] - d[0] * dot, reference[1] - d[1] * dot, reference[2] - d[2] * dot];
  const upLength = Math.hypot(rawUp[0], rawUp[1], rawUp[2]) || 1;
  const up: Vec3 = [rawUp[0] / upLength, rawUp[1] / upLength, rawUp[2] / upLength];
  const side: Vec3 = [up[1] * d[2] - up[2] * d[1], up[2] * d[0] - up[0] * d[2], up[0] * d[1] - up[1] * d[0]];
  const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  return {
    center: [mid[0] + up[0] * upOffset, mid[1] + up[1] * upOffset, mid[2] + up[2] * upOffset],
    axes: [side, up, d],
    half: [halfAcross, halfUp, length / 2],
  };
}

export function materialHandlingClashBodies(doc: CadDocument): readonly ExternalBody[] {
  if (doc.units !== 'mm') return [];
  const slice = getMaterialHandling(doc);
  const bodies: ExternalBody[] = [];
  for (const record of conveyorsOf(slice)) {
    const analysis = analyse(record);
    if ('problem' in analysis) continue;
    const stations = analysis.path.stations;
    const half = (record.beltWidthMm + 2 * STRINGER_MARGIN_MM) / 2;
    const trough = analysis.section.troughDepthMm;
    for (let k = 0; k + 1 < stations.length; k++) {
      const box = chordBox(
        (stations[k] as { point: Vec3 }).point,
        (stations[k + 1] as { point: Vec3 }).point,
        half,
        (trough + FRAME_DEPTH_MM) / 2,
        (trough - FRAME_DEPTH_MM) / 2,
      );
      if (box !== null) bodies.push({ id: `${record.id}/seg-${k}`, kind: 'solid', group: record.id, connectedTo: [], box });
    }
  }
  for (const chute of chutesOf(slice)) {
    const analysis = analyseChute(slice, chute);
    if ('problem' in analysis) continue;
    const connected = [chute.fromConveyor, ...('conveyor' in chute.to ? [chute.to.conveyor] : [])];
    const stream = analysis.stream;
    for (let k = 0; k + 1 < stream.length; k++) {
      const box = chordBox(stream[k] as Vec3, stream[k + 1] as Vec3, chute.widthMm / 2, chute.depthMm / 2, 0);
      if (box !== null) bodies.push({ id: `${chute.id}/seg-${k}`, kind: 'solid', group: chute.id, connectedTo: connected, box });
    }
  }
  return bodies;
}
