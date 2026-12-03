/** Nodes whose spun mode shapes a spin sweep writes to the `.frd` (14 FLL-D33): a deterministic even sample, so the file stays bounded. */

import type { DeckContext } from './context';
import { modesOf } from './eigen';

/** Name of the node set of the sample (written before the first step, named by `*NODE FILE, NSET=`). */
export const SPIN_MAC_NSET = 'NSPINMAC';

/** llull defaults (reported in data.sweep.tracking): at most this many mesh nodes carry the spun mode shapes of the MAC pairing. */
export const SPIN_MAC_NODE_CAP = 2000;
/** Size of one nodal displacement line of the `.frd` (` -1`, a 10-character node id, three 12-character values, newline), measured on ccx 2.21. */
const FRD_BYTES_PER_NODE_VALUE = 50;
/** llull default: a sweep whose spun mode shapes would exceed this estimated size is solved WITHOUT them (tracking falls back to sorted modes, stated in the report). */
export const SPIN_SHAPES_BUDGET_BYTES = 64 * 1024 * 1024;

/** Written nodes per mesh node of a beam / shell / plane part: ccx writes the expanded 3D nodes of those (measured on ccx 2.21: 33 line nodes of a B32 blade gave 200 nodes, 6.1 each); a conservative factor. */
const EXPANSION_PER_NODE = 8;

/** Where the spun mode shapes are written: `nodes` is the node set (`null`: every node, no `*NODE FILE` set), `count` the number of written nodes (an estimate for expanded parts). */
export interface SpinSample {
  readonly nodes: readonly number[] | null;
  readonly count: number;
}

/**
 * The nodes that write spun mode shapes. A solid-only model: all mesh nodes up to SPIN_MAC_NODE_CAP, else SPIN_MAC_NODE_CAP of them at evenly spaced positions of the id-sorted list
 * (index floor(i x n / cap)). A model with a beam / shell / plane part writes EVERY node: ccx writes the expanded nodes of those parts, whose ids are not the mesh ids (measured on ccx 2.21: a
 * `*NODE FILE, NSET=` of the line-node ids of a B32 blade wrote no node at all), so no set can name them; those models are small (a line or surface mesh). null when the estimated size of the spun shapes
 * (written nodes x modes x speeds x 50 bytes) exceeds SPIN_SHAPES_BUDGET_BYTES.
 * @invariant a pure function of the mesh and the case, so the deck is reproducible
 */
export function spinMacSample(ctx: DeckContext): SpinSample | null {
  const ids = ctx.mesh.nodes.map((node) => node[0]).sort((a, b) => a - b);
  const expanded = Object.values(ctx.analysis.parts).some((idealization) => idealization.kind !== 'solid');
  const sample = expanded
    ? null
    : ids.length <= SPIN_MAC_NODE_CAP
      ? ids
      : Array.from({ length: SPIN_MAC_NODE_CAP }, (_, index) => ids[Math.floor((index * ids.length) / SPIN_MAC_NODE_CAP)] ?? Number.NaN);
  const count = sample === null ? ids.length * EXPANSION_PER_NODE : sample.length;
  const speeds = ctx.analysis.spinSweep?.rpm.length;
  if (speeds === undefined || count === 0) return null;
  return count * modesOf(ctx) * speeds * FRD_BYTES_PER_NODE_VALUE > SPIN_SHAPES_BUDGET_BYTES ? null : { nodes: sample, count };
}
