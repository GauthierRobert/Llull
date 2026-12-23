/** The two running 32-bit lanes of a text hash. */
interface HashLanes {
  a: number;
  b: number;
}

const seedLanes = (): HashLanes => ({ a: 0x811c9dc5, b: 0x01000193 ^ 0x5bd1e995 });

/** Folds the UTF-16 code units `[start, end)` of `text` into the lanes. */
function foldText(lanes: HashLanes, text: string, start: number, end: number): void {
  let { a, b } = lanes;
  for (let i = start; i < end; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15);
  }
  lanes.a = a;
  lanes.b = b;
}

const lanesHex = ({ a, b }: HashLanes): string => (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');

/** 64-bit (two independent 32-bit FNV-1a-style lanes) text hash, hex-encoded. Not cryptographic. */
export function hashText(text: string): string {
  const lanes = seedLanes();
  foldText(lanes, text, 0, text.length);
  return lanesHex(lanes);
}

/** `hashText` in steps: yields between runs of `stepSize` (>= 1) characters and returns the same hash. */
export function* hashTextSteps(text: string, stepSize: number): Generator<undefined, string> {
  const lanes = seedLanes();
  for (let start = 0; start < text.length; start += stepSize) {
    if (start > 0) yield;
    foldText(lanes, text, start, Math.min(text.length, start + stepSize));
  }
  return lanesHex(lanes);
}
