/**
 * Classification of a part pair with symmetry reduction and the pair cache (TECHNICAL_SPEC 5.3 steps 3 and 7, TR-ASC-09 / 10).
 * Unit-scale instances of one component are keyed by (local recipe, local recipe, relative placement), oriented so (a, b) and (b, a) share a key:
 * for N rigid copies of a pattern every pair (i, j) then maps to the class of j - i (mod N, folded), i.e. master vs copy d = 1..N/2, and the
 * result is reported for every concrete pair (witness points are mapped back through the instance frames). Other parts are keyed by recipe hashes.
 * @invariant a reused result equals a recompute up to the key quantization (translation 1e-6, rotation 1e-9 document units); the penetration depth
 *   (an estimate along world axes, not rotation-invariant) is recomputed for every reused hard pair of an instance class, so auto equals off
 * @invariant `symmetry: false` keys every pair by its world recipes, so equal placements never share (audit mode)
 */

import type { GeometryKernel } from '../kernel';
import type { PairCheckResult } from '../kernelPorts';
import { hashText } from '../../lib/hash';
import { canonicalJson } from '../../lib/canonicalJson';
import { recipeKey } from '../shapeRecipe';
import type { AssemblyPart, CheckTolerances } from './partTypes';
import { type PairClass, classifyPair, overlapOf } from './pairClassify';
import type { PairCache, PairEntry } from './pairCache';
import { frameApply, frameInvert, relativeKey, type RigidFrame } from './rigidFrame';

interface PairStats {
  /** Pairs the kernel classified in this run. */
  evaluated: number;
  /** Reused hard pairs whose penetration depth was recomputed for their own placement. */
  depthsRecomputed: number;
  /** Pairs served by an earlier pair of the same run (symmetry reduction). */
  reused: number;
  /** Pairs served by the persistent cache. */
  cacheHits: number;
  /** Pairs the kernel classified inside one `checkPairs` batch (a subset of `evaluated`). */
  batched: number;
}

/** One candidate pair handed to `prepare`: the parts and their solid volumes. */
interface PairBatchItem {
  readonly a: AssemblyPart;
  readonly b: AssemblyPart;
  readonly volumeA: number;
  readonly volumeB: number;
}

export interface PairEvaluator {
  readonly stats: PairStats;
  /**
   * Classify the pairs that still need the kernel (not in this run, not in the cache) in ONE `kernel.checkPairs` batch, when the kernel has it;
   * `evaluate` then reads the answers. A kernel without the batch, or one that answers no list, leaves every pair to the per-pair path; a batch
   * stopped by the deadline leaves its pairs unclassified (`evaluate` answers null, nothing is cached).
   */
  prepare(items: readonly PairBatchItem[]): void;
  /** Class of the pair; undefined = no relation; null = the kernel cannot tell. */
  evaluate(a: AssemblyPart, b: AssemblyPart, volumeA: number, volumeB: number): PairClass | null | undefined;
}

interface EvaluatorInput {
  readonly kernel: GeometryKernel;
  readonly tolerances: CheckTolerances;
  readonly symmetry: boolean;
  /** Persistent store; null = the run's own map only. */
  readonly cache: PairCache | null;
  /** Anything else that changes a classification (narrow-phase mode). */
  readonly salt: string;
}

/** True when the kernel runs a `checkPairs` batch: the method, and the capability when the kernel describes itself. */
function batchCapable(kernel: GeometryKernel): boolean {
  if (kernel.checkPairs === undefined) return false;
  const capabilities = kernel.info?.().capabilities;
  return capabilities === undefined || capabilities.includes('checkPairs');
}

/** The class a batch answer stands for: undefined = clear (no relation within the tolerances). */
function classOf(answer: PairCheckResult | null): PairClass | null | undefined {
  if (answer === null || answer.kind === 'pending') return null;
  if (answer.kind === 'clear') return undefined;
  const { pointA, pointB } = answer;
  if (pointA === undefined || pointB === undefined) return null;
  return {
    kind: answer.kind,
    volume: answer.volume ?? 0,
    distance: answer.distance ?? 0,
    penetration: answer.penetration ?? (answer.kind === 'hard' ? Infinity : 0),
    pointA,
    pointB,
  };
}

/** Candidate pairs per `checkPairs` request (each request has its own kernel deadline). */
const BATCH_PAIRS = 2000;

const mapPoints = (pair: PairClass, map: (point: PairClass['pointA']) => PairClass['pointA'], swap: boolean): PairClass => {
  const [pointA, pointB] = [map(pair.pointA), map(pair.pointB)];
  return swap ? { ...pair, pointA: pointB, pointB: pointA } : { ...pair, pointA, pointB };
};

interface PairPlan {
  readonly key: string;
  readonly framed: boolean;
  readonly swapped: boolean;
  readonly first: AssemblyPart;
  readonly second: AssemblyPart;
  readonly volumeFirst: number;
  readonly volumeSecond: number;
}

export function createPairEvaluator(input: EvaluatorInput): PairEvaluator {
  const { kernel, tolerances, symmetry, cache } = input;
  const scope = hashText(canonicalJson({ tolerances, kernel: kernel.name ?? null, info: kernel.info?.() ?? null, salt: input.salt }));
  const run = new Map<string, PairEntry>();
  const hashes = new Map<string, string>();
  const stats: PairStats = { evaluated: 0, depthsRecomputed: 0, reused: 0, cacheHits: 0, batched: 0 };
  const batched = new Map<string, PairClass | null | undefined>();
  const unanswered = new Set<string>();
  const hashOf = (part: AssemblyPart): string => {
    let known = hashes.get(part.id);
    if (known === undefined) {
      known = hashText(recipeKey(part.recipe));
      hashes.set(part.id, known);
    }
    return known;
  };
  const planOf = (a: AssemblyPart, b: AssemblyPart, volumeA: number, volumeB: number): PairPlan => {
    const framed = symmetry && a.frame !== undefined && b.frame !== undefined && a.localKey !== undefined && b.localKey !== undefined;
    let swapped = false;
    let key = `${scope}|w|${hashOf(a)}|${hashOf(b)}`;
    if (framed) {
      const forward = `${a.localKey}|${b.localKey}|${relativeKey(a.frame as RigidFrame, b.frame as RigidFrame)}`;
      const backward = `${b.localKey}|${a.localKey}|${relativeKey(b.frame as RigidFrame, a.frame as RigidFrame)}`;
      swapped = backward < forward;
      key = `${scope}|i|${swapped ? backward : forward}`;
    }
    const [first, second] = swapped ? [b, a] : [a, b];
    const [volumeFirst, volumeSecond] = swapped ? [volumeB, volumeA] : [volumeA, volumeB];
    return { key, framed, swapped, first, second, volumeFirst, volumeSecond };
  };
  return {
    stats,
    prepare(items) {
      if (!batchCapable(kernel) || items.length === 0) return;
      const queue = new Map<string, PairPlan>();
      for (const { a, b, volumeA, volumeB } of items) {
        const plan = planOf(a, b, volumeA, volumeB);
        if (!queue.has(plan.key) && !run.has(plan.key) && cache?.peek(plan.key) === undefined) queue.set(plan.key, plan);
      }
      const keys = [...queue.keys()];
      // chunks of BATCH_PAIRS, each its own request and deadline: a huge batch is not one 60 s budget
      for (let start = 0; start < keys.length; start += BATCH_PAIRS) {
        const chunk = keys.slice(start, start + BATCH_PAIRS);
        const shapeIndex = new Map<string, number>();
        const shapes: AssemblyPart['shape'][] = [];
        const indexOf = (part: AssemblyPart): number => {
          let at = shapeIndex.get(part.id);
          if (at === undefined) {
            at = shapes.length;
            shapeIndex.set(part.id, at);
            shapes.push(part.shape);
          }
          return at;
        };
        const answers = kernel.checkPairs?.({
          shapes,
          pairs: chunk.map((key) => {
            const plan = queue.get(key) as PairPlan;
            return { a: indexOf(plan.first), b: indexOf(plan.second), volumeA: plan.volumeFirst, volumeB: plan.volumeSecond };
          }),
          tolerances: {
            epsTouch: tolerances.epsTouch,
            clearance: tolerances.clearance,
            containmentRatio: tolerances.containmentRatio,
            volumeRelative: tolerances.volumeRelative,
          },
        });
        if (answers === null || answers === undefined || answers.length !== chunk.length) {
          // stopped for time: this chunk and the later ones stay unclassified (the same budget would stop them again); another refusal: the per-pair path
          if (kernel.lastRefusal?.()?.startsWith('KRN_TIMEOUT') !== true) continue;
          for (const key of keys.slice(start)) unanswered.add(key);
          return;
        }
        let stopped = false;
        chunk.forEach((key, at) => {
          const answer = answers[at] ?? null;
          if (answer?.kind === 'pending') {
            unanswered.add(key);
            stopped = true;
          } else batched.set(key, classOf(answer));
        });
        if (stopped) {
          for (const key of keys.slice(start + BATCH_PAIRS)) unanswered.add(key);
          return;
        }
      }
    },
    evaluate(a, b, volumeA, volumeB) {
      const { key, framed, swapped, first, second, volumeFirst, volumeSecond } = planOf(a, b, volumeA, volumeB);
      if (unanswered.has(key)) return null;
      const frame = framed ? (first.frame ?? null) : null;
      let computedHere = false;
      const compute = (): PairEntry => {
        computedHere = true;
        stats.evaluated++;
        const answered = batched.has(key);
        if (answered) stats.batched++;
        const pair = answered ? batched.get(key) : classifyPair(kernel, first, second, volumeFirst, volumeSecond, tolerances);
        return {
          pair: pair === null || pair === undefined || frame === null ? pair : mapPoints(pair, (p) => frameInvert(frame, p), false),
        };
      };
      let entry = run.get(key);
      if (entry !== undefined) stats.reused++;
      else {
        const stored = cache === null ? { entry: compute(), hit: false } : cache.getOrCompute(key, compute);
        if (stored.hit) stats.cacheHits++;
        entry = stored.entry;
        run.set(key, entry);
      }
      const { pair } = entry;
      if (pair === null || pair === undefined) return pair;
      const mapped = mapPoints(pair, frame === null ? (p) => p : (p) => frameApply(frame, p), swapped);
      if (computedHere || !framed || mapped.kind !== 'hard') return mapped;
      // the depth estimate reads world axes, so it is not shared between rotated copies: recompute it for this placement
      const overlap = overlapOf(kernel, a, b);
      stats.depthsRecomputed++;
      return overlap === null ? mapped : { ...mapped, penetration: overlap.depth };
    },
  };
}
