/** Evaluates a trench into its excavation body (a closed mesh, lofted through the section at every station), the plan centreline and a label. */

import type { Entity, MeshData, Vec3 } from '@core/model/types';
import type { TrenchObject } from '@aec/civil/types';
import { civilMesh, civilPolyline, civilText } from '../entities';
import { labelHeight, type CivilContext } from '../context';
import { groundOf, ringAt, trenchStations } from './geometry';

/** Closed mesh of the rings (outward normals): lofted sides, the start cap facing back and the end cap facing forward. */
export function loftRings(rings: ReadonlyArray<readonly [Vec3, Vec3, Vec3, Vec3]>): MeshData {
  const positions = rings.flatMap((ring) => ring.flatMap((vertex) => [...vertex]));
  const indices: number[] = [0, 1, 2, 0, 2, 3];
  for (let i = 0; i + 1 < rings.length; i++)
    for (let k = 0; k < 4; k++) {
      const [a, a1] = [4 * i + k, 4 * i + ((k + 1) % 4)];
      const [b, b1] = [4 * (i + 1) + k, 4 * (i + 1) + ((k + 1) % 4)];
      indices.push(a, b, b1, a, b1, a1);
    }
  const last = 4 * (rings.length - 1);
  indices.push(last, last + 2, last + 1, last, last + 3, last + 2);
  return { positions, indices };
}

export function evaluateTrench(context: CivilContext, trench: TrenchObject): Entity[] {
  const stations = trenchStations(trench, groundOf(context.civil, trench));
  if (stations.length < 2) return [];
  const half = trench.section.bottomWidth / 2;
  const body = loftRings(stations.map((station) => ringAt(station, half)));
  const plan = stations.map((station) => station.point);
  const middle = stations[Math.floor(stations.length / 2)] ?? stations[0];
  const middleGround = middle === undefined ? 0 : middle.ground;
  return [
    civilMesh(trench, 'body', trench.name, 'trench', body),
    civilPolyline(trench, 'centreline', `${trench.name} centreline`, 'trench', plan, false, middleGround),
    ...(middle === undefined
      ? []
      : [
          civilText(
            trench,
            'label',
            trench.name,
            'annotation',
            [middle.point[0], middle.point[1], middle.ground],
            labelHeight(context.doc),
          ),
        ]),
  ];
}
