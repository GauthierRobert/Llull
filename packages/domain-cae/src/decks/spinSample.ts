/** Nodes whose spun mode shapes a spin sweep writes to the `.frd` (14 FLL-D33): a deterministic sample per part, so the file stays bounded. */

import type { CadDocument } from '@core/model/types';
import type { FeMeshArtifact } from '@core/model/analysis';
import { buildDeckContext, type DeckContext } from './context';
import { modesOf } from './eigen';
import { spunModesOf } from './spinModesRequested';

/** Name of the node set of the sample (written before the first step, named by `*NODE FILE, NSET=`). */
export const SPIN_MAC_NSET = 'NSPINMAC';

/** llull defaults (reported in data.sweep.tracking): at most this many mesh nodes carry the spun mode shapes of the MAC pairing. */
export const SPIN_MAC_NODE_CAP = 2000;
/** llull default: every part keeps at least this many sampled nodes (all of them when it has fewer), within the cap, so a small part is not left with a handful of samples by its share of the nodes. */
export const SPIN_MIN_SAMPLES_PER_PART = 50;
/** Size of one nodal displacement line of the `.frd` (` -1`, a 10-character node id, three 12-character values, newline), measured on ccx 2.21. */
const FRD_BYTES_PER_NODE_VALUE = 50;
/** Size of one `PU` line of the `.frd` (` -1`, a 10-character node id, six 12-character values, newline), measured on ccx 2.21: the whirl shapes of a gyroscopic sweep. */
const FRD_BYTES_PER_NODE_PU = 86;
/** llull default: the spun mode shapes may take at most this many estimated bytes of the `.frd`, further reduced to what the results cap leaves after the unspun modes. */
export const SPIN_SHAPES_BUDGET_BYTES = 64 * 1024 * 1024;
/**
 * The results cap the budget works against: the default of `fea_solve` (`MAX_FRD_BYTES` in server/src/fea/feaSolve.ts, 256 MiB); a host that lowers its cap makes a sweep near it trip FEA_RESULTS_TOO_LARGE
 * on the file as before, it is not read back into this estimate.
 */
export const RESULTS_CAP_BYTES = 256 * 1024 * 1024;

/**
 * Written nodes per mesh node of a part, by idealization (the expanded nodes ccx writes, with a margin; measured on ccx 2.21): solid 1; beam 8 (a B32 blade: 33 line nodes gave 200 written nodes, 6.1);
 * shell 3 (S4: 105 nodes gave 210, 2.0; S8: 85 nodes gave 203, 2.4); plane stress / strain 3 (not separately measurable on a hand mesh, the shell factor is kept).
 */
export const WRITTEN_PER_NODE: Readonly<Record<'solid' | 'shell' | 'plane_stress' | 'plane_strain' | 'beam', number>> = {
  solid: 1,
  shell: 3,
  plane_stress: 3,
  plane_strain: 3,
  beam: 8,
};

/** Where the spun mode shapes are written: `nodes` is the node set (`null`: every node, no `*NODE FILE` set), `count` the number of written nodes (an estimate for expanded parts). */
export interface SpinSample {
  readonly nodes: readonly number[] | null;
  readonly count: number;
}

/** Id-sorted mesh node ids of every part (block entity), in entity-id order. */
function nodesByPart(mesh: FeMeshArtifact): readonly { readonly entityId: string; readonly ids: readonly number[] }[] {
  const parts = new Map<string, Set<number>>();
  for (const block of mesh.blocks) {
    const ids = parts.get(block.entityId) ?? new Set<number>();
    for (const element of block.elements) for (const id of element.slice(1)) ids.add(id);
    parts.set(block.entityId, ids);
  }
  return [...parts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([entityId, ids]) => ({ entityId, ids: [...ids].sort((a, b) => a - b) }));
}

/** `quota` ids of `ids` at evenly spaced positions (index floor(i x n / quota)). */
const evenly = (ids: readonly number[], quota: number): number[] =>
  Array.from({ length: quota }, (_, index) => ids[Math.floor((index * ids.length) / quota)] ?? Number.NaN);

/**
 * Sampled nodes of a solid-only model within `cap`: every node when they fit; else each part keeps min(its nodes, SPIN_MIN_SAMPLES_PER_PART, cap / parts) and the rest of the cap is shared
 * in proportion to the nodes the parts have beyond that; inside a part the nodes are taken at evenly spaced positions of its id-sorted list. Shared nodes appear once.
 */
function sampleNodes(parts: readonly { readonly ids: readonly number[] }[], cap: number): number[] {
  const total = new Set(parts.flatMap((part) => part.ids)).size;
  if (total <= cap) return [...new Set(parts.flatMap((part) => part.ids))].sort((a, b) => a - b);
  const shares = parts.map((part) => ({
    ids: part.ids,
    base: Math.min(part.ids.length, SPIN_MIN_SAMPLES_PER_PART, Math.floor(cap / parts.length)),
  }));
  const spare = shares.reduce((sum, share) => sum + share.ids.length - share.base, 0);
  const free = cap - shares.reduce((sum, share) => sum + share.base, 0);
  return [
    ...new Set(shares.flatMap((share) => evenly(share.ids, share.base + Math.floor((free * (share.ids.length - share.base)) / spare)))),
  ].sort((x, y) => x - y);
}

/** Estimated written nodes of the model (every node of every part times the factor of its idealization). */
function writtenNodes(ctx: DeckContext, parts: ReturnType<typeof nodesByPart>): number {
  return parts.reduce((sum, part) => sum + part.ids.length * WRITTEN_PER_NODE[ctx.analysis.parts[part.entityId]?.kind ?? 'solid'], 0);
}

/**
 * Bytes the spun mode shapes may take: SPIN_SHAPES_BUDGET_BYTES, but no more than RESULTS_CAP_BYTES leaves after the estimated unspun modes (written nodes x modes x 50 bytes); 0 when nothing is left.
 * @invariant a pure function of the mesh and the case
 */
export function spinShapeBudgetBytes(ctx: DeckContext): number {
  const unspun = writtenNodes(ctx, nodesByPart(ctx.mesh)) * modesOf(ctx) * FRD_BYTES_PER_NODE_VALUE;
  return Math.max(0, Math.min(SPIN_SHAPES_BUDGET_BYTES, RESULTS_CAP_BYTES - unspun));
}

/** `spinShapeBudgetBytes` of a document, or undefined for an unknown analysis or one without a sweep (the host records it with the results). */
export function spinShapeBudgetOf(doc: CadDocument, analysisId: string, mesh: FeMeshArtifact): number | undefined {
  if (doc.analysis?.cases[analysisId]?.spinSweep === undefined) return undefined;
  const ctx = buildDeckContext(doc, analysisId, mesh);
  return ctx === null ? undefined : spinShapeBudgetBytes(ctx);
}

/**
 * The nodes that write spun mode shapes. A solid-only model: all mesh nodes up to SPIN_MAC_NODE_CAP, else a per-part sample (`sampleNodes`, at least SPIN_MIN_SAMPLES_PER_PART per part). A model with a
 * beam / shell / plane part writes EVERY node: ccx writes the expanded nodes of those parts, whose ids are not the mesh ids (measured on ccx 2.21: a `*NODE FILE, NSET=` of the line-node ids of a B32 blade
 * wrote no node at all), so no set can name them; those models are small (a line or surface mesh). null when the estimated size of the spun shapes (written nodes x (modes + SPIN_EXTRA_MODES) x speeds x 50 bytes, with the
 * written nodes of expanded parts from WRITTEN_PER_NODE) exceeds `spinShapeBudgetBytes`.
 * @invariant a pure function of the mesh and the case, so the deck is reproducible
 */
export function spinMacSample(ctx: DeckContext): SpinSample | null {
  const parts = nodesByPart(ctx.mesh);
  const expanded = Object.values(ctx.analysis.parts).some((idealization) => idealization.kind !== 'solid');
  const sample = expanded ? null : sampleNodes(parts, SPIN_MAC_NODE_CAP);
  const count = sample === null ? writtenNodes(ctx, parts) : sample.length;
  const speeds = ctx.analysis.spinSweep?.rpm.length;
  if (speeds === undefined || count === 0) return null;
  const perValue = FRD_BYTES_PER_NODE_VALUE + (ctx.analysis.spinSweep?.gyroscopic === true ? FRD_BYTES_PER_NODE_PU : 0);
  return count * spunModesOf(ctx) * speeds * perValue > spinShapeBudgetBytes(ctx) ? null : { nodes: sample, count };
}
