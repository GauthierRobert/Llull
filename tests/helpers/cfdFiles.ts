/** Binary result files of the flow query transports (`LLSL` slice, `LLST` streamlines), built the way `llull-flow-core` writes them. */

const u32 = (...values: number[]): number[] => values.flatMap((value) => [...new Uint8Array(new Uint32Array([value]).buffer)]);
const f32 = (...values: number[]): number[] => values.flatMap((value) => [...new Uint8Array(new Float32Array([value]).buffer)]);
const ascii = (text: string, width: number): number[] => Array.from({ length: width }, (_, k) => text.charCodeAt(k) || 0);

/** A `samples` x `samples` patch with corner at the origin, axes x / y and spacing 0.5 m. */
export function sliceBytes(samples: number, values: readonly number[], field: string): Uint8Array {
  return new Uint8Array([
    ...ascii('LLSL', 4),
    ...u32(1, samples, samples),
    ...f32(0, 0, 0, 1, 0, 0, 0, 1, 0, 0.5),
    ...ascii(field, 16),
    ...f32(...values),
  ]);
}

/** Two polylines of 3 and 2 points; speeds 1..5 m/s. */
export function streamlinesBytes(): Uint8Array {
  return new Uint8Array([
    ...ascii('LLST', 4),
    ...u32(1, 2, 5),
    ...u32(0, 3, 5),
    ...f32(0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 1, 0, 1, 1, 0),
    ...f32(1, 2, 3, 4, 5),
  ]);
}

/** `lines` polylines of `each` points along x (1 m apart); `speed(k)` is the speed of point k. */
export function lineFileBytes(lines: number, each: number, speed: (k: number) => number = (k) => 1 + (k % 5)): Uint8Array {
  const points = lines * each;
  const bytes = new Uint8Array(16 + 4 * (lines + 1) + 16 * points);
  const view = new DataView(bytes.buffer);
  bytes.set(ascii('LLST', 4));
  [1, lines, points].forEach((word, k) => view.setUint32(4 + 4 * k, word, true));
  for (let k = 0; k <= lines; k++) view.setUint32(16 + 4 * k, k * each, true);
  const positionsAt = 16 + 4 * (lines + 1);
  for (let k = 0; k < points; k++) {
    [k % each, Math.floor(k / each), 0].forEach((value, axis) => view.setFloat32(positionsAt + 12 * k + 4 * axis, value, true));
    view.setFloat32(positionsAt + 12 * points + 4 * k, speed(k), true);
  }
  return bytes;
}

/** An `LLSG` flow surface: `triangles` are nine floats each (three vertices, world metres), `fields` one value per triangle. */
export function surfaceBytes(
  triangles: readonly (readonly number[])[],
  fields: readonly { name: string; values: readonly number[] }[],
): Uint8Array {
  const bytes = new Uint8Array(16 + 36 * triangles.length + fields.length * (16 + 4 * triangles.length));
  const view = new DataView(bytes.buffer);
  bytes.set(ascii('LLSG', 4));
  [1, triangles.length, fields.length].forEach((word, k) => view.setUint32(4 + 4 * k, word, true));
  triangles.forEach((triangle, t) => triangle.forEach((value, k) => view.setFloat32(16 + 36 * t + 4 * k, value, true)));
  fields.forEach((field, f) => {
    const at = 16 + 36 * triangles.length + f * (16 + 4 * triangles.length);
    bytes.set(ascii(field.name, 16), at);
    field.values.forEach((value, k) => view.setFloat32(at + 16 + 4 * k, value, true));
  });
  return bytes;
}

/** The binary STL (case frame) of `triangles` (nine floats each) and the `LLSF` solver file of `fields`, as `llull-compute flow` writes them. */
export function stlAndFieldBytes(
  triangles: readonly (readonly number[])[],
  fields: readonly { name: string; values: readonly number[] }[],
): { stl: Uint8Array; fields: Uint8Array } {
  const stl = new Uint8Array(84 + 50 * triangles.length);
  const view = new DataView(stl.buffer);
  view.setUint32(80, triangles.length, true);
  triangles.forEach((triangle, t) => triangle.forEach((value, k) => view.setFloat32(84 + 50 * t + 12 + 4 * k, value, true)));
  return {
    stl,
    fields: new Uint8Array([
      ...ascii('LLSF', 4),
      ...u32(1, triangles.length, fields.length),
      ...fields.flatMap((field) => [...ascii(field.name, 16), ...f32(...field.values)]),
    ]),
  };
}
